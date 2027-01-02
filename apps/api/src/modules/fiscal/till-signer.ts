import { Inject, Injectable, Logger } from '@nestjs/common';
import { SettingsService } from '../../platform/config/settings';
import { asTenantDb, TENANT_PRISMA, type TenantPrismaClient } from '../../platform/tenancy';
import { FiscalHandlers } from './fiscal.handlers';

/** "Retry now" in the settings waits longer than the till: nobody stands at the counter, and the page allows 30 s. */
const MANUAL_WAIT_MS = 20_000;

/** What a booking left behind when it committed: its answer so far, and what the TSE still has to sign. */
export interface Booked<T> {
  answer: T;
  /** Null without a TSE (ADR 0096): nothing to sign. */
  fiscalTransactionId: string | null;
}

/**
 * Signing right after a booking, while the cashier waits for the receipt (ADR 0113). The booking is committed before,
 * so nothing here may fail the request: a TSE that is slow, down or refuses only means "TSE ausgefallen" on the
 * receipt, and a retry in the background. No database transaction is open while fiskaly is asked.
 */
@Injectable()
export class TillSigner {
  private readonly logger = new Logger(TillSigner.name);

  constructor(
    @Inject(TENANT_PRISMA) private readonly db: TenantPrismaClient,
    private readonly settings: SettingsService,
    private readonly handlers: FiscalHandlers,
  ) {}

  /** The booking's final answer: read again once it is signed, otherwise as it was booked. */
  async finish<T>(booked: Booked<T>, locationId: string, readAgain: () => Promise<T>): Promise<T> {
    const id = booked.fiscalTransactionId;
    if (id === null) return booked.answer;
    try {
      const seconds = await this.settings.get('pos.tseWaitSeconds', { locationId });
      const outcome = await this.handlers.signAndMaybeRetry(
        asTenantDb(this.db),
        id,
        AbortSignal.timeout(seconds * 1000),
      );
      return outcome === 'signed' ? await readAgain() : booked.answer;
    } catch (error) {
      // Booked with a safety retry in the same transaction, so it is still signed later.
      this.logger.error(
        { fiscalTransactionId: id, error: (error as Error).name },
        'fiscal signing at the till failed after the booking',
      );
      return booked.answer;
    }
  }

  async retryNow(fiscalTransactionId: string): Promise<void> {
    await this.handlers.signAndMaybeRetry(
      asTenantDb(this.db),
      fiscalTransactionId,
      AbortSignal.timeout(MANUAL_WAIT_MS),
    );
  }
}

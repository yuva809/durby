import { Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { ExpiryAlert } from './expiry-alert.service';

const EVERY_MS = 5 * 60_000;
const FIRST_MS = 60_000;

/** Looks for due best-before alerts (ADR 0110). Started in the worker process only (src/worker.ts). */
@Injectable()
export class ExpiryAlertScheduler implements OnApplicationShutdown {
  private readonly logger = new Logger(ExpiryAlertScheduler.name);
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | undefined;
  private stopped = false;

  constructor(private readonly alert: ExpiryAlert) {}

  start(): void {
    this.next(FIRST_MS);
  }

  async onApplicationShutdown(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.running;
  }

  /** The next pass starts after the last one ended: passes never overlap. */
  private next(ms: number): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.running = this.pass().finally(() => this.next(EVERY_MS));
    }, ms);
  }

  private async pass(): Promise<void> {
    try {
      const counts = await this.alert.sendDue();
      if (counts.sent > 0 || counts.failed > 0) {
        this.logger.log({ event: 'inventory.expiry_alert', ...counts }, 'inventory.expiry_alert');
      }
    } catch (error) {
      this.logger.error(
        {
          event: 'inventory.expiry_alert_error',
          error: error instanceof Error ? error.message : 'unknown',
        },
        'inventory.expiry_alert_error',
      );
    }
  }
}

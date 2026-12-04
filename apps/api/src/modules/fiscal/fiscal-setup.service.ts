import { randomInt, randomUUID } from 'node:crypto';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { auditActor, AuditService, snapshot } from '../../platform/audit';
import { ApiError } from '../../platform/http';
import { AccessService } from '../../platform/rbac';
import {
  TENANT_PRISMA,
  TenantContext,
  type TenantPrismaClient,
  type TenantTransactionClient,
} from '../../platform/tenancy';
import {
  FISCAL_OPTIONS,
  FISCAL_SECRETS,
  FISKALY,
  type FiscalOptions,
  type FiscalSecrets,
} from './fiscal.tokens';
import { type FiskalyApi, type FiskalyCredentials, FiskalyError } from './fiskaly.types';

export const fiscalErrors = {
  notConfigured: () =>
    new ApiError(
      HttpStatus.SERVICE_UNAVAILABLE,
      'fiscal.not_configured',
      'Fiscal signing is not set up on this server.',
    ),
  locationNotFound: () =>
    new ApiError(HttpStatus.NOT_FOUND, 'fiscal.location_not_found', 'Location not found.'),
  addressMissing: () =>
    new ApiError(
      HttpStatus.UNPROCESSABLE_ENTITY,
      'fiscal.address_missing',
      'The location needs a street, postcode and town for the tax office.',
    ),
  notReady: () =>
    new ApiError(HttpStatus.CONFLICT, 'fiscal.not_ready', 'The TSE of this location is not ready.'),
};

export interface FiscalUnitView {
  locationId: string;
  state: 'pending' | 'ready' | 'failed' | 'retired';
  tssSerial: string | null;
  clientSerial: string;
  lastError: string | null;
  readyAt: string | null;
  /** For the ELSTER registration (ADR 0093). */
  locationName: string;
  address: string | null;
}

/**
 * Switching a location's TSE on (docs/modules/fiscal.md, ADR 0090): a managed fiskaly organization with its own API
 * key, a TSS (created → uninitialized → admin PIN → initialized) and one client, the location's till. Each step is
 * saved as it succeeds, so `enable` again continues where a failure stopped; fiskaly calls are idempotent by the ids
 * Durby chose. Secrets are sealed before they are stored.
 */
@Injectable()
export class FiscalSetupService {
  private readonly logger = new Logger(FiscalSetupService.name);

  constructor(
    @Inject(TENANT_PRISMA) private readonly db: TenantPrismaClient,
    private readonly tenantContext: TenantContext,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    @Inject(FISKALY) private readonly fiskaly: FiskalyApi | null,
    @Inject(FISCAL_SECRETS) private readonly secrets: FiscalSecrets | null,
    @Inject(FISCAL_OPTIONS) private readonly options: FiscalOptions,
  ) {}

  async list(): Promise<FiscalUnitView[]> {
    const rows = await this.db.fiscalUnit.findMany({
      orderBy: { createdAt: 'asc' },
      include: { location: { select: { name: true, address: true } } },
    });
    return rows.map((row) => viewOf(row, row.location));
  }

  async enable(locationId: string): Promise<FiscalUnitView> {
    if (!this.fiskaly || !this.secrets) throw fiscalErrors.notConfigured();
    await this.access.assert('platform.settings.manage', { locationId });
    const { tenantId, userId } = this.tenantContext.require();
    const location = await this.db.location.findUnique({
      where: { id: locationId },
      select: { id: true, name: true, address: true, archivedAt: true },
    });
    if (!location || location.archivedAt) throw fiscalErrors.locationNotFound();
    const address = parseAddress(location.address);
    if (!address) throw fiscalErrors.addressMissing();
    const organization = await this.db.organization.findUniqueOrThrow({
      where: { id: tenantId },
      select: { name: true },
    });

    let unit = await this.db.fiscalUnit.findUnique({
      where: { tenantId_locationId: { tenantId, locationId } },
    });
    if (!unit) {
      unit = await this.db.$transaction(async (tx) => {
        const created = await tx.fiscalUnit.create({
          data: {
            tenantId,
            locationId,
            tssId: randomUUID(),
            clientId: randomUUID(),
            clientSerial: `durby-${locationId.slice(-12)}-1`,
            createdByUserId: userId,
          },
        });
        await this.audit.record(tx, {
          action: 'fiscal.unit.enabled',
          actor: auditActor.user(userId),
          entityId: created.id,
          after: snapshot('fiscal_unit', { id: created.id, locationId, state: created.state }),
        });
        return created;
      });
    }
    if (unit.state === 'ready') return viewOf(unit, location);

    const save = (data: Parameters<TenantPrismaClient['fiscalUnit']['update']>[0]['data']) =>
      this.db.fiscalUnit.update({ where: { id: unit!.id }, data });
    try {
      // 1. The location's own fiskaly organization and API key; in shared mode (testing) Durby's own.
      if ((!unit.apiKey || !unit.apiSecretSealed) && this.options.shared) {
        unit = await save({
          apiKey: this.options.shared.apiKey,
          apiSecretSealed: this.secrets.seal(this.options.shared.apiSecret),
        });
      }
      if (!unit.apiKey || !unit.apiSecretSealed) {
        const org = unit.fiskalyOrganizationId
          ? { _id: unit.fiskalyOrganizationId }
          : await this.fiskaly.createOrganization({
              name: `${organization.name} – ${location.name}`.slice(0, 100),
              addressLine1: address.street,
              zip: address.zip,
              town: address.town,
            });
        unit = await save({ fiskalyOrganizationId: org._id });
        const key = await this.fiskaly.createApiKey(org._id, `durby-${unit.id.slice(-12)}`);
        unit = await save({ apiKey: key.key, apiSecretSealed: this.secrets.seal(key.secret) });
      }
      const as: FiskalyCredentials = {
        apiKey: unit.apiKey!,
        apiSecret: this.secrets.open(unit.apiSecretSealed!),
      };
      // 2. The TSS, its admin PIN, initialized.
      if (!unit.adminPinSealed) {
        const tss = await this.fiskaly.createTss(
          as,
          unit.tssId,
          `${organization.name} – ${location.name}`,
        );
        unit = await save({
          tssSerial: tss.serial_number,
          publicKey: tss.public_key ?? null,
          signatureAlgorithm: tss.signature_algorithm ?? null,
          timestampFormat: tss.signature_timestamp_format ?? null,
        });
        if (tss.state === 'CREATED')
          await this.fiskaly.setTssState(as, unit.tssId, 'UNINITIALIZED');
        const pin = String(randomInt(10_000_000, 99_999_999));
        await this.fiskaly.changeAdminPin(as, unit.tssId, tss.admin_puk ?? '', pin);
        unit = await save({ adminPinSealed: this.secrets.seal(pin) });
      }
      const pin = this.secrets.open(unit.adminPinSealed!);
      await this.fiskaly.adminLogin(as, unit.tssId, pin);
      await this.fiskaly.setTssState(as, unit.tssId, 'INITIALIZED');
      // 3. The till.
      await this.fiskaly.createClient(as, unit.tssId, unit.clientId, unit.clientSerial);
      await this.fiskaly.adminLogout(as, unit.tssId);
      unit = await save({ state: 'ready', readyAt: new Date(), lastError: null });
    } catch (error) {
      const message = error instanceof FiskalyError ? error.message : 'Unexpected error';
      this.logger.warn(
        { unitId: unit.id, code: error instanceof FiskalyError ? error.code : null },
        'fiscal setup stopped',
      );
      const retryable = error instanceof FiskalyError && error.retryable;
      unit = await save({ state: retryable ? 'pending' : 'failed', lastError: message });
    }
    return viewOf(unit, location);
  }

  /** The location's ready unit and its fiskaly credentials, for signing. */
  async readyUnit(tx: TenantTransactionClient, locationId: string) {
    if (!this.secrets) return null;
    const unit = await tx.fiscalUnit.findFirst({ where: { locationId, state: 'ready' } });
    if (!unit?.apiKey || !unit.apiSecretSealed) return null;
    return {
      unit,
      as: { apiKey: unit.apiKey, apiSecret: this.secrets.open(unit.apiSecretSealed) },
    };
  }
}

function viewOf(
  unit: {
    locationId: string;
    state: FiscalUnitView['state'];
    tssSerial: string | null;
    clientSerial: string;
    lastError: string | null;
    readyAt: Date | null;
  },
  location: { name: string; address: string | null },
): FiscalUnitView {
  return {
    locationId: unit.locationId,
    state: unit.state,
    tssSerial: unit.tssSerial,
    clientSerial: unit.clientSerial,
    lastError: unit.lastError,
    readyAt: unit.readyAt?.toISOString() ?? null,
    locationName: location.name,
    address: location.address,
  };
}

/**
 * "Hauptstraße 1, 10115 Berlin" (one line, as locations store it) → street, zip, town; null when it isn't there. The
 * tax office and fiskaly need all three.
 */
export function parseAddress(
  text: string | null,
): { street: string; zip: string; town: string } | null {
  if (!text) return null;
  const match = /^\s*(.+?)\s*,\s*(\d{5})\s+(.+?)\s*$/.exec(text.replace(/\s*\n\s*/g, ', '));
  if (!match) return null;
  return { street: match[1]!, zip: match[2]!, town: match[3]! };
}

import { Inject, Injectable } from '@nestjs/common';
import {
  type BusinessProfile,
  EMPTY_BUSINESS_PROFILE,
  type UpdateBusinessProfileRequest,
} from '@durby/shared';
import { auditActor, AuditService, snapshot } from '../audit';
import {
  TENANT_PRISMA,
  TenantContext,
  type TenantPrismaClient,
  type TenantTransactionClient as Tx,
} from '../tenancy';

const FIELDS = Object.keys(EMPTY_BUSINESS_PROFILE) as (keyof BusinessProfile)[];

const PROFILE_SELECT = {
  legalName: true,
  street: true,
  postalCode: true,
  city: true,
  country: true,
  vatId: true,
  taxNumber: true,
  register: true,
  directors: true,
  email: true,
  phone: true,
  bankHolder: true,
  iban: true,
  bic: true,
  smallBusiness: true,
} as const satisfies Record<keyof BusinessProfile, true>;

/**
 * What invoices say about the organization (docs/modules/billing.md → Business details, ADR 0101):
 * one row, or none yet.
 */
@Injectable()
export class BusinessProfileService {
  constructor(
    @Inject(TENANT_PRISMA) private readonly db: TenantPrismaClient,
    private readonly tenantContext: TenantContext,
    private readonly audit: AuditService,
  ) {}

  /** `tx`: inside the caller's transaction. */
  async get(tx?: Tx): Promise<BusinessProfile> {
    const row = tx
      ? await tx.businessProfile.findFirst({ select: PROFILE_SELECT })
      : await this.db.businessProfile.findFirst({ select: PROFILE_SELECT });
    return row ?? EMPTY_BUSINESS_PROFILE;
  }

  /**
   * The same values again write nothing. The audit row names the changed fields, never their values
   * (bank details, people).
   */
  update(body: UpdateBusinessProfileRequest): Promise<BusinessProfile> {
    const { tenantId, userId } = this.tenantContext.require();
    return this.db.$transaction(async (tx) => {
      await lockProfile(tx, tenantId);
      const before =
        (await tx.businessProfile.findFirst({ select: PROFILE_SELECT })) ?? EMPTY_BUSINESS_PROFILE;
      const changed = FIELDS.filter((key) => body[key] !== undefined && body[key] !== before[key]);
      if (changed.length === 0) return before;
      const { id, ...after } = await tx.businessProfile.upsert({
        where: { tenantId },
        create: { tenantId, ...body },
        update: body,
        select: { id: true, ...PROFILE_SELECT },
      });
      await this.audit.record(tx, {
        action: 'platform.business_profile.updated',
        actor: auditActor.user(userId),
        entityId: id,
        after: snapshot('business_profile', { id, changedFields: changed.join(', ') }),
      });
      return after;
    });
  }
}

/** Two first saves at once wait for each other. */
async function lockProfile(tx: Tx, tenantId: string): Promise<void> {
  const key = `business_profile:${tenantId}`;
  await tx.$queryRaw`SELECT 1 AS ok FROM pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
}

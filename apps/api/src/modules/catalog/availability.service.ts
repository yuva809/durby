import { Inject, Injectable } from '@nestjs/common';
import {
  type Additive,
  type AllergenKey,
  type AvailabilityItem,
  businessDay,
  type SetAvailabilityRequest,
  type SetAvailabilityResponse,
} from '@durby/shared';
import { auditActor, AuditService, snapshot } from '../../platform/audit';
import { Clock } from '../../platform/auth';
import { SettingsService } from '../../platform/config/settings';
import { IdempotencyService } from '../../platform/idempotency';
import { AccessService } from '../../platform/rbac';
import {
  TENANT_PRISMA,
  TenantContext,
  type TenantPrismaClient,
  type TenantTransactionClient,
} from '../../platform/tenancy';
import { catalogErrors } from './catalog-errors';

/** Longer than any business day, clock changes included: older marks have always ended. */
const LOOK_BACK_MS = 48 * 3_600_000;

/**
 * Sold out (86) per location (docs/modules/catalog.md → Sold out, ADR 0049 §4). Marks are append-only; a product is
 * sold out while its latest mark is not a restore and was made on the location's current business day.
 */
@Injectable()
export class AvailabilityService {
  constructor(
    @Inject(TENANT_PRISMA) private readonly db: TenantPrismaClient,
    private readonly tenantContext: TenantContext,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
    private readonly settings: SettingsService,
    private readonly clock: Clock,
  ) {}

  /** Every orderable product with whether it is sold out at the location, and what is in it. */
  async list(locationId: string): Promise<AvailabilityItem[]> {
    await this.access.assert('catalog.availability.edit', { locationId });
    return this.db.$transaction(async (tx) => {
      await this.locationExists(tx, locationId);
      const soldOut = await this.soldOutIds(tx, locationId, this.clock.now());
      const rows = await tx.product.findMany({
        where: { archivedAt: null, category: { archivedAt: null } },
        select: {
          id: true,
          name: true,
          menuNumber: true,
          allergens: true,
          additives: true,
          allergensChecked: true,
          category: { select: { name: true } },
        },
        orderBy: [
          { category: { sortOrder: 'asc' } },
          { category: { name: 'asc' } },
          { sortOrder: 'asc' },
          { name: 'asc' },
          { id: 'asc' },
        ],
      });
      return rows.map((row) => ({
        productId: row.id,
        name: row.name,
        menuNumber: row.menuNumber,
        categoryName: row.category.name,
        soldOut: soldOut.has(row.id),
        allergens: row.allergens as AllergenKey[],
        additives: row.additives as Additive[],
        allergensChecked: row.allergensChecked,
      }));
    });
  }

  /** Marks a product sold out, or puts it back. Writes nothing when it already is. */
  async set(body: SetAvailabilityRequest): Promise<SetAvailabilityResponse> {
    const { tenantId, userId } = this.tenantContext.require();
    const { locationId, productId, soldOut } = body;
    await this.access.assert('catalog.availability.edit', { locationId });
    return this.db.$transaction(async (tx) => {
      await this.locationExists(tx, locationId);
      // Locked: two taps at once can't both see the old state.
      const [product] = await tx.$queryRaw<{ name: string }[]>`
        SELECT name FROM products
        WHERE id = ${productId}::uuid AND archived_at IS NULL FOR NO KEY UPDATE`;
      if (!product) throw catalogErrors.productNotFound();
      const now = this.clock.now();
      const before = (await this.soldOutIds(tx, locationId, now)).has(productId);
      if (before !== soldOut) {
        await tx.soldOutMark.create({
          data: {
            tenantId,
            locationId,
            productId,
            clearedAt: soldOut ? null : now,
            createdByUserId: userId,
            createdAt: now,
          },
        });
        const state = { id: productId, name: product.name, locationId };
        await this.audit.record(tx, {
          action: 'catalog.product.availability_changed',
          actor: auditActor.user(userId),
          entityId: productId,
          before: snapshot('product', { ...state, soldOut: before }),
          after: snapshot('product', { ...state, soldOut }),
        });
      }
      const response = { productId, soldOut };
      await this.idempotency.completeInTransaction(tx, response);
      return response;
    });
  }

  /** The products sold out at a location at `at`, in the caller's transaction (ADR 0021). */
  async soldOutIds(
    tx: TenantTransactionClient,
    locationId: string,
    at: Date,
  ): Promise<ReadonlySet<string>> {
    const marks = await tx.soldOutMark.findMany({
      where: { locationId, createdAt: { gt: new Date(at.getTime() - LOOK_BACK_MS) } },
      select: { productId: true, clearedAt: true, createdAt: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    if (marks.length === 0) return new Set();
    const where = { locationId };
    const clock = {
      timeZone: await this.settings.get('timezone', where, tx),
      dayStartsAt: await this.settings.get('reports.dayStartsAt', where, tx),
    };
    const today = businessDay(at, clock);
    const soldOut = new Set<string>();
    for (const mark of marks) {
      if (mark.clearedAt === null && businessDay(mark.createdAt, clock) === today)
        soldOut.add(mark.productId);
      else soldOut.delete(mark.productId);
    }
    return soldOut;
  }

  private async locationExists(tx: TenantTransactionClient, id: string): Promise<void> {
    const found = await tx.location.findUnique({ where: { id }, select: { id: true } });
    if (!found) throw catalogErrors.locationNotFound();
  }
}

import { Inject, Injectable, Logger } from '@nestjs/common';
import { addDays } from '@durby/shared';
import { Clock } from '../../platform/auth';
import { EntitlementService } from '../../platform/config/entitlements';
import { SettingsService } from '../../platform/config/settings';
import { NotificationService } from '../../platform/notifications';
import { MemberNames } from '../../platform/rbac';
import {
  asTenantDb,
  PLATFORM_PRISMA,
  type PlatformPrismaClient,
  TENANT_PRISMA,
  TenantContext,
  type TenantPrismaClient,
  type TenantTransactionClient,
} from '../../platform/tenancy';
import { countExpiring, expiryAlertDue } from './expiry-alert';

const ORG_PAGE = 100;

/** Nobody caused it. */
const SYSTEM_USER_ID = '00000000-0000-0000-0000-000000000000';

/**
 * The daily best-before alert (docs/modules/inventory.md → Best-before dates, ADR 0110): one message per warehouse that
 * holds expired goods or some expiring soon, to those who read its stock. Runs in the worker.
 */
@Injectable()
export class ExpiryAlert {
  private readonly logger = new Logger(ExpiryAlert.name);

  constructor(
    @Inject(PLATFORM_PRISMA) private readonly platform: PlatformPrismaClient,
    @Inject(TENANT_PRISMA) private readonly db: TenantPrismaClient,
    private readonly tenantContext: TenantContext,
    private readonly entitlements: EntitlementService,
    private readonly settings: SettingsService,
    private readonly members: MemberNames,
    private readonly notifications: NotificationService,
    private readonly clock: Clock,
  ) {}

  /** Every organization; one that fails is logged and tried again at the next pass. */
  async sendDue(now: Date = this.clock.now()): Promise<{ sent: number; failed: number }> {
    const counts = { sent: 0, failed: 0 };
    let cursor: string | undefined;
    for (;;) {
      const orgs = await this.platform.organization.findMany({
        select: { id: true },
        orderBy: { id: 'asc' },
        take: ORG_PAGE,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      });
      for (const { id } of orgs) {
        try {
          counts.sent += await this.send(id, now);
        } catch (error) {
          counts.failed += 1;
          this.logger.error(
            {
              event: 'inventory.expiry_alert_failed',
              tenantId: id,
              error: error instanceof Error ? error.message : 'unknown',
            },
            'inventory.expiry_alert_failed',
          );
        }
      }
      if (orgs.length < ORG_PAGE) return counts;
      cursor = orgs[orgs.length - 1]?.id;
    }
  }

  /** One organization: how many warehouses got their alert now, each at most once per day. */
  send(tenantId: string, now: Date = this.clock.now()): Promise<number> {
    return this.tenantContext.run({ tenantId, userId: SYSTEM_USER_ID }, async () => {
      if (!(await this.entitlements.isEnabled('inventory'))) return 0;
      const { day, due } = expiryAlertDue(now, {
        timeZone: await this.settings.get('timezone'),
        sendAt: await this.settings.get('inventory.expiryAlertAt'),
      });
      if (!due) return 0;
      const warehouses = await this.db.warehouse.findMany({
        where: {
          archivedAt: null,
          isTransit: false,
          expiryMessages: { none: { day: new Date(`${day}T00:00:00Z`) } },
        },
        select: { id: true, name: true, locationId: true },
        orderBy: { id: 'asc' },
      });
      let sent = 0;
      for (const warehouse of warehouses) {
        if (await this.db.$transaction((tx) => this.alert(tx, tenantId, warehouse, day))) sent += 1;
      }
      return sent;
    });
  }

  private async alert(
    tx: TenantTransactionClient,
    tenantId: string,
    warehouse: { id: string; name: string; locationId: string },
    day: string,
  ): Promise<boolean> {
    const days = await this.settings.get(
      'inventory.expiryAlertDays',
      { locationId: warehouse.locationId },
      tx,
    );
    const until = addDays(day, days);
    const where = {
      warehouseId: warehouse.id,
      quantity: { gt: 0 },
      expiresOn: { not: null, lte: new Date(`${until}T00:00:00Z`) },
    };
    const select = { itemId: true, expiresOn: true } as const;
    const [lots, levels] = await Promise.all([
      tx.stockLot.findMany({
        where: { ...where, item: { tracksLots: true, archivedAt: null } },
        select,
      }),
      tx.stockLevel.findMany({
        where: { ...where, item: { tracksLots: false, archivedAt: null } },
        select,
      }),
    ]);
    const { expired, soon } = countExpiring(
      [...lots, ...levels].map((r) => ({
        itemId: r.itemId,
        expiresOn: r.expiresOn!.toISOString().slice(0, 10),
      })),
      day,
      until,
    );
    // Not marked: what arrives or gets its date later today is still told.
    if (expired === 0 && soon === 0) return false;
    // The row decides who sends: a second worker's insert waits for this transaction and then finds it taken.
    const [row] = await tx.stockExpiryMessage.createManyAndReturn({
      data: [{ tenantId, warehouseId: warehouse.id, day: new Date(`${day}T00:00:00Z`) }],
      skipDuplicates: true,
      select: { id: true },
    });
    if (!row) return false;
    const readers = await this.members.holders(
      asTenantDb(tx),
      'inventory.stock.read',
      warehouse.locationId,
    );
    await this.notifications.notify(
      tx,
      {
        userIds: readers.map((r) => r.userId),
        kind: 'expiring_stock',
        entityType: 'stock_expiry',
        entityId: row.id,
        params: {
          warehouse: warehouse.name,
          expired: String(expired),
          soon: String(soon),
          days: String(days),
        },
      },
      { actorUserId: null },
    );
    return true;
  }
}

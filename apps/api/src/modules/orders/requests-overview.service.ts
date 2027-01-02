import { Inject, Injectable } from '@nestjs/common';
import {
  addDays,
  REQUESTS_OVERVIEW_ITEMS,
  type RequestsOverviewQuery,
  type RequestsOverviewResponse,
  zonedBound,
  zonedParts,
} from '@durby/shared';
import Decimal from 'decimal.js';
import { SettingsService } from '../../platform/config/settings';
import { AccessService } from '../../platform/rbac';
import { TENANT_PRISMA, type TenantPrismaClient } from '../../platform/tenancy';
import { RequestGoodsReader } from '../inventory';
import { before, trendOf } from './requests-overview';

const COUNTED = { status: { notIn: ['rejected' as const, 'cancelled' as const] } };

/**
 * The overview of branch orders (docs/modules/orders.md → Overview of branch orders, ADR 0112) for those who approve
 * them: one read-only snapshot, read straight from the requests.
 */
@Injectable()
export class RequestsOverviewService {
  constructor(
    @Inject(TENANT_PRISMA) private readonly db: TenantPrismaClient,
    private readonly access: AccessService,
    private readonly settings: SettingsService,
    private readonly goods: RequestGoodsReader,
  ) {}

  async overview(query: RequestsOverviewQuery): Promise<RequestsOverviewResponse> {
    const { from, to, locationId } = query;
    const itemId = query.itemId ?? null;
    const timeZone = await this.settings.get('timezone', {});
    const currency = await this.settings.get('currency', {});
    const priced = await this.access.locationIdsFor('inventory.prices.read');
    const prices = priced === 'all' || priced.length > 0;
    // Limited to some warehouses (ADR 0057): the requests going out of or into them, as in the list.
    const own = await this.access.warehouseIds();
    const visible = own
      ? { OR: [{ fromWarehouseId: { in: [...own] } }, { toWarehouseId: { in: [...own] } }] }
      : {};
    const start = (day: string) => zonedBound(day, '00:00', timeZone);
    const dayOf = (at: Date) => zonedParts(at, timeZone).date;
    const previous = before(from, to);

    return this.db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET TRANSACTION READ ONLY`;
        const first = await tx.stockRequest.findFirst({
          where: { AND: [visible, COUNTED] },
          orderBy: { createdAt: 'asc' },
          select: { createdAt: true },
        });
        const firstOrderOn = first ? dayOf(first.createdAt) : null;
        const comparable = firstOrderOn !== null && firstOrderOn <= previous.from;
        const waiting = await tx.stockRequest.count({
          where: { AND: [visible, { status: 'submitted', ...(locationId ? { locationId } : {}) }] },
        });
        const rows = await tx.stockRequest.findMany({
          where: {
            AND: [
              visible,
              COUNTED,
              { createdAt: { gte: start(previous.from), lt: start(addDays(to, 1)) } },
            ],
          },
          select: {
            id: true,
            locationId: true,
            createdAt: true,
            // The product filtered by; one the warehouse added itself wasn't ordered.
            lines: {
              where: { itemId: itemId ?? undefined, addedAtPacking: false },
              select: { quantity: true },
              take: itemId ? 1 : 0,
            },
          },
        });
        const all = rows
          .map((r) => ({ ...r, day: dayOf(r.createdAt) }))
          .filter((r) => itemId === null || r.lines.length > 0);
        const now = all.filter((r) => r.day >= from);
        const earlier = all.filter((r) => r.day < from);
        const here = (r: { locationId: string }) => !locationId || r.locationId === locationId;
        const mine = now.filter(here);
        const ids = mine.map((r) => r.id);

        const goods = prices
          ? await this.goods.packed(
              now.map((r) => r.id),
              itemId,
              tx,
            )
          : null;
        const mineGoods = goods && locationId ? await this.goods.packed(ids, itemId, tx) : goods;
        const worth = (requests: readonly { id: string }[]) =>
          requests
            .reduce((sum, r) => sum.plus(goods?.values.get(r.id) ?? 0), new Decimal(0))
            .toFixed(2);

        const [arrival] = await tx.$queryRaw<{ hours: string | null }[]>`
          SELECT round(avg(extract(epoch FROM e.at - r.created_at)) / 3600, 1)::text AS hours
          FROM stock_requests r
          JOIN (
            SELECT request_id, min(created_at) AS at FROM stock_request_events
            WHERE request_id = ANY(${ids}::uuid[]) AND status IN ('delivered', 'received')
            GROUP BY request_id
          ) e ON e.request_id = r.id`;
        const [lines] = await tx.$queryRaw<{ total: number; full: number }[]>`
          SELECT count(*)::int AS total,
                 (count(*) FILTER (WHERE l.received_quantity >= l.quantity))::int AS full
          FROM stock_request_lines l
          JOIN stock_requests r ON r.tenant_id = l.tenant_id AND r.id = l.request_id
          WHERE l.request_id = ANY(${ids}::uuid[]) AND r.status = 'received'
            AND NOT l.added_at_packing
            AND (${itemId}::uuid IS NULL OR l.item_id = ${itemId}::uuid)`;

        // Of the branch filtered by, whatever the product: one can go from one product to the next.
        const ofBranch = itemId
          ? rows.filter((r) => dayOf(r.createdAt) >= from && here(r)).map((r) => r.id)
          : ids;
        const top = await tx.$queryRaw<{ id: string; orders: number; quantity: string }[]>`
          SELECT item_id AS id, count(*)::int AS orders, sum(quantity)::text AS quantity
          FROM stock_request_lines
          WHERE request_id = ANY(${ofBranch}::uuid[]) AND NOT added_at_packing
          GROUP BY item_id
          ORDER BY count(*) DESC, item_id
          LIMIT ${REQUESTS_OVERVIEW_ITEMS}`;
        const names = await this.goods.items(
          top.map((i) => i.id),
          tx,
        );

        const ordering = new Set(now.map((r) => r.locationId));
        const main = await tx.warehouse.findFirst({
          where: { isMain: true },
          select: { locationId: true },
        });
        // An archived place, or the main warehouse's own, only with orders in the period.
        const places = await tx.location.findMany({
          where: {
            OR: [
              {
                archivedAt: null,
                isWarehouseSite: false,
                ...(main ? { id: { not: main.locationId } } : {}),
              },
              { id: { in: [...ordering] } },
            ],
          },
          select: { id: true, name: true },
        });
        const branches = places
          .map((place) => {
            const at = (r: { locationId: string }) => r.locationId === place.id;
            const requests = now.filter(at);
            return {
              locationId: place.id,
              name: place.name,
              orders: requests.length,
              previousOrders: comparable ? earlier.filter(at).length : null,
              value: goods ? worth(requests) : null,
              quantity: itemId
                ? requests
                    .reduce(
                      (sum, r) => sum.plus(r.lines[0]?.quantity.toFixed(3) ?? 0),
                      new Decimal(0),
                    )
                    .toFixed(3)
                : null,
            };
          })
          .sort((a, b) => b.orders - a.orders || a.name.localeCompare(b.name));

        return {
          currency,
          firstOrderOn,
          waiting,
          orders: mine.length,
          previousOrders: comparable ? earlier.filter(here).length : null,
          arrivalHours: arrival?.hours == null ? null : Number(arrival.hours),
          lines: lines?.total ?? 0,
          linesInFull: lines?.full ?? 0,
          goods: mineGoods ? { value: worth(mine), withoutCost: mineGoods.withoutCost } : null,
          ...trendOf(
            mine.map((r) => r.day),
            from,
            to,
          ),
          branches,
          items: top.map(({ id, orders, quantity }) => ({
            itemId: id,
            name: names.get(id)?.name ?? '',
            unit: names.get(id)?.unit ?? 'pc',
            orders,
            quantity: new Decimal(quantity).toFixed(3),
          })),
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }
}

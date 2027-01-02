import { Inject, Injectable } from '@nestjs/common';
import {
  addDays,
  REQUESTS_HINTS_ITEMS,
  REQUESTS_OVERVIEW_ITEMS,
  type RequestsHintsResponse,
  type RequestsOverviewQuery,
  type RequestsOverviewResponse,
  zonedBound,
  zonedParts,
} from '@durby/shared';
import Decimal from 'decimal.js';
import { SettingsService } from '../../platform/config/settings';
import { AccessService } from '../../platform/rbac';
import { TENANT_PRISMA, type TenantPrismaClient } from '../../platform/tenancy';
import { RequestGoodsReader, type SuppliedItem } from '../inventory';
import { before, daysIn, daysLeft, quietSince, trendOf } from './requests-overview';

const COUNTED = { status: { notIn: ['rejected' as const, 'cancelled' as const] } };

/** How far back a branch's habit is looked for: silent for longer, it has closed. */
const HABIT_DAYS = 180;
const SPEED_DAYS = 28;
const MIN_SPEED_DAYS = 7;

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
    const prices = await this.seesPrices();
    const visible = await this.visible();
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

  /** What needs a look now (ADR 0113): quiet branches, products running out, stock nobody orders. */
  async hints(): Promise<RequestsHintsResponse> {
    const timeZone = await this.settings.get('timezone', {});
    const currency = await this.settings.get('currency', {});
    const factor = await this.settings.get('orders.quietBranchFactor', {});
    const runsOut = await this.settings.get('orders.runsOutDays', {});
    const notOrderedDays = await this.settings.get('orders.notOrderedDays', {});
    const prices = await this.seesPrices();
    const visible = await this.visible();
    const start = (day: string) => zonedBound(day, '00:00', timeZone);
    const dayOf = (at: Date) => zonedParts(at, timeZone).date;
    const today = dayOf(new Date());

    return this.db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET TRANSACTION READ ONLY`;
        const first = await tx.stockRequest.findFirst({
          where: { AND: [visible, COUNTED] },
          orderBy: { createdAt: 'asc' },
          select: { createdAt: true },
        });
        const rows = await tx.stockRequest.findMany({
          where: {
            AND: [visible, COUNTED, { createdAt: { gte: start(addDays(today, -HABIT_DAYS)) } }],
          },
          select: { locationId: true, fromWarehouseId: true, createdAt: true },
        });
        const branches = await tx.location.findMany({
          where: { archivedAt: null, isWarehouseSite: false },
          select: { id: true, name: true },
        });
        const quietBranches = branches
          .flatMap((b) => {
            const days = rows.filter((r) => r.locationId === b.id).map((r) => dayOf(r.createdAt));
            const quiet = quietSince(days, today, factor);
            return quiet ? [{ locationId: b.id, name: b.name, ...quiet }] : [];
          })
          .sort(
            (a, b) =>
              b.daysSince / b.usualDays - a.daysSince / a.usualDays || a.name.localeCompare(b.name),
          );

        // The speed of the last four weeks; of fewer days when there are no more yet, but at least one week.
        const firstDay = first ? dayOf(first.createdAt) : today;
        const speedDays = Math.min(SPEED_DAYS, daysIn(firstDay, today));
        const supply = await this.goods.supply(
          [...new Set(rows.map((r) => r.fromWarehouseId))],
          start(addDays(today, 1 - speedDays)),
          tx,
        );
        const often = (a: SuppliedItem, b: SuppliedItem) =>
          b.times - a.times || a.name.localeCompare(b.name);
        const moving = speedDays < MIN_SPEED_DAYS ? [] : supply.filter((i) => i.times > 0);
        const inStock = (i: SuppliedItem) => new Decimal(i.quantity).gt(0);
        const outOfStock = moving.filter((i) => !inStock(i)).sort(often);
        const runningOut = moving
          .filter(inStock)
          .flatMap((item) => {
            const left = daysLeft(item.quantity, item.gone, speedDays);
            return left !== null && left <= runsOut ? [{ item, left }] : [];
          })
          .sort((a, b) => a.left - b.left || often(a.item, b.item));

        const since = addDays(today, 1 - notOrderedDays);
        let notOrdered: RequestsHintsResponse['notOrdered'] = null;
        if (first && firstDay <= since) {
          const asked = await tx.stockRequestLine.findMany({
            where: {
              addedAtPacking: false,
              request: { ...COUNTED, createdAt: { gte: start(since) } },
            },
            distinct: ['itemId'],
            select: { itemId: true },
          });
          const wanted = new Set(asked.map((l) => l.itemId));
          const idle = supply
            .filter(
              (i) =>
                !wanted.has(i.itemId) &&
                inStock(i) &&
                // Added since: branches have not had that long to order it.
                dayOf(i.createdAt) < since,
            )
            .sort((a, b) => new Decimal(b.value).comparedTo(a.value));
          notOrdered = {
            days: notOrderedDays,
            count: idle.length,
            value: prices
              ? idle.reduce((sum, i) => sum.plus(i.value), new Decimal(0)).toFixed(2)
              : null,
            currency,
            items: (prices ? idle : idle.sort((a, b) => a.name.localeCompare(b.name)))
              .slice(0, REQUESTS_HINTS_ITEMS)
              .map(hintItem),
          };
        }
        return {
          quietBranches,
          runningOut: {
            count: runningOut.length,
            items: runningOut
              .slice(0, REQUESTS_HINTS_ITEMS)
              .map(({ item, left }) => ({ ...hintItem(item), daysLeft: left })),
          },
          outOfStock: {
            count: outOfStock.length,
            items: outOfStock
              .slice(0, REQUESTS_HINTS_ITEMS)
              .map((i) => ({ ...hintItem(i), times: i.times })),
          },
          notOrdered,
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  private async seesPrices(): Promise<boolean> {
    const at = await this.access.locationIdsFor('inventory.prices.read');
    return at === 'all' || at.length > 0;
  }

  /** Limited to some warehouses (ADR 0057): the requests going out of or into them, as in the list. */
  private async visible() {
    const own = await this.access.warehouseIds();
    return own
      ? { OR: [{ fromWarehouseId: { in: [...own] } }, { toWarehouseId: { in: [...own] } }] }
      : {};
  }
}

const hintItem = ({ itemId, name, unit, quantity }: SuppliedItem) => ({
  itemId,
  name,
  unit,
  quantity: new Decimal(quantity).toFixed(3),
});

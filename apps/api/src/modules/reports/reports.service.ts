import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import Decimal from 'decimal.js';
import {
  businessDay,
  CORRECTION_KINDS,
  type CorrectionKind,
  type CorrectionsReportResponse,
  type OverviewResponse,
  type ReportPlacesResponse,
  type PermissionKey,
  type ProfitReportResponse,
  type ReportQuery,
  type ReservationsReportResponse,
  SALES_CARDS,
  type SalesCategoriesResponse,
  type SalesHoursResponse,
  type SalesItemsResponse,
  type SalesSummaryResponse,
  type TablesReportResponse,
  type TipsReportResponse,
  TURN_TIME_BANDS,
  zonedParts,
} from '@durby/shared';
import { Clock } from '../../platform/auth';
import { SettingsService } from '../../platform/config/settings';
import { ApiError } from '../../platform/http';
import { AccessService, MemberNames } from '../../platform/rbac';
import {
  asTenantDb,
  TENANT_PRISMA,
  type TenantPrismaClient,
  type TenantTransactionClient,
} from '../../platform/tenancy';
import { CatalogLookup } from '../catalog';
import { type ReceiptTip, RefundReader, TipReader } from '../fiscal';
import { ConsumptionCostReader } from '../inventory';
import { PosCorrectionsReader, PosFloorReader } from '../pos';
import { DayFigures } from './day-figures';
import { FactsReader, spansOf } from './facts-reader';
import {
  addSales,
  changePercent,
  type CorrectionSums,
  METRIC,
  NO_SALES,
  percent,
  type ProfitSums,
  salesFigures,
  type SalesSums,
  type TipSums,
} from './metrics';
import { type CardSpans, cardSpans, daysSpan, lastDay, type Span } from './periods';
import { ACTIVE_BRANCHES, type Place, ReportPlaces } from './places';

const locationNotFound = () =>
  new ApiError(HttpStatus.NOT_FOUND, 'reports.location_not_found', 'Location not found.');

/**
 * The reports (docs/modules/reports.md, ADR 0081). Each is read in one read-only snapshot. The guard checks the key for
 * some location; here it narrows the report to the caller's locations.
 */
@Injectable()
export class ReportsService {
  constructor(
    @Inject(TENANT_PRISMA) private readonly db: TenantPrismaClient,
    private readonly access: AccessService,
    private readonly settings: SettingsService,
    private readonly clock: Clock,
    private readonly facts: FactsReader,
    private readonly catalog: CatalogLookup,
    private readonly floor: PosFloorReader,
    private readonly places: ReportPlaces,
    private readonly days: DayFigures,
    private readonly costs: ConsumptionCostReader,
    private readonly tipReader: TipReader,
    private readonly members: MemberNames,
    private readonly tillCorrections: PosCorrectionsReader,
    private readonly refundReader: RefundReader,
  ) {}

  /** The home page (ADR 0082): active locations now, and yesterday against their normal day. */
  overview(): Promise<OverviewResponse> {
    const now = this.clock.now();
    return this.read(
      'reports.sales.read',
      {},
      async (places, tx) => {
        const at = (span: (place: Place) => Span) => this.facts.sales(spansOf(places, span), tx);
        const today = await at(({ clock }) => cardSpans(now, clock).today.figures);
        const lastWeek = await at(({ clock }) => cardSpans(now, clock).today.compare);
        const past = await this.days.of(places, ({ clock }) => lastDay(now, clock), tx);
        const openTables = new Map<string, number>();
        for (const { locationId } of places) {
          openTables.set(locationId, (await this.floor.openOrders(locationId, tx)).length);
        }
        const part = (sales: SalesSums, lastWeekSales: SalesSums, open: number) => ({
          ...salesFigures(sales),
          openTables: open,
          changePercent: changePercent(sales.gross, lastWeekSales.gross),
        });
        const pastSales = (sales: SalesSums) => ({
          gross: METRIC['sales.gross']({ sales }),
          orders: METRIC['sales.orders']({ sales }),
        });
        return {
          currency: await this.settings.get('currency', {}, tx),
          asOf: now.toISOString(),
          hasData: await this.facts.any(
            places.map((p) => p.locationId),
            tx,
          ),
          total: {
            today: part(
              addSales(today.values()),
              addSales(lastWeek.values()),
              [...openTables.values()].reduce((sum, n) => sum + n, 0),
            ),
            yesterday: {
              ...pastSales(past.total.sales),
              normal: past.total.normal,
              leftOut: past.total.leftOut,
            },
          },
          locations: past.places.map(
            ({ place: { locationId, name }, day, sales, days, normal }) => ({
              locationId,
              name,
              today: part(
                today.get(locationId) ?? NO_SALES,
                lastWeek.get(locationId) ?? NO_SALES,
                openTables.get(locationId) ?? 0,
              ),
              yesterday: { day, ...pastSales(sales), normal: normal && { ...normal, days } },
            }),
          ),
        };
      },
      ACTIVE_BRANCHES,
    );
  }

  /** The caller's locations for a report tab, each with its business day now (ADR 0081). */
  placesFor(
    key:
      | 'reports.sales.read'
      | 'reports.reservations.read'
      | 'reports.profit.read'
      | 'reports.tips.read'
      | 'reports.corrections.read',
  ): Promise<ReportPlacesResponse> {
    const now = this.clock.now();
    return this.read(
      key,
      {},
      async (places, tx) => ({
        locale: await this.settings.get('locale', {}, tx),
        currency: await this.settings.get('currency', {}, tx),
        asOf: now.toISOString(),
        places: places.map(({ locationId, name, clock }) => ({
          locationId,
          name,
          today: businessDay(now, clock),
        })),
      }),
      ACTIVE_BRANCHES,
    );
  }

  summary(query: ReportQuery): Promise<SalesSummaryResponse> {
    const now = this.clock.now();
    return this.read('reports.sales.read', query, async (places, tx) => {
      const cards = [];
      for (const key of SALES_CARDS) {
        const at = (part: keyof CardSpans) =>
          this.total(places, ({ clock }) => cardSpans(now, clock)[key][part], tx);
        const figures = await at('figures');
        const compare = await at('compare');
        cards.push({
          key,
          figures: salesFigures(figures),
          compare: salesFigures(compare),
          changePercent: changePercent(figures.gross, compare.gross),
        });
      }
      const period = await this.total(places, periodOf(query), tx);
      return {
        currency: await this.settings.get('currency', {}, tx),
        cards,
        period: {
          ...salesFigures(period),
          secondRoundOrders: period.secondRoundOrders,
          secondRoundRate: METRIC['sales.secondRoundRate']({ sales: period }),
        },
      };
    });
  }

  hours(query: ReportQuery): Promise<SalesHoursResponse> {
    return this.read('reports.sales.read', query, async (places, tx) => {
      const rows = await this.facts.hours(spansOf(places, periodOf(query)), tx);
      const byHour = new Map(rows.map((r) => [r.hour, r]));
      return {
        currency: await this.settings.get('currency', {}, tx),
        data: Array.from(
          { length: 24 },
          (_, hour) => byHour.get(hour) ?? { hour, gross: '0.00', items: 0, orders: 0 },
        ),
      };
    });
  }

  items(query: ReportQuery): Promise<SalesItemsResponse> {
    return this.read('reports.sales.read', query, async (places, tx) => {
      const rows = await this.facts.products(spansOf(places, periodOf(query)), tx);
      const products = await this.catalog.productsByIds(
        rows.map((r) => r.productId),
        asTenantDb(tx),
      );
      return {
        currency: await this.settings.get('currency', {}, tx),
        // A product gone from the catalog keeps its sales, without a name.
        data: rows.map((row) => {
          const product = products.get(row.productId);
          return {
            ...row,
            name: product?.name ?? null,
            categoryName: product?.categoryName ?? null,
          };
        }),
      };
    });
  }

  categories(query: ReportQuery): Promise<SalesCategoriesResponse> {
    return this.read('reports.sales.read', query, async (places, tx) => {
      const rows = await this.facts.products(spansOf(places, periodOf(query)), tx);
      const products = await this.catalog.productsByIds(
        rows.map((r) => r.productId),
        asTenantDb(tx),
      );
      // Products gone from the catalog count together, under no category, so the shares add up.
      const byCategory = new Map<
        string | null,
        { name: string | null; quantity: number; gross: Decimal }
      >();
      let total = new Decimal(0);
      for (const row of rows) {
        const product = products.get(row.productId);
        total = total.plus(row.gross);
        const id = product?.categoryId ?? null;
        const sum = byCategory.get(id);
        byCategory.set(id, {
          name: product?.categoryName ?? null,
          quantity: (sum?.quantity ?? 0) + row.quantity,
          gross: (sum?.gross ?? new Decimal(0)).plus(row.gross),
        });
      }
      return {
        currency: await this.settings.get('currency', {}, tx),
        data: [...byCategory]
          .sort(
            ([, a], [, b]) =>
              b.gross.comparedTo(a.gross) || (a.name ?? '').localeCompare(b.name ?? ''),
          )
          .map(([categoryId, c]) => ({
            categoryId,
            name: c.name,
            quantity: c.quantity,
            gross: c.gross.toFixed(2),
            share: percent(c.gross, total),
          })),
      };
    });
  }

  tables(query: ReportQuery): Promise<TablesReportResponse> {
    return this.read('reports.sales.read', query, async (places, tx) => {
      const rows = await this.facts.tables(spansOf(places, periodOf(query)), tx);
      const open = [];
      for (const { locationId } of places) {
        for (const order of await this.floor.openOrders(locationId, tx)) {
          open.push({ locationId, ...order });
        }
      }
      const named = new Map(
        (
          await this.floor.tables(
            [...rows.map((r) => r.tableId), ...open.map((o) => o.tableId)],
            tx,
          )
        ).map((t) => [t.id, t]),
      );
      const sum = {
        orders: rows.reduce((n, r) => n + r.orders, 0),
        seconds: rows.reduce((n, r) => n + r.seconds, 0),
        open: open.length,
      };
      return {
        orders: sum.orders,
        averageMinutes: METRIC['tables.averageMinutes']({ tables: sum }),
        // A table removed since keeps its times, without a name.
        tables: rows
          .flatMap((row) => {
            const table = named.get(row.tableId);
            const averageMinutes = METRIC['tables.averageMinutes']({
              tables: { orders: row.orders, seconds: row.seconds, open: 0 },
            });
            return averageMinutes !== null
              ? [
                  {
                    tableId: row.tableId,
                    locationId: table?.locationId ?? row.locationId,
                    name: table?.name ?? null,
                    orders: row.orders,
                    averageMinutes,
                  },
                ]
              : [];
          })
          .sort(
            (a, b) =>
              b.averageMinutes - a.averageMinutes || (a.name ?? '').localeCompare(b.name ?? ''),
          ),
        open: open
          .map((o) => ({
            tableId: o.tableId,
            locationId: o.locationId,
            name: named.get(o.tableId)?.name ?? null,
            openedAt: o.openedAt.toISOString(),
            covers: o.covers,
          }))
          .sort((a, b) => a.openedAt.localeCompare(b.openedAt)),
      };
    });
  }

  reservations(query: ReportQuery): Promise<ReservationsReportResponse> {
    return this.read('reports.reservations.read', query, async (places, tx) => {
      const { total, bands } = await this.facts.reservations(spansOf(places, periodOf(query)), tx);
      const sums = { reservations: total };
      return {
        covers: METRIC['reservations.covers'](sums),
        walkInCovers: total.walkInCovers,
        kept: total.kept,
        noShows: total.noShows,
        noShowRate: METRIC['reservations.noShowRate'](sums),
        turnMinutes: METRIC['reservations.turnMinutes'](sums),
        turnTimes: TURN_TIME_BANDS.map((band, i) => ({
          ...band,
          bookings: bands[i]?.bookings ?? 0,
          minutes: METRIC['reservations.turnMinutes']({
            reservations: {
              ...total,
              turns: bands[i]?.bookings ?? 0,
              turnSeconds: bands[i]?.seconds ?? 0,
            },
          }),
        })),
      };
    });
  }

  /**
   * Revenue without VAT against the ingredient cost booked when each line was sent (ADR 0107), per business day of
   * its location and per dish. A line costs its sent portions' average × the portions still sold, so voids net out.
   */
  profit(query: ReportQuery): Promise<ProfitReportResponse> {
    return this.read('reports.profit.read', query, async (places, tx) => {
      // One query per location, so each line is put on its own location's business day.
      const all = [];
      for (const place of places) {
        for (const l of await this.facts.lines(spansOf([place], periodOf(query)), tx)) {
          all.push({ ...l, day: businessDay(l.sentAt, place.clock) });
        }
      }
      const perPortion = new Map(
        (
          await this.costs.lineCosts(
            all.map((l) => l.lineId),
            asTenantDb(tx),
          )
        ).map((c) => [c.lineId, new Decimal(c.perPortion)]),
      );
      const totals = new ProfitSum();
      const days = new Map<string, ProfitSum>();
      const dishes = new Map<string, ProfitSum & { quantity: number; costedQuantity: number }>();
      for (const line of all) {
        if (line.net === null) continue;
        const unit = perPortion.get(line.lineId);
        const cost = unit?.times(line.quantity) ?? null;
        totals.add(line.net, cost);
        if (!days.has(line.day)) days.set(line.day, new ProfitSum());
        days.get(line.day)!.add(line.net, cost);
        const dish =
          dishes.get(line.productId) ??
          Object.assign(new ProfitSum(), { quantity: 0, costedQuantity: 0 });
        dishes.set(line.productId, dish);
        dish.add(line.net, cost);
        dish.quantity += line.quantity;
        if (cost) dish.costedQuantity += line.quantity;
      }
      const products = await this.catalog.productsByIds([...dishes.keys()], asTenantDb(tx));
      const target = await this.settings.get('inventory.targetFoodCostPercent', {}, tx);
      return {
        currency: await this.settings.get('currency', {}, tx),
        targetCostPercent: target,
        totals: totals.figures(),
        days: [...days]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([day, sum]) => ({ day, ...sum.figures() })),
        dishes: [...dishes]
          .map(([productId, sum]) => ({
            productId,
            name: products.get(productId)?.name ?? null,
            quantity: sum.quantity,
            costPerPortion:
              sum.costedQuantity > 0
                ? sum.cost.div(sum.costedQuantity).toDecimalPlaces(2).toFixed(2)
                : null,
            ...sum.figures(),
            aboveTarget:
              !sum.costedNet.isZero() && sum.cost.div(sum.costedNet).times(100).greaterThan(target),
          }))
          .sort(
            (a, b) =>
              Number(a.costPerPortion === null) - Number(b.costPerPortion === null) ||
              new Decimal(b.profit).comparedTo(a.profit) ||
              (a.name ?? '').localeCompare(b.name ?? ''),
          ),
      };
    });
  }

  /** Tips per person who took the payment and per business day of their location (ADR 0108). */
  tips(query: ReportQuery): Promise<TipsReportResponse> {
    return this.read('reports.tips.read', query, async (places, tx) => {
      const totals = new TipSum();
      const people = new Map<string, TipSum>();
      const days = new Map<string, TipSum>();
      // One query per location, so each tip is put on its own location's business day.
      for (const place of places) {
        const spans = spansOf([place], periodOf(query));
        for (const tip of await this.tipReader.tips(spans, asTenantDb(tx))) {
          totals.add(tip);
          sumOf(people, tip.userId).add(tip);
          sumOf(days, businessDay(tip.at, place.clock)).add(tip);
        }
      }
      const names = await this.members.forUsers(asTenantDb(tx), [...people.keys()]);
      return {
        currency: await this.settings.get('currency', {}, tx),
        totals: totals.figures(),
        people: [...people]
          .map(([userId, sum]) => ({ userId, name: names.get(userId) ?? null, ...sum.figures() }))
          .sort(
            (a, b) =>
              new Decimal(b.total).comparedTo(a.total) ||
              (a.name ?? '').localeCompare(b.name ?? '') ||
              a.userId.localeCompare(b.userId),
          ),
        days: [...days]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([day, sum]) => ({ day, ...sum.figures() })),
      };
    });
  }

  /** Everything taken back, given away or left unpaid, with who did it and why (ADR 0111). */
  corrections(query: ReportQuery): Promise<CorrectionsReportResponse> {
    return this.read('reports.corrections.read', query, async (places, tx) => {
      const db = asTenantDb(tx);
      const spans = spansOf(places, periodOf(query));
      const refunds = await this.refundReader.refunds(spans, db);
      const tables = await this.tillCorrections.checkTables(
        refunds.flatMap((r) => r.guestCheckId ?? []),
        db,
      );
      const rows = [
        ...(await this.tillCorrections.corrections(spans, db)),
        ...refunds.map(({ number, guestCheckId, ...refund }) => ({
          ...refund,
          kind: 'refund' as const,
          tableName: tables.get(guestCheckId ?? '') ?? null,
          subject: number,
          quantity: null,
        })),
      ].sort((a, b) => b.at.getTime() - a.at.getTime() || a.id.localeCompare(b.id));
      const names = await this.members.forUsers(db, [
        ...new Set(rows.flatMap((r) => r.userId ?? [])),
      ]);
      const nameOf = (userId: string | null) => (userId && names.get(userId)) || null;
      const zones = new Map(places.map((p) => [p.locationId, p.clock.timeZone]));
      const totals = new CorrectionSum();
      const people = new Map<string | null, CorrectionSum>();
      for (const row of rows) {
        totals.add(row.kind, row.amount);
        if (!people.has(row.userId)) people.set(row.userId, new CorrectionSum());
        people.get(row.userId)!.add(row.kind, row.amount);
      }
      return {
        currency: await this.settings.get('currency', {}, tx),
        totals: totals.figures(),
        people: [...people]
          .map(([userId, sum]) => ({ userId, name: nameOf(userId), ...sum.figures() }))
          .sort(
            (a, b) =>
              Number(a.name === null) - Number(b.name === null) ||
              (a.name ?? '').localeCompare(b.name ?? '') ||
              (a.userId ?? '').localeCompare(b.userId ?? ''),
          ),
        entries: rows.map(({ at, tableName, ...row }) => {
          const { date, time } = zonedParts(at, zones.get(row.locationId)!);
          return { ...row, date, time, table: tableName, name: nameOf(row.userId) };
        }),
      };
    });
  }

  /** Sums over all places, each over its own span. */
  private async total(places: Place[], span: (place: Place) => Span, tx: TenantTransactionClient) {
    return addSales((await this.facts.sales(spansOf(places, span), tx)).values());
  }

  /** One read-only snapshot over the caller's locations, or the one asked for (404 when they can't read it). */
  private async read<T>(
    key: PermissionKey,
    query: { locationId?: string | undefined },
    fn: (places: Place[], tx: TenantTransactionClient) => Promise<T>,
    only: { archivedAt?: null; isWarehouseSite?: false } = {},
  ): Promise<T> {
    const scope = await this.access.locationIdsFor(key);
    // Loaded once for the request, so each location's settings below cost no further read of the stored values.
    await this.settings.get('timezone');
    return this.db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET TRANSACTION READ ONLY`;
        const places = await this.places.load(
          {
            ...only,
            ...(scope === 'all' ? {} : { id: { in: scope } }),
            ...(query.locationId ? { AND: { id: query.locationId } } : {}),
          },
          tx,
        );
        if (query.locationId && places.length === 0) throw locationNotFound();
        return fn(places, tx);
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }
}

/** Net sales, and the part of them with a recorded cost against that cost. */
class ProfitSum implements ProfitSums {
  net = new Decimal(0);
  costedNet = new Decimal(0);
  cost = new Decimal(0);

  add(net: string, cost: Decimal | null): void {
    this.net = this.net.plus(net);
    if (cost === null) return;
    this.costedNet = this.costedNet.plus(net);
    this.cost = this.cost.plus(cost);
  }

  figures() {
    const sums = { profit: this };
    return {
      net: METRIC['profit.net'](sums),
      costedNet: this.costedNet.toFixed(2),
      uncostedNet: this.net.minus(this.costedNet).toFixed(2),
      cost: METRIC['profit.cost'](sums),
      profit: METRIC['profit.profit'](sums),
      costPercent: METRIC['profit.costPercent'](sums),
    };
  }
}

/** Tips by method; a storno takes its tip and its payment off. */
class TipSum implements TipSums {
  cash = new Decimal(0);
  card = new Decimal(0);
  count = 0;

  add({ method, tip }: ReceiptTip): void {
    this[method] = this[method].plus(tip);
    this.count += tip.startsWith('-') ? -1 : 1;
  }

  figures() {
    const sums = { tips: this };
    return {
      total: METRIC['tips.total'](sums),
      cash: METRIC['tips.cash'](sums),
      card: METRIC['tips.card'](sums),
      count: METRIC['tips.count'](sums),
    };
  }
}

/** Corrections by kind: how many, and how much. */
class CorrectionSum {
  private readonly sums = Object.fromEntries(
    CORRECTION_KINDS.map((kind) => [kind, { count: 0, amount: new Decimal(0) }]),
  ) as CorrectionSums;

  add(kind: CorrectionKind, amount: string): void {
    const sum = this.sums[kind];
    sum.count += 1;
    sum.amount = sum.amount.plus(amount);
  }

  figures() {
    const sums = { corrections: this.sums };
    const { unpaid, item, bill, discount, refund } = this.sums;
    return {
      unpaid: { count: unpaid.count, amount: METRIC['corrections.unpaid'](sums) },
      item: { count: item.count, amount: METRIC['corrections.items'](sums) },
      bill: { count: bill.count, amount: METRIC['corrections.bills'](sums) },
      discount: { count: discount.count, amount: METRIC['corrections.discounts'](sums) },
      refund: { count: refund.count, amount: METRIC['corrections.refunds'](sums) },
    };
  }
}

function sumOf(sums: Map<string, TipSum>, key: string): TipSum {
  const sum = sums.get(key) ?? new TipSum();
  sums.set(key, sum);
  return sum;
}

const periodOf =
  (query: ReportQuery) =>
  ({ clock }: Place): Span =>
    daysSpan(query.from, query.to, clock);

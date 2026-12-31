import Decimal from 'decimal.js';
import type { CorrectionKind, MetricKey, SalesFigures } from '@durby/shared';

/** What the fact tables answer for a span, before any metric is worked out. */
export interface SalesSums {
  gross: Decimal;
  items: number;
  orders: number;
  secondRoundOrders: number;
}

export interface TableSums {
  orders: number;
  seconds: number;
  open: number;
}

export interface ReservationSums {
  covers: number;
  walkInCovers: number;
  kept: number;
  noShows: number;
  turns: number;
  turnSeconds: number;
}

/** The same weekdays before yesterday that had orders (ADR 0082). */
export interface NormalDaySums {
  gross: Decimal;
  days: number;
  yesterday: Decimal;
}

/** Sales without VAT, and the part of them with a recorded ingredient cost against that cost (ADR 0107). */
export interface ProfitSums {
  net: Decimal;
  costedNet: Decimal;
  cost: Decimal;
}

/** Tips by method, and payments with a tip minus cancelled ones (ADR 0108). */
export interface TipSums {
  cash: Decimal;
  card: Decimal;
  count: number;
}

/** Cancelled, discounted, refunded and unpaid amounts, and how many of each (ADR 0111). */
export type CorrectionSums = Record<CorrectionKind, { count: number; amount: Decimal }>;

export interface MetricSums {
  corrections: CorrectionSums;
  tips: TipSums;
  profit: ProfitSums;
  sales: SalesSums;
  normal: NormalDaySums;
  tables: TableSums;
  reservations: ReservationSums;
}

export const NO_SALES: SalesSums = {
  gross: new Decimal(0),
  items: 0,
  orders: 0,
  secondRoundOrders: 0,
};

/** `part` of `whole` in percent, one decimal; null when there is no whole. */
export function percent(part: Decimal.Value, whole: Decimal.Value): string | null {
  const total = new Decimal(whole);
  if (total.isZero()) return null;
  const value = new Decimal(part).times(100).dividedBy(total).toDecimalPlaces(1);
  // -0.04 % rounds to zero, not to "-0.0".
  return value.abs().toFixed(1) === '0.0' ? '0.0' : value.toFixed(1);
}

const minutes = (seconds: number, count: number): number | null =>
  count === 0 ? null : Math.round(seconds / 60 / count);

function normalGross({ gross, days }: NormalDaySums): Decimal | null {
  return days === 0 ? null : gross.dividedBy(days).toDecimalPlaces(2);
}

/**
 * The one definition of each metric (docs/modules/reports.md → Metrics): every response takes its figures from here.
 * Typed by the registry: a metric without a function doesn't compile.
 */
export const METRIC = {
  'sales.gross': ({ sales }: Pick<MetricSums, 'sales'>) => sales.gross.toFixed(2),
  'sales.items': ({ sales }: Pick<MetricSums, 'sales'>) => sales.items,
  'sales.orders': ({ sales }: Pick<MetricSums, 'sales'>) => sales.orders,
  'sales.averageOrder': ({ sales }: Pick<MetricSums, 'sales'>) =>
    sales.orders === 0 ? null : sales.gross.dividedBy(sales.orders).toFixed(2),
  'sales.secondRoundRate': ({ sales }: Pick<MetricSums, 'sales'>) =>
    percent(sales.secondRoundOrders, sales.orders),
  'sales.normalDay': ({ normal }: Pick<MetricSums, 'normal'>) =>
    normalGross(normal)?.toFixed(2) ?? null,
  'sales.vsNormalDay': ({ normal }: Pick<MetricSums, 'normal'>) => {
    const gross = normalGross(normal);
    return gross === null ? null : changePercent(normal.yesterday, gross);
  },
  'tables.averageMinutes': ({ tables }: Pick<MetricSums, 'tables'>) =>
    minutes(tables.seconds, tables.orders),
  'tables.open': ({ tables }: Pick<MetricSums, 'tables'>) => tables.open,
  'reservations.covers': ({ reservations }: Pick<MetricSums, 'reservations'>) =>
    reservations.covers,
  'reservations.noShowRate': ({ reservations: r }: Pick<MetricSums, 'reservations'>) =>
    percent(r.noShows, r.noShows + r.kept),
  'reservations.turnMinutes': ({ reservations: r }: Pick<MetricSums, 'reservations'>) =>
    minutes(r.turnSeconds, r.turns),
  'profit.net': ({ profit }: Pick<MetricSums, 'profit'>) => profit.net.toFixed(2),
  'profit.cost': ({ profit }: Pick<MetricSums, 'profit'>) =>
    profit.cost.toDecimalPlaces(2).toFixed(2),
  'profit.profit': ({ profit }: Pick<MetricSums, 'profit'>) =>
    profit.costedNet.minus(profit.cost).toDecimalPlaces(2).toFixed(2),
  'profit.costPercent': ({ profit }: Pick<MetricSums, 'profit'>) =>
    percent(profit.cost, profit.costedNet),
  'tips.total': ({ tips }: Pick<MetricSums, 'tips'>) => tips.cash.plus(tips.card).toFixed(2),
  'tips.cash': ({ tips }: Pick<MetricSums, 'tips'>) => tips.cash.toFixed(2),
  'tips.card': ({ tips }: Pick<MetricSums, 'tips'>) => tips.card.toFixed(2),
  'tips.count': ({ tips }: Pick<MetricSums, 'tips'>) => tips.count,
  'corrections.unpaid': ({ corrections: c }: Pick<MetricSums, 'corrections'>) =>
    c.unpaid.amount.toFixed(2),
  'corrections.items': ({ corrections: c }: Pick<MetricSums, 'corrections'>) =>
    c.item.amount.toFixed(2),
  'corrections.bills': ({ corrections: c }: Pick<MetricSums, 'corrections'>) =>
    c.bill.amount.toFixed(2),
  'corrections.discounts': ({ corrections: c }: Pick<MetricSums, 'corrections'>) =>
    c.discount.amount.toFixed(2),
  'corrections.refunds': ({ corrections: c }: Pick<MetricSums, 'corrections'>) =>
    c.refund.amount.toFixed(2),
} as const satisfies Record<MetricKey, (sums: MetricSums) => string | number | null>;

export function salesFigures(sales: SalesSums): SalesFigures {
  return {
    gross: METRIC['sales.gross']({ sales }),
    items: METRIC['sales.items']({ sales }),
    orders: METRIC['sales.orders']({ sales }),
    averageOrder: METRIC['sales.averageOrder']({ sales }),
  };
}

export function addSales(rows: Iterable<SalesSums>): SalesSums {
  let sum = NO_SALES;
  for (const row of rows) {
    sum = {
      gross: sum.gross.plus(row.gross),
      items: sum.items + row.items,
      orders: sum.orders + row.orders,
      secondRoundOrders: sum.secondRoundOrders + row.secondRoundOrders,
    };
  }
  return sum;
}

/** How much more (or less) `now` is than `before` in percent, one decimal; null when there is nothing before. */
export function changePercent(now: Decimal, before: Decimal): string | null {
  return before.greaterThan(0) ? percent(now.minus(before), before) : null;
}

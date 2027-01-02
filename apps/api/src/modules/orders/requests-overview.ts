import {
  addDays,
  type LocalDate,
  REQUESTS_OVERVIEW_BUCKETS,
  type RequestsOverviewBucket,
  WEEKDAYS,
  weekdayOf,
} from '@durby/shared';
import Decimal from 'decimal.js';

/** Days and columns of the overview of branch orders (docs/modules/orders.md, ADR 0112). Pure. */

/** Days from `from` to `to`, both included. */
export const daysIn = (from: LocalDate, to: LocalDate): number =>
  Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;

/** As many days right before. */
export const before = (from: LocalDate, to: LocalDate): { from: LocalDate; to: LocalDate } => ({
  from: addDays(from, -daysIn(from, to)),
  to: addDays(from, -1),
});

/** So that a phone shows every column: days up to two weeks, weeks up to half a year, then months. */
export function bucketFor(from: LocalDate, to: LocalDate): RequestsOverviewBucket {
  const [day, week, month] = REQUESTS_OVERVIEW_BUCKETS;
  const days = daysIn(from, to);
  return days <= 14 ? day : days <= 184 ? week : month;
}

/** The last day of the day's column: itself, the Sunday of its week or the end of its month. */
function bucketEnd(day: LocalDate, bucket: RequestsOverviewBucket): LocalDate {
  if (bucket === 'day') return day;
  if (bucket === 'week') return addDays(day, 6 - WEEKDAYS.indexOf(weekdayOf(day)));
  const next = addDays(`${day.slice(0, 7)}-28`, 4);
  return addDays(`${next.slice(0, 7)}-01`, -1);
}

/** Orders per column from `from` to `to`, without gaps. */
export function trendOf(
  days: readonly LocalDate[],
  from: LocalDate,
  to: LocalDate,
): { bucket: RequestsOverviewBucket; trend: { from: string; to: string; orders: number }[] } {
  const bucket = bucketFor(from, to);
  const trend: { from: string; to: string; orders: number }[] = [];
  for (let start = from; start <= to;) {
    const whole = bucketEnd(start, bucket);
    const end = whole < to ? whole : to;
    const first = start;
    trend.push({
      from: first,
      to: end,
      orders: days.filter((d) => d >= first && d <= end).length,
    });
    start = addDays(end, 1);
  }
  return { bucket, trend };
}

/** Gaps between order days that make a habit, and the latest ones looked at. */
const MIN_GAPS = 3;
const MAX_GAPS = 10;
/** A weekend is no silence, however often a branch orders. */
const ALWAYS_FINE_DAYS = 3;

/**
 * Whether a branch is silent for longer than `factor` times its usual days between orders: the median of its latest
 * gaps, so one holiday doesn't count. Null: it isn't, or it has ordered too rarely to tell.
 */
export function quietSince(
  orderDays: readonly LocalDate[],
  today: LocalDate,
  factor: number,
): { daysSince: number; usualDays: number } | null {
  const days = [...new Set(orderDays)].sort();
  const last = days.at(-1);
  if (last === undefined) return null;
  const gaps = days
    .slice(1)
    .map((day, i) => daysIn(days[i]!, day) - 1)
    .slice(-MAX_GAPS)
    .sort((a, b) => a - b);
  if (gaps.length < MIN_GAPS) return null;
  const middle = gaps.length / 2;
  const usualDays = Number.isInteger(middle)
    ? Math.ceil((gaps[middle - 1]! + gaps[middle]!) / 2)
    : gaps[Math.floor(middle)]!;
  const daysSince = daysIn(last, today) - 1;
  return daysSince > Math.max(usualDays * factor, ALWAYS_FINE_DAYS)
    ? { daysSince, usualDays }
    : null;
}

/** Whole days the stock lasts when `gone` went out in `days`; null when nothing did. */
export function daysLeft(stock: string, gone: string, days: number): number | null {
  const out = new Decimal(gone);
  if (out.lte(0)) return null;
  return Decimal.max(0, new Decimal(stock).times(days).div(out)).floor().toNumber();
}

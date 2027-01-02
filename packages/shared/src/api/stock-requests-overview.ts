import { z } from 'zod';
import { addDays, isLocalDate } from '../time/zoned';
import { STOCK_UNITS } from './inventory';
import { REPORT_MAX_DAYS } from './reports';

/**
 * Branch orders at a glance (docs/modules/orders.md → Overview of branch orders, ADR 0112): how many, which branches,
 * which products, how fast and how complete.
 */

const localDate = z.string().refine(isLocalDate);

/** The blocks of the page; the organization hides what it doesn't need (setting `orders.overview`). */
export const REQUESTS_OVERVIEW_BLOCKS = ['figures', 'hints', 'trend', 'branches', 'items'] as const;
export type RequestsOverviewBlock = (typeof REQUESTS_OVERVIEW_BLOCKS)[number];

/** The periods offered, in days up to today. */
export const REQUESTS_OVERVIEW_DAYS = [7, 30, 90, 365] as const;

export const requestsOverviewSettingSchema = z.strictObject({
  /** The period the page opens with. */
  days: z.union(REQUESTS_OVERVIEW_DAYS.map((d) => z.literal(d))),
  /** Hidden, not shown: a block added later appears. */
  hidden: z
    .array(z.enum(REQUESTS_OVERVIEW_BLOCKS))
    .max(REQUESTS_OVERVIEW_BLOCKS.length)
    .refine((blocks) => new Set(blocks).size === blocks.length, { message: 'Each block once' }),
});
export type RequestsOverviewSetting = z.infer<typeof requestsOverviewSettingSchema>;

/** Calendar days of the organization, both included. */
export const requestsOverviewQuerySchema = z
  .strictObject({
    from: localDate,
    to: localDate,
    locationId: z.uuid().optional(),
    itemId: z.uuid().optional(),
  })
  .refine(
    (q) =>
      isLocalDate(q.from) &&
      isLocalDate(q.to) &&
      q.from <= q.to &&
      q.to < addDays(q.from, REPORT_MAX_DAYS),
    { path: ['to'] },
  );
export type RequestsOverviewQuery = z.infer<typeof requestsOverviewQuerySchema>;

export const REQUESTS_OVERVIEW_BUCKETS = ['day', 'week', 'month'] as const;
export type RequestsOverviewBucket = (typeof REQUESTS_OVERVIEW_BUCKETS)[number];

/** Rejected and cancelled requests count nowhere. */
export const requestsOverviewResponseSchema = z.object({
  currency: z.string(),
  /** The day of the organization's first request, whatever the filter; null: none yet. */
  firstOrderOn: z.string().nullable(),
  /** Waiting for approval now, whatever the period. */
  waiting: z.int(),
  orders: z.int(),
  /** In as many days before; null when the first request is younger than that. */
  previousOrders: z.int().nullable(),
  /** From sent to arrived, on average; null without an arrival. */
  arrivalHours: z.number().nullable(),
  /** Requested lines of received requests, and those that arrived with at least what was asked. */
  lines: z.int(),
  linesInFull: z.int(),
  /** What was packed, at purchase cost; null for who doesn't see prices (ADR 0060). */
  goods: z
    .object({
      value: z.string(),
      /** Products packed without a known cost, so missing in the value. */
      withoutCost: z.int(),
    })
    .nullable(),
  bucket: z.enum(REQUESTS_OVERVIEW_BUCKETS),
  /** Without gaps; the first and last may be cut by the period. */
  trend: z.array(z.object({ from: z.string(), to: z.string(), orders: z.int() })),
  /** Every active branch, most orders first; the branch filter doesn't narrow it. */
  branches: z.array(
    z.object({
      locationId: z.uuid(),
      name: z.string(),
      orders: z.int(),
      previousOrders: z.int().nullable(),
      value: z.string().nullable(),
      /** Asked of the product filtered by; null without one. */
      quantity: z.string().nullable(),
    }),
  ),
  /** In the most orders first, at most REQUESTS_OVERVIEW_ITEMS; the product filter doesn't narrow it. */
  items: z.array(
    z.object({
      itemId: z.uuid(),
      name: z.string(),
      unit: z.enum(STOCK_UNITS),
      orders: z.int(),
      quantity: z.string(),
    }),
  ),
});
export type RequestsOverviewResponse = z.infer<typeof requestsOverviewResponseSchema>;

/** Ranked by orders: quantities in different units can't be compared. */
export const REQUESTS_OVERVIEW_ITEMS = 20;

/** Products listed per hint; the counts are of all. */
export const REQUESTS_HINTS_ITEMS = 20;

const hintItem = z.object({
  itemId: z.uuid(),
  name: z.string(),
  unit: z.enum(STOCK_UNITS),
  /** In the warehouses branches are supplied from. */
  quantity: z.string(),
});

/** What needs a look now (ADR 0113), whatever the period and the filters of the page. */
export const requestsHintsResponseSchema = z.object({
  /** Branches silent for longer than is usual for them, the longest over it first. */
  quietBranches: z.array(
    z.object({
      locationId: z.uuid(),
      name: z.string(),
      daysSince: z.int(),
      usualDays: z.int(),
    }),
  ),
  /**
   * Products in stock that run out within `orders.runsOutDays` at the speed of the last weeks: soonest first, then what
   * went out most often.
   */
  runningOut: z.object({
    count: z.int(),
    items: z.array(hintItem.extend({ daysLeft: z.int() })),
  }),
  /** Products that went out in the last weeks and are gone, what went out most often first. Default for older apis. */
  outOfStock: z
    .object({
      count: z.int(),
      items: z.array(
        hintItem.extend({
          /** How often it went out in the last four weeks. */
          times: z.int(),
        }),
      ),
    })
    .default({ count: 0, items: [] }),
  /** In stock, and no branch asked for them in `days`; null while there are no orders that old. */
  notOrdered: z
    .object({
      days: z.int(),
      count: z.int(),
      /** At purchase cost; null for who doesn't see prices (ADR 0060). */
      value: z.string().nullable(),
      currency: z.string(),
      items: z.array(hintItem),
    })
    .nullable(),
});
export type RequestsHintsResponse = z.infer<typeof requestsHintsResponseSchema>;

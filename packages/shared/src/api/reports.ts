import { z } from 'zod';
import { addDays, isLocalDate } from '../time/zoned';

/** Queries and responses of `/reports` (docs/modules/reports.md, ADR 0081). Money: gross, two decimals. */

/** Longest period of one report, in days. */
export const REPORT_MAX_DAYS = 366;

const localDate = z.string().refine(isLocalDate);
const money = z.string();

/** Business days `from`–`to`, both included; without `locationId`, every location the caller may read. */
export const reportQuerySchema = z
  .strictObject({ from: localDate, to: localDate, locationId: z.uuid().optional() })
  .refine(
    // A refinement also runs when a date is invalid; addDays throws on those.
    (q) =>
      isLocalDate(q.from) &&
      isLocalDate(q.to) &&
      q.from <= q.to &&
      q.to < addDays(q.from, REPORT_MAX_DAYS),
    { path: ['to'] },
  );

export const salesFiguresSchema = z.object({
  gross: money,
  items: z.int(),
  orders: z.int(),
  /** Null without orders. */
  averageOrder: money.nullable(),
});

export const SALES_CARDS = ['today', 'yesterday', 'week'] as const;

export const salesCardSchema = z.object({
  key: z.enum(SALES_CARDS),
  figures: salesFiguresSchema,
  /** The same weekday (or span of the week) a week earlier; today and this week up to the same time. */
  compare: salesFiguresSchema,
  /** Change of `gross` in percent, one decimal; null when the comparison has no sales. */
  changePercent: z.string().nullable(),
});

export const salesSummaryResponseSchema = z.object({
  currency: z.string(),
  cards: z.array(salesCardSchema),
  period: salesFiguresSchema.extend({
    /** Orders with two or more rounds, and their share in percent (one decimal, null without orders). */
    secondRoundOrders: z.int(),
    secondRoundRate: z.string().nullable(),
  }),
});

/** How many same weekdays a normal day looks at (ADR 0082). */
export const NORMAL_DAY_WEEKS = 4;

const overviewTodaySchema = salesFiguresSchema.extend({
  /** Open orders now. */
  openTables: z.int(),
  /** Against the same weekday last week up to the same time; null when that has no sales. */
  changePercent: z.string().nullable(),
});

const normalDaySchema = z.object({
  gross: money,
  /** Yesterday minus the normal day, in money. */
  difference: money,
  /** In percent, one decimal; null when the normal day is zero. */
  changePercent: z.string().nullable(),
});

export const overviewResponseSchema = z.object({
  currency: z.string(),
  asOf: z.iso.datetime(),
  /** False while these locations have no report data at all. */
  hasData: z.boolean(),
  total: z.object({
    today: overviewTodaySchema,
    yesterday: z.object({
      gross: money,
      orders: z.int(),
      /** Over the locations that have a normal day; `compared` is their yesterday. */
      normal: normalDaySchema.extend({ compared: money }).nullable(),
      /** Locations without a normal day. */
      leftOut: z.int(),
    }),
  }),
  /** Active locations without warehouse sites, by name. */
  locations: z.array(
    z.object({
      locationId: z.uuid(),
      name: z.string(),
      today: overviewTodaySchema,
      yesterday: z.object({
        /** The location's business day. */
        day: localDate,
        gross: money,
        orders: z.int(),
        /** `days`: how many of the four weekdays had orders; null when none did. */
        normal: normalDaySchema.extend({ days: z.int() }).nullable(),
      }),
    }),
  ),
});

export const salesHoursResponseSchema = z.object({
  currency: z.string(),
  /** All 24 wall-clock hours. */
  data: z.array(z.object({ hour: z.int(), gross: money, items: z.int(), orders: z.int() })),
});

export const salesItemsResponseSchema = z.object({
  currency: z.string(),
  /** Products sold at least once in the period, most sold first. */
  data: z.array(
    z.object({
      productId: z.uuid(),
      /** null: no longer in the catalog; its sales still count. */
      name: z.string().nullable(),
      categoryName: z.string().nullable(),
      quantity: z.int(),
      gross: money,
    }),
  ),
});

export const salesCategoriesResponseSchema = z.object({
  currency: z.string(),
  data: z.array(
    z.object({
      /** null: products no longer in the catalog, together. */
      categoryId: z.uuid().nullable(),
      name: z.string().nullable(),
      quantity: z.int(),
      gross: money,
      /** Percent of the period's gross, one decimal; null when that is zero. */
      share: z.string().nullable(),
    }),
  ),
});

export const tablesReportResponseSchema = z.object({
  /** Closed orders in the period, without those merged away. */
  orders: z.int(),
  averageMinutes: z.int().nullable(),
  tables: z.array(
    z.object({
      tableId: z.uuid(),
      locationId: z.uuid(),
      /** null: the table was removed since. */
      name: z.string().nullable(),
      orders: z.int(),
      averageMinutes: z.int(),
    }),
  ),
  /** Open now, whatever the period. */
  open: z.array(
    z.object({
      tableId: z.uuid(),
      locationId: z.uuid(),
      name: z.string().nullable(),
      openedAt: z.iso.datetime(),
      covers: z.int().nullable(),
    }),
  ),
});

/** Party sizes turn times are grouped by; `max` null = and more. */
export const TURN_TIME_BANDS = [
  { min: 1, max: 2 },
  { min: 3, max: 4 },
  { min: 5, max: 6 },
  { min: 7, max: null },
] as const;

export const reservationsReportResponseSchema = z.object({
  /** Guests of seated and finished bookings, walk-ins included. */
  covers: z.int(),
  walkInCovers: z.int(),
  /** Seated and finished bookings without walk-ins. */
  kept: z.int(),
  noShows: z.int(),
  noShowRate: z.string().nullable(),
  turnMinutes: z.int().nullable(),
  turnTimes: z.array(
    z.object({
      min: z.int(),
      max: z.int().nullable(),
      bookings: z.int(),
      minutes: z.int().nullable(),
    }),
  ),
});

/** Revenue without VAT against the ingredient cost booked when sold (ADR 0107); `costed*` covers lines with a cost. */
const profitFiguresSchema = z.object({
  /** All sales without VAT. */
  net: money,
  /** Sales without VAT of the lines with a recorded cost. */
  costedNet: money,
  /** net − costedNet: left out of cost and profit (no recipe, or sold before costs were kept). */
  uncostedNet: money,
  cost: money,
  /** costedNet − cost. */
  profit: money,
  /** cost ÷ costedNet as a percentage, one decimal; null without costed sales. */
  costPercent: z.string().nullable(),
});

export const profitReportResponseSchema = z.object({
  currency: z.string(),
  /** `inventory.targetFoodCostPercent`: dishes above it are marked. */
  targetCostPercent: z.int(),
  totals: profitFiguresSchema,
  /** Business days with sales, oldest first. */
  days: z.array(profitFiguresSchema.extend({ day: z.iso.date() })),
  /** Dishes sold, most profit first; those without any recorded cost last. */
  dishes: z.array(
    profitFiguresSchema.extend({
      productId: z.uuid(),
      /** null: no longer in the catalog. */
      name: z.string().nullable(),
      quantity: z.int(),
      /** Average cost of one portion; null without a recorded cost. */
      costPerPortion: money.nullable(),
      /** Its cost share is above `targetCostPercent`. */
      aboveTarget: z.boolean(),
    }),
  ),
});

/** Tips (ADR 0108): paid on top of the bill, not revenue. A cancelled payment takes its tip back. */
const tipFiguresSchema = z.object({
  total: money,
  /** cash + card = total. */
  cash: money,
  card: money,
  /** Payments with a tip minus cancelled ones; negative when more were cancelled than taken. */
  count: z.int(),
});

export const tipsReportResponseSchema = z.object({
  currency: z.string(),
  totals: tipFiguresSchema,
  /** Who took the payments, most tips first. `name` null: no longer a member, or a member without a name. */
  people: z.array(tipFiguresSchema.extend({ userId: z.uuid(), name: z.string().nullable() })),
  /** Business days with a tip or a cancelled one, oldest first. */
  days: z.array(tipFiguresSchema.extend({ day: z.iso.date() })),
});

/** `item` a cancelled item, `bill` a cancelled bill, `unpaid` a table closed without payment (ADR 0111). */
export const CORRECTION_KINDS = ['unpaid', 'item', 'bill', 'discount', 'refund'] as const;
export type CorrectionKind = (typeof CORRECTION_KINDS)[number];

const correctionSumSchema = z.object({ count: z.int(), amount: money });
const correctionSumsSchema = z.object({
  unpaid: correctionSumSchema,
  item: correctionSumSchema,
  bill: correctionSumSchema,
  discount: correctionSumSchema,
  refund: correctionSumSchema,
});

export const correctionsReportResponseSchema = z.object({
  currency: z.string(),
  totals: correctionSumsSchema,
  /** Who did it, by name. `name` null: no longer a member, or a member without a name. */
  people: z.array(
    correctionSumsSchema.extend({ userId: z.uuid().nullable(), name: z.string().nullable() }),
  ),
  /** Every correction, newest first. */
  entries: z.array(
    z.object({
      id: z.uuid(),
      kind: z.enum(CORRECTION_KINDS),
      /** Date and time on the location's clock. */
      date: z.iso.date(),
      time: z.string(),
      locationId: z.uuid(),
      table: z.string().nullable(),
      /** The product, the check, receipt or order number; null for a discount on a whole order. */
      subject: z.string().nullable(),
      /** Portions, for cancelled items only. */
      quantity: z.int().nullable(),
      amount: money,
      reason: z.string().nullable(),
      userId: z.uuid().nullable(),
      name: z.string().nullable(),
    }),
  ),
});

/** The locations a report tab may show, each with its business day now, and how to format (docs/modules/reports.md). */
export const reportPlacesResponseSchema = z.object({
  locale: z.string(),
  currency: z.string(),
  asOf: z.iso.datetime(),
  places: z.array(z.object({ locationId: z.uuid(), name: z.string(), today: z.iso.date() })),
});

export type ReportQuery = z.infer<typeof reportQuerySchema>;
export type ReportPlacesResponse = z.infer<typeof reportPlacesResponseSchema>;
export type SalesFigures = z.infer<typeof salesFiguresSchema>;
export type SalesCard = z.infer<typeof salesCardSchema>;
export type SalesSummaryResponse = z.infer<typeof salesSummaryResponseSchema>;
export type OverviewResponse = z.infer<typeof overviewResponseSchema>;
export type SalesHoursResponse = z.infer<typeof salesHoursResponseSchema>;
export type SalesItemsResponse = z.infer<typeof salesItemsResponseSchema>;
export type SalesCategoriesResponse = z.infer<typeof salesCategoriesResponseSchema>;
export type TablesReportResponse = z.infer<typeof tablesReportResponseSchema>;
export type ReservationsReportResponse = z.infer<typeof reservationsReportResponseSchema>;
export type ProfitReportResponse = z.infer<typeof profitReportResponseSchema>;
export type CorrectionSums = z.infer<typeof correctionSumsSchema>;
export type CorrectionsReportResponse = z.infer<typeof correctionsReportResponseSchema>;
export type TipsReportResponse = z.infer<typeof tipsReportResponseSchema>;

export const REPORTS_ERROR_CODES = ['reports.location_not_found'] as const;
export type ReportsErrorCode = (typeof REPORTS_ERROR_CODES)[number];

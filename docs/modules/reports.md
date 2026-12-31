# Module: reports

Feature `reports`; sales and tables also need `pos`, reservations need `reservations`, profit needs `inventory` (and
the till's sales), tips and corrections need `pos`. Decisions: [ADR 0081](../adr/0081-reports-read-model.md), [ADR 0082](../adr/0082-owner-overview.md),
[ADR 0083](../adr/0083-daily-sales-report-push.md), [ADR 0107](../adr/0107-profit-report.md),
[ADR 0108](../adr/0108-tip-report.md), [ADR 0111](../adr/0111-corrections-report-and-unpaid-closing.md). Read only: no route writes.

## Metrics (`packages/shared/src/metrics.ts`)

| Key                        | Unit    | Definition                                                                                  |
| -------------------------- | ------- | ------------------------------------------------------------------------------------------- |
| `sales.gross`              | money   | Σ net quantity × unit price − discounts of lines sent in the period                         |
| `sales.items`              | count   | Σ net quantity (after voids)                                                                |
| `sales.orders`             | count   | Orders with at least one line left, by the time of their first such line                    |
| `sales.averageOrder`       | money   | `sales.gross` ÷ `sales.orders`; none without orders                                         |
| `sales.secondRoundRate`    | percent | Orders with two or more rounds ÷ `sales.orders`                                             |
| `sales.normalDay`          | money   | Average `sales.gross` of the 4 same weekdays before yesterday, days without orders left out |
| `sales.vsNormalDay`        | percent | Yesterday's `sales.gross` against the normal day; none without one or when it is zero       |
| `tables.averageMinutes`    | minutes | Average closed − opened, orders closed in the period, without those merged away             |
| `tables.open`              | count   | Open orders now                                                                             |
| `reservations.covers`      | count   | Σ party size of seated and finished bookings (walk-ins included)                            |
| `reservations.noShowRate`  | percent | No-shows ÷ (no-shows + seated + finished), without walk-ins; cancelled and declined out     |
| `reservations.turnMinutes` | minutes | Average finished − seated of finished bookings                                              |
| `profit.net`               | money   | Σ `sales.gross` of each line without its VAT rate                                           |
| `profit.cost`              | money   | Σ cost per portion booked when sent × net quantity, lines with a recorded cost              |
| `profit.profit`            | money   | `profit.net` of lines with a cost − `profit.cost`                                           |
| `profit.costPercent`       | percent | `profit.cost` ÷ `profit.net` of lines with a cost; none without                             |
| `tips.total`               | money   | Σ tip of payments, minus the tips of cancelled payments                                     |
| `tips.cash`                | money   | Part of `tips.total` where the cash paid covers the tip                                     |
| `tips.card`                | money   | The rest of `tips.total`                                                                    |
| `tips.count`               | count   | Payments with a tip − cancelled ones                                                        |
| `corrections.unpaid`       | money   | Σ still owed on orders closed in the period: items on no bill, checks without a payment     |
| `corrections.items`        | money   | Σ price × portions cancelled, without items moved to another table                          |
| `corrections.bills`        | money   | Σ checks of bills cancelled                                                                 |
| `corrections.discounts`    | money   | Σ discounts given, without those removed again                                              |
| `corrections.refunds`      | money   | Σ gross paid back by stornos and partial refunds, without tips and training                 |

Net quantity = sent quantity plus its void lines (negative). A round = a distinct send of the order with a line left;
transfers are not rounds. Reservation figures go by the booking's start.

Breakdowns of `sales.gross` / `sales.items`: by hour of day, by product (top and least sold), by category (share of
gross). Table times also per table.

## Periods

Business days `from`–`to`, at most 366. A day runs from `reports.dayStartsAt` to the next day's, in the location's
time zone; across locations each uses its own. On the switch days a day is 23 or 25 hours long. Hours are wall-clock
hours, so the repeated hour in autumn counts as one.

Cards: today so far against the same weekday last week up to the same wall-clock time; yesterday against the same
weekday the week before; this week (from Monday) so far against last week's same span. A difference in percent is shown
only when the comparison is not zero.

## Overview

The home page `/` for holders of `reports.sales.read` (features `reports`, `pos`); the redirects for branches, drivers
and `startPage` come first. Active locations the caller may read, without warehouse sites, by name; one without sales is
listed with zeros.

- **Today**: sales, orders, average order, open tables now; change against the same weekday last week up to the same
  wall-clock time.
- **Yesterday**: the location's last whole business day, its normal day (above), the difference in money and percent,
  and from how many days the normal day is (1–4). No such day: "No comparison yet".
- **Total**: sums. Its normal day is the sum over the locations that have one, compared with the same locations'
  yesterday; `leftOut` says how many have none.
- Amounts are rounded per location first, so the total is the sum of what is listed.
- `hasData` is false while these locations have no facts at all: the screen then says that earlier orders appear once
  the report data is built.
- Refreshed every 60 s while visible. When a refresh fails for a temporary reason, the last figures stay with their
  time and a notice.

## Daily report

Every morning the active owners of an organization with `reports` and `pos` get a `daily_sales` notification (bell, and push
on devices turned on): yesterday's sales, orders, average order, the change against a normal day (as on the Overview,
with how many locations are left out) and, with several locations, the best one. Tapping it opens the Overview.

- Day: yesterday in the organization's zone; each location's business day of that date.
- Due at `reports.dailyReportAt` (default 08:00) or when that day has ended at every active location, whichever is later;
  for 12 hours, then skipped. No orders that day: nothing is sent.
- `report_daily_messages`: one row per organization and day sent, written with the notifications.
- The worker looks every 5 minutes. `node dist/cli/reports.js daily --org <id>` sends it now, if the day has ended and it
  was not sent yet.

## Fact tables

`report_order_facts` (one per order), `report_line_facts` (one per sent line), `report_reservation_facts` (one per
booking). Derived, replaceable, tenant tables with RLS. No names, notes, guest data or user ids. Line facts carry
`gross` and `net` (without VAT, ADR 0107; null on facts projected before it until a rebuild, and left out of profit).

## Events

| Event                                                                         | Effect                |
| ----------------------------------------------------------------------------- | --------------------- |
| `pos.order.opened`, `.closed`, `.updated` (new), `pos.kitchen_ticket.created` | recompute the order   |
| `reservations.reservation.created`, `.updated`, `.status_changed`             | recompute the booking |

## Routes (`/api/v1/reports`)

| Route                                                                     | Key                         | Feature                   |
| ------------------------------------------------------------------------- | --------------------------- | ------------------------- |
| `GET /sales/summary`, `/sales/hours`, `/sales/items`, `/sales/categories` | `reports.sales.read`        | `reports`, `pos`          |
| `GET /overview` (no parameters)                                           | `reports.sales.read`        | `reports`, `pos`          |
| `GET /tables`                                                             | `reports.sales.read`        | `reports`, `pos`          |
| `GET /reservations`                                                       | `reports.reservations.read` | `reports`, `reservations` |
| `GET /sales/places` (sales and tables tabs)                               | `reports.sales.read`        | `reports`, `pos`          |
| `GET /reservations/places`                                                | `reports.reservations.read` | `reports`, `reservations` |
| `GET /profit`, `/profit/places`                                           | `reports.profit.read`       | `reports`, `inventory`    |
| `GET /tips`, `/tips/places`                                               | `reports.tips.read`         | `reports`, `pos`          |
| `GET /corrections`, `/corrections/places`                                 | `reports.corrections.read`  | `reports`, `pos`          |

`locationId` is optional; without it, all locations the caller holds the key at. A location the caller can't read
answers 404 (`reports.location_not_found`), like an unknown one.

`/…/places` lists the active locations (no warehouse sites) the caller holds that key at, each with its business day
now (`today`, by its own zone and day start), and the organization's `locale` and `currency`. The pages take their
location choice and their "today" from it, never from settings they may not read.

A product gone from the catalog keeps its sales: in items with `name` and `categoryName` null, in categories together
under `categoryId` null, so the lists add up to the period's gross. A removed table keeps its times with `name` null.

## Profit (ADR 0107)

`GET /profit` sets net sales against the ingredient cost inventory booked when each line was sent: totals, per business
day of each line's location, per dish (most profit first, dishes without a recorded cost last). A line's cost is its
sent portions' average cost × the portions still sold, so voids net out. Sales without a recorded cost (no recipe, or
sent before costs were kept) count in `net` and `uncostedNet` only. Later cost changes never change past days. Dishes
whose cost share is above `inventory.targetFoodCostPercent` (default 30, Settings → Inventory) have `aboveTarget`.

`reports.profit.read`: location scope; admin and manager granted, the other roles denied.

## Tips (ADR 0108)

`GET /tips`: totals, per person who took the payment (most first) and per business day, each with cash, card and the
number of payments with a tip. Read from fiscal's receipts through `TipReader`, so past tips show too. A storno takes
the tip back from who took the payment, on the day of the storno; `count` can then be negative. Partial refunds and
training bookings don't count. Cash or card: cash when the cash paid covers the tip. `name` is null for someone no
longer a member or without a name.

`reports.tips.read`: location scope; admin and manager granted, the other roles denied. Roles change it; days follow
`reports.dayStartsAt` and the location's time zone.

## Corrections (ADR 0111)

`GET /corrections`: what was cancelled, given away, paid back or left unpaid. `totals` and `people` (by name) have count
and amount per kind (`unpaid`, `item`, `bill`, `discount`, `refund`); `entries` lists each one, newest first, with date
and time on the location's clock, table, what (product, check, receipt or order number), amount, reason and person. Each
counts when it was made, so a refund today for yesterday's receipt is today's. Read through pos's
`PosCorrectionsReader` and fiscal's `RefundReader`, so past days show too, without a reason where none was asked.
`unpaid` is as of now: a table paid later leaves the list. A check over several tables counts once.

`reports.corrections.read`: location scope; admin and manager granted, the other roles denied.

## Web

`/reports` (sales), `/reports/tables`, `/reports/reservations`, `/reports/profit`, `/reports/tips`, `/reports/corrections`: tabs, each shown with its key and
module(s); the profit tab needs `pos` and `inventory`. It marks dishes above the target in words ("Above target food
cost", "No recorded cost") and can sort them by food cost. The period and
location are in the address. Every table exports CSV, built in the browser. `/` is the overview.
A "Refresh" button and "Updated HH:MM" reload everything, "today" too; coming back to the tab asks for the business
day again. Least sold is shown only with more products than the top list holds. A custom period says what is wrong
(first or last day missing, first after last, more than 366 days) and starts from the days shown before.

## Rebuild

`node dist/cli/reports.js rebuild --org <id> [--from YYYY-MM-DD]`: batches of 100, each in its own transaction. Safe
while the till is in use.

## Tests

Each figure against hand-computed numbers (send, void, transfer, merge, discount on and off); events redelivered, out
of order and concurrent; rebuild equals projection; day bounds over both time switches; location limits, denied roles,
features off; cross-tenant isolation on every table.

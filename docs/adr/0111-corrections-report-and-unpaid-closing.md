# ADR 0111: Corrections report, and closing an unpaid table

- Status: accepted
- Date: 2026-12-31
- Spec: [reports](../modules/reports.md), [pos](../modules/pos.md)
- Builds on: [ADR 0110](0110-waiters-correct-orders.md), [ADR 0081](0081-reports-read-model.md),
  [ADR 0108](0108-tip-report.md)

## Context

Sales count what was sent, not what was paid. An order closed without a bill or payment stayed in Sales, nothing warned
the waiter, and no report showed it: the owner saw more sales than money and couldn't tell why. Since ADR 0110 waiters
also cancel, discount and refund, which the owner has to be able to review.

## Decisions

1. **Closing an order that owes something is a decision of the restaurant**: `pos.closeUnpaid` is `allow`, `warn` or
   `block`. Owed: items on no bill, plus checks of its bills that are not cancelled and have no payment. `warn` (the
   default) shows the amount and needs a reason; `block` refuses. The api enforces both under the order's lock.
2. **The reason is stored on the order** (`pos_orders.close_reason`), only when something was owed. The till offers
   `pos.closeUnpaidReasons`, or built-in ones while it is empty; the text isn't checked against the list.
3. **One report for all corrections**: cancelled items, cancelled bills, discounts, refunds and stornos, and tables
   closed unpaid, each with time, table, amount, reason and person.
4. **Read from the till's and fiscal's own rows** through `PosCorrectionsReader` and `RefundReader` (rule 4), not from
   report facts: the rows are append-only and few, so past days show too and nothing is projected or rebuilt.
5. **"Closed without payment" is as of now**: a table whose bill is paid later leaves the list. It is listed on the day
   it was closed.
6. **New permission `reports.corrections.read`**: location scope; admin and manager granted, the other roles denied,
   since the report is about what waiters did.
7. **Sales stay as they are** (ADR 0081): the report explains the difference to the money received, it doesn't change it.

## What can the user configure?

| Setting                    | Default          | Where                                    |
| -------------------------- | ---------------- | ---------------------------------------- |
| `pos.closeUnpaid`          | `warn`           | Settings → Service, all locations or one |
| `pos.closeUnpaidReasons`   | built-in reasons | Settings → Service, all locations or one |
| `reports.corrections.read` | from the role    | Manage Staff, Roles                      |

## Consequences

- One nullable column. Tables closed unpaid before this release show without a reason.
- A restaurant that takes payments outside Durby is asked at every table; it sets `pos.closeUnpaid` to `allow`.
- A till page still open from before the release can't close an unpaid table until it is reloaded.
- A check over several tables counts once, for the table closed first.

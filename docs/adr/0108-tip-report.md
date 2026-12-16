# ADR 0108: Tip report: who took the payment

- Status: accepted
- Date: 2026-12-16
- Spec: [reports](../modules/reports.md). Builds on [ADR 0081](0081-reports-read-model.md) and
  [ADR 0093](0093-fiscal-refunds-tips-links-elster.md).

## Context

Checkout takes a tip, and receipts, the Z-Bon and DSFinV-K show it, but nobody could see who got which tips.

## Decisions

1. **A tip counts for who took the payment** (`pos_receipts.created_by_user_id`), not who opened the table. It is on
   every receipt already, so past tips show too.
2. **A storno takes the tip back from who took the payment**, not from who cancelled it, on the day it was cancelled
   (like the Z-Bon). Partial refunds never touch the tip. Training bookings are left out.
3. **Cash or card**: a receipt doesn't say which payment carried the tip. Cash when the cash paid covers it, else card:
   the rule stornos use. A storno goes by the payment it cancels.
4. **Read from the receipts** through fiscal's `TipReader` (rule 4), not from report facts: receipts are append-only
   and few have a tip, so there is nothing to project or rebuild.
5. **New permission `reports.tips.read`**: location scope; admin and manager granted, the other roles denied, since the
   report shows what each colleague got.

## Consequences

- No migration, event, setting or audit action.
- With one person taking all payments at the counter, all tips show under that person.
- After a partial refund in cash, a storno may pay the tip back by card while the report still takes it off cash.
- Sharing rules (pools), payroll and staff seeing their own tips are not part of it.

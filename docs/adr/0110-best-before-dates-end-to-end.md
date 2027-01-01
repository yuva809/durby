# ADR 0110: Best-before dates end to end: invoices, existing stock and alerts

- Status: accepted
- Date: 2027-01-01
- Spec: [inventory](../modules/inventory.md) → Best-before dates, [notifications](../platform/notifications.md). Builds on
  [ADR 0062](0062-expiry-dates-and-units.md) (dates per warehouse), [ADR 0089](0089-stock-lots.md) (lots),
  [ADR 0058](0058-more-vendor-invoice-layouts.md) (invoice reader), [ADR 0083](0083-daily-sales-report-push.md) (daily message).

## Context

Lots and dates existed, but a wholesaler with almost 500 items in stock had not one date: the invoice reader skipped the
dates its supplier prints, the item dialog had no field for them (and its receipt was refused for items with lots), stock
already there could not be dated, lots were turned on item by item, the page was missing from the operations menu, and
nobody was told about anything.

## Decisions

1. **The invoice reader takes labelled dates only** (MHD, best before, EXP, THT, L/Data …) or a column headed with such a
   label, with the batch number printed before the date. They belong to the line they are on or below, page breaks
   included. Dates are read day first; month-only dates are the month's last day. An impossible one is left empty and the
   line says so. Never a guess: an invoice prints order and delivery dates too.
2. **An invoice line can have several batches** (`lots`: number, date, quantity, adding up to the line; a nullable jsonb
   column). Approval books each as its lot, converted to the item's unit. Invoices often print two dates for a line but
   not the split: the review gives all of it the earliest and asks for the quantities. Too early is safe, too late isn't.
3. **Dates for stock already there** (`POST /inventory/stock/expiry`, `inventory.stock.adjust`): all or part of what has no
   date, or one lot corrected. A date or a split changes no quantity or value, so it books no stock document; it is
   audited as `inventory.stock_expiry.set`.
4. **Lot tracking for many items** (`POST /inventory/items/track-lots`), and the setting `inventory.trackLotsByDefault` for
   new items, however they are made (dialog, item import, invoice).
5. **The page shows items without lots too**, with the one date their warehouse keeps.
6. **Out of stock** (`out_of_stock`): a level that had stock and has none left, with or without a reorder level; one message
   per document and warehouse, naming the first item and how many more. It replaces `low_stock` for that fall.
7. **Best-before alert** (`expiring_stock`): once a day per warehouse at `inventory.expiryAlertAt`, how many items have
   expired and how many expire within `inventory.expiryAlertDays` (also per location), to those who read its stock. Sent by
   the worker like the daily report; `stock_expiry_messages` has one row per warehouse and day sent. Nothing to say, no
   message and no row. It repeats daily while expired goods are still booked in.
8. Both kinds are pushed by default and not emailed; each person can change that.
9. **Correcting an approved line** keeps its date. It used to take the goods out and then fail to book them back in for
   items with lots.

## Consequences

- Suppliers that print no dates still need them typed; a button leads from one such line to the next.
- Expired goods can still be booked out, and FEFO takes them first. Blocking them is a later decision.
- Delivery notes without prices are still not imported (ADR 0058), also those that print dates.
- The previous release can't read the new notification kinds (as with every new kind, ADR 0083).

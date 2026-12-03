# ADR 0089: Lots with best-before dates, taken earliest first

- Status: accepted
- Date: 2026-12-02
- Spec: [inventory](../modules/inventory.md) → Lots. Extends [ADR 0062](0062-expiry-dates-and-units.md) (one earliest date per
  stock level) for the items that need it.

## Context

A level's single earliest date can't say how much of what expires when, and stock didn't leave oldest-first. Dairy,
meat and drinks need it; dry goods don't, so it must stay optional.

## Decisions

1. **Per item**: `stock_items.tracks_lots`. Other items work exactly as before.
2. **`stock_lots`** (warehouse, item, optional lot number, optional best-before, quantity ≥ 0) and
   **`stock_lot_movements`** (which lot each movement used, signed like it). The existing ledger rows stay as they
   are: one movement per line, the lots beside it.
3. **One place applies lots**: `book()` (every stock document) calls `applyLots`. Going out: earliest best-before
   first, dateless lots last, then the oldest lot (FEFO); what the lots can't cover is booked without a lot, so a
   sale never fails. Coming in: the lot with the same number and date, else a new one. Transfers arrive in lots like
   the ones they left. The level's date becomes its earliest lot's.
4. **Receipts need a best-before date for lot items** (400 `inventory.expiry_required`); the lot number is optional.
   Approved vendor invoices are not refused for a missing date (the printed invoice may not have one): such goods
   become a lot without a date, which leaves last.
5. **Switching**: on, what each warehouse holds becomes one lot with the level's date; off, only once no lot holds
   anything (409 `inventory.item_has_stock`).
6. Valuation stays weighted average (ADR 0027): lots track quantity and date, not cost.

## Consequences

- `GET /inventory/lots` (earliest first, `expiringWithinDays`) and the "Expiring soon" page.
- Stock counts adjust lots like any adjustment: losses leave FEFO, gains become a dateless lot.

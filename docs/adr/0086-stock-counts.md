# ADR 0086: Stock counts with a frozen expectation and one adjustment on approval

- Status: accepted
- Date: 2026-11-30
- Spec: [inventory](../modules/inventory.md) → Stock counts. Builds on [ADR 0027](0027-inventory-stock-ledger.md)
  (stock ledger, adjustments with reason `count`).

## Context

Counting a warehouse took one manual adjustment per item, with no record of what was expected, what was counted or
who counted. Restaurants keep selling while staff count, so a count can't stop the ledger, and the difference
between "what the system said" and "what is on the shelf" is what managers want to see and sign off.

## Decisions

1. **A count belongs to one warehouse** (`stock_counts`, number series `inventory.stockCount`, `CNT-{YYYY}-{seq}`)
   and lists every active item that holds stock (parents with variants don't), or those of chosen categories and
   their sub-categories. Each line (`stock_count_lines`) freezes the level and its average cost at the start.
2. **Counting is per line and set-state** (`PUT …/lines/:itemId`), so several people count at once. An item counted
   by the piece with a pack count of 2 or more takes packs plus loose pieces; the server stores pieces. The sheet
   hides the expected quantity while counting.
3. **Open → submitted → approved, or cancelled** before approval. Submitting needs at least one counted line and
   closes counting.
4. **Approval books one adjustment (reason `count`, note = the count's number) of counted − expected per line**,
   applied to today's level. What moved during the count (sales, deliveries) therefore stays booked, and the frozen
   expectation is what the count is measured against. Uncounted lines change nothing. No difference: approved without
   a document. The count is marked approved in the adjustment's transaction.
5. **One permission for now: `inventory.stock.adjust`** at the count's warehouse, for counting as well as approving.
   A separate "count only" permission for kitchen staff can follow; it needs every role's grants changed.
6. Values (difference × frozen average cost) are hidden as `0.00` from those without `inventory.prices.read`
   ([ADR 0060](0060-see-prices-and-values.md)).

## Consequences

- If stock left the warehouse during the count beyond what was counted, approving can take the level below zero
  and is refused where negative stock isn't allowed, like any adjustment.
- Blind counting keeps counts honest; the variance report shows expected next to counted after submitting.

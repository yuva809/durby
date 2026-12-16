# ADR 0107: Profit report: cost when sold

- Status: accepted
- Date: 2026-12-15
- Spec: [reports](../modules/reports.md), [inventory](../modules/inventory.md) (Step 4). Builds on
  [ADR 0027](0027-inventory-stock-ledger.md), [ADR 0028](0028-recipes-and-sales-consumption.md) and [ADR 0081](0081-reports-read-model.md).

## Context

Owners want to see what each dish and each day earns after its ingredients. Consumption is booked per kitchen ticket
and **item**, so what one order line cost was lost. Report line facts held only `gross`, which includes VAT.

## Decisions

1. **Cost when sold.** The cost of a line is what inventory booked when its ticket was consumed (the weighted average
   then), not today's recipe cost. Past days never change when prices change later.

2. **`stock_consumption_lines`.** `inventory.consumeTicket` writes one row per order line with a recipe, in the
   consumption's own transaction: portions and cost (Σ recipe quantity × the movement's unit cost). Append-only like
   the ledger. Keyed by ticket and line, with no FK to the ticket (pos's table) or the document, which an item purge
   (ADR 0079) may delete; the cost booked then stays.

3. **Read port.** Reports read costs only through `ConsumptionCostReader` from inventory's `index.ts` (rule 4). It
   returns each line's average cost per sent portion; the report multiplies by the portions still sold, so voids net
   out without matching cancellation tickets to lines.

4. **Net revenue in the facts.** `report_line_facts.net` = gross ÷ (1 + the line's VAT rate), from `PosSalesReader`.
   Facts from before this release have null and are left out until a rebuild.

5. **Unknown cost is not zero.** Lines without a recorded cost (no recipe, or sold before this release) count in net
   sales and are reported apart (`uncostedNet`); they are left out of cost, profit and food cost.

6. **Configuration.** The "above target" mark reuses `inventory.targetFoodCostPercent` (default 30), the same target
   the suggested prices use: one number per organization. New permission `reports.profit.read` (location scope;
   admin and manager). The tab needs `pos` and `inventory`; permission `needs` may now list several features.

## Consequences

- One more append-only table; no new event and no audit action (the report is read-only; the rows belong to the audited
  consumption document).
- Organizations upgrading see profit only for sales after the release, and need `reports rebuild` for `net` on older
  facts.

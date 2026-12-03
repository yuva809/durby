# ADR 0091: Fiscal step 2: storno, cash in/out, training, outage view

- Status: accepted (step 2 of 3; no live use in Germany before a tax advisor signs off)
- Date: 2026-12-03
- Spec: [fiscal](../modules/fiscal.md). Follows [ADR 0090](0090-fiskaly-tse.md).

## Context

Step 1 signs orders and paid receipts. A German till must also sign every correction and every cash movement,
keep training bookings apart from sales, and make TSE outages visible.

## Decisions

1. **Storno of a whole receipt** (`POST /fiscal/receipts/:id/cancel`, `pos.bills.cancel`, a reason): a new receipt
   (`kind = cancellation`, `cancels_receipt_id`) with every amount, VAT rate and payment negated, signed as
   `receipt_type: CANCELLATION`, numbered in the same `pos.receipt` series. A sale is cancelled at most once (unique
   index); a storno can't be cancelled. The original stays untouched (append-only) and shows "cancelled by …". The
   guest check can then be paid again: "paid" means a sale receipt without a storno. Payments of one check and
   stornos of one receipt are serialised with a transaction advisory lock. Partial refunds come later.
2. **Cash in/out** (`POST /fiscal/cash-movements`, `pos.bills.print`): an append-only `pos_cash_movements` row and a
   transaction of kind `cash_movement`, signed as `receipt_type: TRANSFER` with VAT `NULL` and payment `CASH`
   (positive in, negative out).
3. **Training**: checkout with `training: true` signs `receipt_type: TRAINING`; the receipt is flagged and prints
   "TRAININGSBUCHUNG – kein Beleg". It pays the check like a sale (VERIFY with the tax advisor).
4. **Outage view**: `GET /fiscal/transactions` lists every pending or refused transaction with its last error;
   `POST /fiscal/transactions/:id/retry` signs one now (a refused one is set back to pending first). Both need
   `platform.settings.manage`; shown in Settings → Fiscal.
5. **Receipts list**: `GET /fiscal/receipts?locationId=` (the latest 100) for reprint and storno at the counter.

## Next steps

- Step 3 (done, [ADR 0092](0092-fiscal-closing-dsfinvk.md)): daily closing and DSFinV-K export.
- Partial refunds; aborting signed orders of a cancelled bill (`ABORT`).

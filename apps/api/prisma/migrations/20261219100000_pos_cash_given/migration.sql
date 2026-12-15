-- Cash the guest handed over (docs/modules/fiscal.md, ADR 0106): printed with the change, not booked. Expand only;
-- pos_receipts stays append-only, the value is set when the receipt is written.
ALTER TABLE "pos_receipts"
  ADD COLUMN "cash_given" DECIMAL(12,2),
  ADD CONSTRAINT "pos_receipts_cash_given_check" CHECK ("cash_given" IS NULL OR "cash_given" > 0);

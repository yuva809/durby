-- Plain bills (ADR 0096): a location whose TSE was never switched on gets receipts without a TSE transaction.
ALTER TABLE "pos_receipts" ALTER COLUMN "unit_id" DROP NOT NULL;
ALTER TABLE "pos_receipts" ALTER COLUMN "fiscal_transaction_id" DROP NOT NULL;
ALTER TABLE "pos_receipts" ADD CONSTRAINT "pos_receipts_tse_check"
  CHECK (("unit_id" IS NULL) = ("fiscal_transaction_id" IS NULL));

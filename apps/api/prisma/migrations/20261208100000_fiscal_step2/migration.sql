-- Fiscal step 2 (ADR 0091): storno receipts, cash in/out, training receipts. Expand only: new enum values, columns
-- with defaults, a new table; relaxed checks so a cancellation carries negative amounts.

-- AlterEnum
ALTER TYPE "fiscal_transaction_kind" ADD VALUE 'cash_movement';

-- CreateEnum
CREATE TYPE "pos_receipt_kind" AS ENUM ('sale', 'cancellation');

-- CreateEnum
CREATE TYPE "pos_cash_direction" AS ENUM ('in', 'out');

-- AlterTable
ALTER TABLE "pos_receipts"
  ADD COLUMN "kind" "pos_receipt_kind" NOT NULL DEFAULT 'sale',
  ADD COLUMN "cancels_receipt_id" UUID,
  ADD COLUMN "training" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "reason" TEXT;

-- A cancelled check can be paid again, so several receipts may point at one check.
DROP INDEX "pos_receipts_tenant_id_guest_check_id_key";
CREATE INDEX "pos_receipts_tenant_id_guest_check_id_idx" ON "pos_receipts"("tenant_id", "guest_check_id");

-- A receipt is cancelled at most once.
CREATE UNIQUE INDEX "pos_receipts_tenant_id_cancels_receipt_id_key" ON "pos_receipts"("tenant_id", "cancels_receipt_id");

-- AddForeignKey
ALTER TABLE "pos_receipts" ADD CONSTRAINT "pos_receipts_tenant_id_cancels_receipt_id_fkey" FOREIGN KEY ("tenant_id", "cancels_receipt_id") REFERENCES "pos_receipts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "pos_receipts" DROP CONSTRAINT "pos_receipts_gross_check";
ALTER TABLE "pos_receipts" ADD CONSTRAINT "pos_receipts_kind_check" CHECK (
  ("kind" = 'sale' AND "gross" >= 0 AND "cancels_receipt_id" IS NULL)
  OR ("kind" = 'cancellation' AND "gross" <= 0 AND "cancels_receipt_id" IS NOT NULL AND "reason" IS NOT NULL)
);
ALTER TABLE "pos_payments" DROP CONSTRAINT "pos_payments_amount_check";
ALTER TABLE "pos_payments" ADD CONSTRAINT "pos_payments_amount_check" CHECK ("amount" <> 0);

-- CreateTable
CREATE TABLE "pos_cash_movements" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "direction" "pos_cash_direction" NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "reason" TEXT NOT NULL,
    "fiscal_transaction_id" UUID NOT NULL,
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pos_cash_movements_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "pos_cash_movements_amount_check" CHECK ("amount" > 0)
);

-- CreateIndex
CREATE UNIQUE INDEX "pos_cash_movements_tenant_id_id_key" ON "pos_cash_movements"("tenant_id", "id");
CREATE UNIQUE INDEX "pos_cash_movements_tenant_id_fiscal_transaction_id_key" ON "pos_cash_movements"("tenant_id", "fiscal_transaction_id");
CREATE INDEX "pos_cash_movements_tenant_id_location_id_created_at_idx" ON "pos_cash_movements"("tenant_id", "location_id", "created_at");

-- AddForeignKey
ALTER TABLE "pos_cash_movements" ADD CONSTRAINT "pos_cash_movements_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "pos_cash_movements" ADD CONSTRAINT "pos_cash_movements_tenant_id_location_id_fkey" FOREIGN KEY ("tenant_id", "location_id") REFERENCES "locations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "pos_cash_movements" ADD CONSTRAINT "pos_cash_movements_tenant_id_unit_id_fkey" FOREIGN KEY ("tenant_id", "unit_id") REFERENCES "fiscal_units"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "pos_cash_movements" ADD CONSTRAINT "pos_cash_movements_tenant_id_fiscal_transaction_id_fkey" FOREIGN KEY ("tenant_id", "fiscal_transaction_id") REFERENCES "fiscal_transactions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Append-only (GoBD), like receipts.
REVOKE UPDATE, DELETE, TRUNCATE ON "pos_cash_movements" FROM durby_app;
CREATE TRIGGER pos_cash_movements_append_only
  BEFORE UPDATE OR DELETE OR TRUNCATE ON "pos_cash_movements"
  FOR EACH STATEMENT EXECUTE FUNCTION pos_append_only();

-- Row-level security (ADR 0005).
ALTER TABLE "pos_cash_movements" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pos_cash_movements" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "pos_cash_movements"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

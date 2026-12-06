-- Fiscal step 5 (ADR 0095): multi-purpose vouchers. Expand only.

-- AlterEnum
ALTER TYPE "pos_receipt_kind" ADD VALUE 'voucher_sale';

-- AlterTable
ALTER TABLE "pos_receipts"
  ALTER COLUMN "guest_check_id" DROP NOT NULL,
  ADD COLUMN "voucher" DECIMAL(12,2) NOT NULL DEFAULT 0;

-- A voucher sale has no guest check, no tax rates and no tip; only sales (and their stornos) are paid with vouchers.
ALTER TABLE "pos_receipts" DROP CONSTRAINT "pos_receipts_kind_check";
ALTER TABLE "pos_receipts" ADD CONSTRAINT "pos_receipts_kind_check" CHECK (
  ("kind" = 'sale' AND "gross" >= 0 AND "tip" >= 0 AND "voucher" >= 0 AND "guest_check_id" IS NOT NULL
      AND "cancels_receipt_id" IS NULL AND "refunds_receipt_id" IS NULL)
  OR ("kind" = 'cancellation' AND "gross" <= 0 AND "tip" <= 0 AND "voucher" <= 0 AND "cancels_receipt_id" IS NOT NULL
      AND "refunds_receipt_id" IS NULL AND "reason" IS NOT NULL)
  OR ("kind" = 'refund' AND "gross" < 0 AND "tip" = 0 AND "voucher" = 0 AND "guest_check_id" IS NOT NULL
      AND "cancels_receipt_id" IS NULL AND "refunds_receipt_id" IS NOT NULL AND "reason" IS NOT NULL)
  OR ("kind" = 'voucher_sale' AND "gross" > 0 AND "tip" = 0 AND "voucher" = 0 AND "guest_check_id" IS NULL
      AND "cancels_receipt_id" IS NULL AND "refunds_receipt_id" IS NULL)
);

-- CreateTable
CREATE TABLE "pos_vouchers" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "sold_receipt_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pos_vouchers_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "pos_vouchers_amount_check" CHECK ("amount" > 0)
);

CREATE TABLE "pos_voucher_entries" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "voucher_id" UUID NOT NULL,
    "receipt_id" UUID NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pos_voucher_entries_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "pos_voucher_entries_amount_check" CHECK ("amount" <> 0)
);

CREATE UNIQUE INDEX "pos_vouchers_tenant_id_id_key" ON "pos_vouchers"("tenant_id", "id");
CREATE UNIQUE INDEX "pos_vouchers_tenant_id_code_key" ON "pos_vouchers"("tenant_id", "code");
CREATE UNIQUE INDEX "pos_vouchers_tenant_id_sold_receipt_id_key" ON "pos_vouchers"("tenant_id", "sold_receipt_id");
CREATE UNIQUE INDEX "pos_voucher_entries_tenant_id_id_key" ON "pos_voucher_entries"("tenant_id", "id");
CREATE INDEX "pos_voucher_entries_tenant_id_voucher_id_idx" ON "pos_voucher_entries"("tenant_id", "voucher_id");
CREATE INDEX "pos_voucher_entries_tenant_id_receipt_id_idx" ON "pos_voucher_entries"("tenant_id", "receipt_id");

ALTER TABLE "pos_vouchers" ADD CONSTRAINT "pos_vouchers_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "pos_vouchers" ADD CONSTRAINT "pos_vouchers_tenant_id_sold_receipt_id_fkey" FOREIGN KEY ("tenant_id", "sold_receipt_id") REFERENCES "pos_receipts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "pos_voucher_entries" ADD CONSTRAINT "pos_voucher_entries_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "pos_voucher_entries" ADD CONSTRAINT "pos_voucher_entries_tenant_id_voucher_id_fkey" FOREIGN KEY ("tenant_id", "voucher_id") REFERENCES "pos_vouchers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "pos_voucher_entries" ADD CONSTRAINT "pos_voucher_entries_tenant_id_receipt_id_fkey" FOREIGN KEY ("tenant_id", "receipt_id") REFERENCES "pos_receipts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

REVOKE UPDATE, DELETE, TRUNCATE ON "pos_vouchers" FROM durby_app;
REVOKE UPDATE, DELETE, TRUNCATE ON "pos_voucher_entries" FROM durby_app;
CREATE TRIGGER pos_vouchers_append_only
  BEFORE UPDATE OR DELETE OR TRUNCATE ON "pos_vouchers"
  FOR EACH STATEMENT EXECUTE FUNCTION pos_append_only();
CREATE TRIGGER pos_voucher_entries_append_only
  BEFORE UPDATE OR DELETE OR TRUNCATE ON "pos_voucher_entries"
  FOR EACH STATEMENT EXECUTE FUNCTION pos_append_only();

ALTER TABLE "pos_vouchers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pos_vouchers" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "pos_vouchers"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
ALTER TABLE "pos_voucher_entries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pos_voucher_entries" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "pos_voucher_entries"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

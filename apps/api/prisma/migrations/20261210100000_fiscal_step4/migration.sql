-- Fiscal step 4 (ADR 0093): partial refunds, tips, digital receipt links. Expand only.

-- AlterEnum
ALTER TYPE "pos_receipt_kind" ADD VALUE 'refund';

-- AlterTable
ALTER TABLE "pos_receipts"
  ADD COLUMN "refunds_receipt_id" UUID,
  ADD COLUMN "tip" DECIMAL(12,2) NOT NULL DEFAULT 0;

CREATE INDEX "pos_receipts_tenant_id_refunds_receipt_id_idx" ON "pos_receipts"("tenant_id", "refunds_receipt_id");
ALTER TABLE "pos_receipts" ADD CONSTRAINT "pos_receipts_tenant_id_refunds_receipt_id_fkey" FOREIGN KEY ("tenant_id", "refunds_receipt_id") REFERENCES "pos_receipts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- A refund is negative, points at its sale and has a reason; a tip belongs to a sale (negated on its storno).
ALTER TABLE "pos_receipts" DROP CONSTRAINT "pos_receipts_kind_check";
ALTER TABLE "pos_receipts" ADD CONSTRAINT "pos_receipts_kind_check" CHECK (
  ("kind" = 'sale' AND "gross" >= 0 AND "tip" >= 0 AND "cancels_receipt_id" IS NULL AND "refunds_receipt_id" IS NULL)
  OR ("kind" = 'cancellation' AND "gross" <= 0 AND "tip" <= 0 AND "cancels_receipt_id" IS NOT NULL
      AND "refunds_receipt_id" IS NULL AND "reason" IS NOT NULL)
  OR ("kind" = 'refund' AND "gross" < 0 AND "tip" = 0 AND "cancels_receipt_id" IS NULL
      AND "refunds_receipt_id" IS NOT NULL AND "reason" IS NOT NULL)
);

-- CreateTable
CREATE TABLE "pos_receipt_links" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "receipt_id" UUID NOT NULL,
    -- SHA-256 of the token in the link; the token itself is never stored.
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pos_receipt_links_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "pos_receipt_links_tenant_id_id_key" ON "pos_receipt_links"("tenant_id", "id");
CREATE UNIQUE INDEX "pos_receipt_links_token_hash_key" ON "pos_receipt_links"("token_hash");
CREATE INDEX "pos_receipt_links_tenant_id_receipt_id_idx" ON "pos_receipt_links"("tenant_id", "receipt_id");

ALTER TABLE "pos_receipt_links" ADD CONSTRAINT "pos_receipt_links_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "pos_receipt_links" ADD CONSTRAINT "pos_receipt_links_tenant_id_receipt_id_fkey" FOREIGN KEY ("tenant_id", "receipt_id") REFERENCES "pos_receipts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

REVOKE UPDATE, DELETE, TRUNCATE ON "pos_receipt_links" FROM durby_app;
CREATE TRIGGER pos_receipt_links_append_only
  BEFORE UPDATE OR DELETE OR TRUNCATE ON "pos_receipt_links"
  FOR EACH STATEMENT EXECUTE FUNCTION pos_append_only();

ALTER TABLE "pos_receipt_links" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pos_receipt_links" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "pos_receipt_links"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

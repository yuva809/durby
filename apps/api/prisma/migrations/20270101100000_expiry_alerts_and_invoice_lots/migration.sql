-- Batches on vendor invoice lines and the daily best-before alert (ADR 0110). Expand only: a nullable column and a new
-- table; a rollback needs nothing.

-- AlterTable
ALTER TABLE "vendor_invoice_lines" ADD COLUMN     "lots" JSONB;

-- CreateTable
CREATE TABLE "stock_expiry_messages" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "day" DATE NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_expiry_messages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "stock_expiry_messages_tenant_id_id_key" ON "stock_expiry_messages"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_expiry_messages_tenant_id_warehouse_id_day_key" ON "stock_expiry_messages"("tenant_id", "warehouse_id", "day");

-- AddForeignKey
ALTER TABLE "stock_expiry_messages" ADD CONSTRAINT "stock_expiry_messages_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "stock_expiry_messages" ADD CONSTRAINT "stock_expiry_messages_tenant_id_warehouse_id_fkey" FOREIGN KEY ("tenant_id", "warehouse_id") REFERENCES "warehouses"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "vendor_invoice_lines" ADD CONSTRAINT "vendor_invoice_lines_lots_check"
  CHECK ("lots" IS NULL OR jsonb_typeof("lots") = 'array');

-- Row-level security (ADR 0005).
ALTER TABLE "stock_expiry_messages" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "stock_expiry_messages" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "stock_expiry_messages"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

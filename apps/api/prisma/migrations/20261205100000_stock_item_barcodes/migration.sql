-- Item barcodes (ADR 0088). Expand only: one new table; a rollback needs nothing.

-- CreateTable
CREATE TABLE "stock_item_barcodes" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "is_case" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_item_barcodes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "stock_item_barcodes_tenant_id_item_id_idx" ON "stock_item_barcodes"("tenant_id", "item_id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_item_barcodes_tenant_id_id_key" ON "stock_item_barcodes"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_item_barcodes_tenant_id_code_key" ON "stock_item_barcodes"("tenant_id", "code");

-- AddForeignKey
ALTER TABLE "stock_item_barcodes" ADD CONSTRAINT "stock_item_barcodes_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "stock_item_barcodes" ADD CONSTRAINT "stock_item_barcodes_tenant_id_item_id_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "stock_items"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;


-- Digits, letters, hyphen and dot, 4 to 64 characters (EAN, UPC, Code 128 contents).
ALTER TABLE "stock_item_barcodes" ADD CONSTRAINT "stock_item_barcodes_code_check"
  CHECK ("code" ~ '^[A-Za-z0-9.-]{4,64}$');

-- Row-level security (ADR 0005).
ALTER TABLE "stock_item_barcodes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "stock_item_barcodes" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "stock_item_barcodes"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

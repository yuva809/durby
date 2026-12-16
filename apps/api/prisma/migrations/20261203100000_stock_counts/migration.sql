-- Stock counts with variance (docs/modules/inventory.md → Stock counts). Expand only: two new tables and one enum;
-- a rollback needs nothing.

-- CreateEnum
CREATE TYPE "stock_count_status" AS ENUM ('open', 'submitted', 'approved', 'cancelled');

-- CreateTable
CREATE TABLE "stock_counts" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "status" "stock_count_status" NOT NULL DEFAULT 'open',
    "category_ids" UUID[] DEFAULT ARRAY[]::UUID[],
    "note" TEXT,
    "created_by_user_id" UUID NOT NULL,
    "submitted_by_user_id" UUID,
    "submitted_at" TIMESTAMPTZ(6),
    "decided_by_user_id" UUID,
    "decided_at" TIMESTAMPTZ(6),
    "adjustment_document_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "stock_counts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_count_lines" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "count_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "expected" DECIMAL(14,3) NOT NULL,
    "unit_cost" DECIMAL(14,4) NOT NULL,
    "counted" DECIMAL(14,3),
    "counted_by_user_id" UUID,
    "counted_at" TIMESTAMPTZ(6),

    CONSTRAINT "stock_count_lines_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "stock_counts_tenant_id_warehouse_id_created_at_idx" ON "stock_counts"("tenant_id", "warehouse_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "stock_counts_tenant_id_id_key" ON "stock_counts"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_counts_tenant_id_number_key" ON "stock_counts"("tenant_id", "number");

-- CreateIndex
CREATE UNIQUE INDEX "stock_counts_tenant_id_adjustment_document_id_key" ON "stock_counts"("tenant_id", "adjustment_document_id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_count_lines_tenant_id_id_key" ON "stock_count_lines"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_count_lines_tenant_id_count_id_item_id_key" ON "stock_count_lines"("tenant_id", "count_id", "item_id");

-- AddForeignKey
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_tenant_id_warehouse_id_fkey" FOREIGN KEY ("tenant_id", "warehouse_id") REFERENCES "warehouses"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_tenant_id_adjustment_document_id_fkey" FOREIGN KEY ("tenant_id", "adjustment_document_id") REFERENCES "stock_documents"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "stock_count_lines" ADD CONSTRAINT "stock_count_lines_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "stock_count_lines" ADD CONSTRAINT "stock_count_lines_tenant_id_count_id_fkey" FOREIGN KEY ("tenant_id", "count_id") REFERENCES "stock_counts"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "stock_count_lines" ADD CONSTRAINT "stock_count_lines_tenant_id_item_id_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "stock_items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- Decided exactly once it is approved or cancelled; submitted before an approval; counts never negative.
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_status_check"
  CHECK ((("status" IN ('approved', 'cancelled')) = ("decided_at" IS NOT NULL))
    AND (("decided_at" IS NULL) = ("decided_by_user_id" IS NULL))
    AND (("submitted_at" IS NULL) = ("submitted_by_user_id" IS NULL))
    AND ("status" <> 'approved' OR "submitted_at" IS NOT NULL)
    AND ("status" = 'approved' OR "adjustment_document_id" IS NULL)
    AND ("note" IS NULL OR char_length("note") BETWEEN 1 AND 500));
ALTER TABLE "stock_count_lines" ADD CONSTRAINT "stock_count_lines_counted_check"
  CHECK (("counted" IS NULL OR "counted" >= 0)
    AND (("counted" IS NULL) = ("counted_at" IS NULL))
    AND (("counted_at" IS NULL) = ("counted_by_user_id" IS NULL)));

-- Row-level security (ADR 0005).
ALTER TABLE "stock_counts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "stock_counts" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "stock_counts"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
ALTER TABLE "stock_count_lines" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "stock_count_lines" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "stock_count_lines"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

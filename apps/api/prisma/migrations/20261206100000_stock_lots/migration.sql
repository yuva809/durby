-- Lots and best-before dates (ADR 0089). Expand only: one column with a default and two new tables; a rollback
-- needs nothing.

-- AlterTable
ALTER TABLE "stock_items" ADD COLUMN     "tracks_lots" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "stock_lots" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "lot_number" TEXT,
    "expires_on" DATE,
    "quantity" DECIMAL(14,3) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_lots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_lot_movements" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "lot_id" UUID NOT NULL,
    "movement_id" UUID NOT NULL,
    "quantity" DECIMAL(14,3) NOT NULL,

    CONSTRAINT "stock_lot_movements_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "stock_lots_tenant_id_warehouse_id_item_id_expires_on_idx" ON "stock_lots"("tenant_id", "warehouse_id", "item_id", "expires_on");

-- CreateIndex
CREATE INDEX "stock_lots_tenant_id_expires_on_idx" ON "stock_lots"("tenant_id", "expires_on");

-- CreateIndex
CREATE UNIQUE INDEX "stock_lots_tenant_id_id_key" ON "stock_lots"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "stock_lot_movements_tenant_id_movement_id_idx" ON "stock_lot_movements"("tenant_id", "movement_id");

-- CreateIndex
CREATE INDEX "stock_lot_movements_tenant_id_lot_id_idx" ON "stock_lot_movements"("tenant_id", "lot_id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_lot_movements_tenant_id_id_key" ON "stock_lot_movements"("tenant_id", "id");

-- AddForeignKey
ALTER TABLE "stock_lots" ADD CONSTRAINT "stock_lots_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "stock_lots" ADD CONSTRAINT "stock_lots_tenant_id_warehouse_id_fkey" FOREIGN KEY ("tenant_id", "warehouse_id") REFERENCES "warehouses"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "stock_lots" ADD CONSTRAINT "stock_lots_tenant_id_item_id_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "stock_items"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "stock_lot_movements" ADD CONSTRAINT "stock_lot_movements_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "stock_lot_movements" ADD CONSTRAINT "stock_lot_movements_tenant_id_lot_id_fkey" FOREIGN KEY ("tenant_id", "lot_id") REFERENCES "stock_lots"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "stock_lot_movements" ADD CONSTRAINT "stock_lot_movements_tenant_id_movement_id_fkey" FOREIGN KEY ("tenant_id", "movement_id") REFERENCES "stock_movements"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;


ALTER TABLE "stock_lots" ADD CONSTRAINT "stock_lots_check"
  CHECK ("quantity" >= 0 AND ("lot_number" IS NULL OR char_length("lot_number") BETWEEN 1 AND 64));
ALTER TABLE "stock_lot_movements" ADD CONSTRAINT "stock_lot_movements_quantity_check" CHECK ("quantity" <> 0);

-- Row-level security (ADR 0005).
ALTER TABLE "stock_lots" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "stock_lots" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "stock_lots"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
ALTER TABLE "stock_lot_movements" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "stock_lot_movements" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "stock_lot_movements"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Sales profit report (ADR 0107): the ingredient cost each sold line used, booked when the kitchen ticket was
-- consumed, and the net revenue of each report line. Expand only: older releases ignore both.

-- One row per order line on a consumed kitchen ticket: what its recipe used, at the cost booked then.
-- No FK to the ticket (pos's table, ADR 0028) nor the document (an item purge may delete it, ADR 0079).
CREATE TABLE "stock_consumption_lines" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "ticket_id" UUID NOT NULL,
    "line_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "quantity" INTEGER NOT NULL,
    "cost" DECIMAL(14,4) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_consumption_lines_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "stock_consumption_lines_tenant_id_id_key" ON "stock_consumption_lines"("tenant_id", "id");
CREATE UNIQUE INDEX "stock_consumption_lines_tenant_id_ticket_id_line_id_key" ON "stock_consumption_lines"("tenant_id", "ticket_id", "line_id");
CREATE INDEX "stock_consumption_lines_tenant_id_line_id_idx" ON "stock_consumption_lines"("tenant_id", "line_id");

ALTER TABLE "stock_consumption_lines" ADD CONSTRAINT "stock_consumption_lines_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "stock_consumption_lines" ADD CONSTRAINT "stock_consumption_lines_quantity_check" CHECK ("quantity" <> 0);

-- Append-only like the ledger it comes from (CLAUDE.md rule 7).
CREATE TRIGGER stock_consumption_lines_append_only
  BEFORE UPDATE OR DELETE OR TRUNCATE ON "stock_consumption_lines"
  FOR EACH STATEMENT EXECUTE FUNCTION inventory_append_only();
REVOKE UPDATE, DELETE, TRUNCATE ON "stock_consumption_lines" FROM durby_app;

ALTER TABLE "stock_consumption_lines" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "stock_consumption_lines" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "stock_consumption_lines"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Revenue without VAT; null on facts projected before this release until a rebuild.
ALTER TABLE "report_line_facts" ADD COLUMN "net" DECIMAL(12,2);

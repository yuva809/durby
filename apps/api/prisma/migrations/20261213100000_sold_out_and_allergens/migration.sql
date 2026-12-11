-- Sold out per location (ADR 0049 §4) and allergens and additives per product (ADR 0097). Expand only.

ALTER TABLE "products" ADD COLUMN "additives" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN "allergens" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN "allergens_checked" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "sold_out_marks" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "cleared_at" TIMESTAMPTZ(6),
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sold_out_marks_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "sold_out_marks_tenant_id_id_key" ON "sold_out_marks"("tenant_id", "id");
CREATE INDEX "sold_out_marks_tenant_id_location_id_created_at_idx" ON "sold_out_marks"("tenant_id", "location_id", "created_at");
CREATE INDEX "sold_out_marks_tenant_id_product_id_idx" ON "sold_out_marks"("tenant_id", "product_id");

ALTER TABLE "sold_out_marks" ADD CONSTRAINT "sold_out_marks_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "sold_out_marks" ADD CONSTRAINT "sold_out_marks_tenant_id_location_id_fkey" FOREIGN KEY ("tenant_id", "location_id") REFERENCES "locations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "sold_out_marks" ADD CONSTRAINT "sold_out_marks_tenant_id_product_id_fkey" FOREIGN KEY ("tenant_id", "product_id") REFERENCES "products"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Append-only (CLAUDE.md rule 7): a restore is a new row.
REVOKE UPDATE, DELETE, TRUNCATE ON "sold_out_marks" FROM durby_app;
CREATE TRIGGER sold_out_marks_append_only
  BEFORE UPDATE OR DELETE OR TRUNCATE ON "sold_out_marks"
  FOR EACH STATEMENT EXECUTE FUNCTION pos_append_only();

-- Row-level security (ADR 0005).
ALTER TABLE "sold_out_marks" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "sold_out_marks" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "sold_out_marks"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Fiscal step 3 (ADR 0092): daily closings (Kassenabschluss) uploaded to fiskaly DSFinV-K, and DSFinV-K exports.
-- Expand only: new enums, tables and a nullable column.

-- CreateEnum
CREATE TYPE "fiscal_closing_state" AS ENUM ('pending', 'uploaded', 'failed');

-- CreateEnum
CREATE TYPE "fiscal_export_state" AS ENUM ('pending', 'ready', 'failed');

-- AlterTable
ALTER TABLE "fiscal_units" ADD COLUMN "cash_register_at" TIMESTAMPTZ(6);

-- CreateTable
CREATE TABLE "fiscal_closings" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "business_date" DATE NOT NULL,
    "last_transaction_id" UUID,
    "totals" JSONB NOT NULL,
    "payload" JSONB NOT NULL,
    "state" "fiscal_closing_state" NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,
    "uploaded_at" TIMESTAMPTZ(6),
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fiscal_closings_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "fiscal_closings_number_check" CHECK ("number" > 0),
    CONSTRAINT "fiscal_closings_uploaded_check" CHECK (("state" = 'uploaded') = ("uploaded_at" IS NOT NULL))
);

-- CreateTable
CREATE TABLE "fiscal_exports" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "date_from" DATE NOT NULL,
    "date_to" DATE NOT NULL,
    "state" "fiscal_export_state" NOT NULL DEFAULT 'pending',
    "last_error" TEXT,
    "requested_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "fiscal_exports_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "fiscal_exports_range_check" CHECK ("date_from" <= "date_to")
);

-- CreateIndex
CREATE UNIQUE INDEX "fiscal_closings_tenant_id_id_key" ON "fiscal_closings"("tenant_id", "id");
CREATE UNIQUE INDEX "fiscal_closings_tenant_id_unit_id_number_key" ON "fiscal_closings"("tenant_id", "unit_id", "number");
CREATE INDEX "fiscal_closings_tenant_id_state_idx" ON "fiscal_closings"("tenant_id", "state");
CREATE UNIQUE INDEX "fiscal_exports_tenant_id_id_key" ON "fiscal_exports"("tenant_id", "id");
CREATE INDEX "fiscal_exports_tenant_id_unit_id_created_at_idx" ON "fiscal_exports"("tenant_id", "unit_id", "created_at");

-- AddForeignKey
ALTER TABLE "fiscal_closings" ADD CONSTRAINT "fiscal_closings_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "fiscal_closings" ADD CONSTRAINT "fiscal_closings_tenant_id_unit_id_fkey" FOREIGN KEY ("tenant_id", "unit_id") REFERENCES "fiscal_units"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "fiscal_closings" ADD CONSTRAINT "fiscal_closings_tenant_id_last_transaction_id_fkey" FOREIGN KEY ("tenant_id", "last_transaction_id") REFERENCES "fiscal_transactions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "fiscal_exports" ADD CONSTRAINT "fiscal_exports_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "fiscal_exports" ADD CONSTRAINT "fiscal_exports_tenant_id_unit_id_fkey" FOREIGN KEY ("tenant_id", "unit_id") REFERENCES "fiscal_units"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- A closing is updated only while it uploads (state, attempts, error); its content never; never deleted.
REVOKE DELETE, TRUNCATE ON "fiscal_closings" FROM durby_app;
CREATE FUNCTION fiscal_closings_frozen()
  RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.state = 'uploaded'
    OR NEW.number <> OLD.number OR NEW.business_date <> OLD.business_date
    OR NEW.totals <> OLD.totals OR NEW.payload <> OLD.payload
    OR NEW.last_transaction_id IS DISTINCT FROM OLD.last_transaction_id THEN
    RAISE EXCEPTION 'fiscal_closings: a % that changes a closing is not allowed', TG_OP
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER fiscal_closings_frozen
  BEFORE UPDATE OR DELETE ON "fiscal_closings"
  FOR EACH ROW EXECUTE FUNCTION fiscal_closings_frozen();

-- Row-level security (ADR 0005).
ALTER TABLE "fiscal_closings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fiscal_closings" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "fiscal_closings"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
ALTER TABLE "fiscal_exports" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fiscal_exports" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "fiscal_exports"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

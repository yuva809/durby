-- Fiscal step 1 (ADR 0090): fiskaly TSE per location, signed transactions, receipts and payments. Expand only:
-- new tables and enums; a rollback needs nothing.

-- CreateEnum
CREATE TYPE "fiscal_unit_state" AS ENUM ('pending', 'ready', 'failed', 'retired');

-- CreateEnum
CREATE TYPE "fiscal_transaction_kind" AS ENUM ('order', 'receipt');

-- CreateEnum
CREATE TYPE "fiscal_transaction_state" AS ENUM ('pending', 'signed', 'failed');

-- CreateEnum
CREATE TYPE "pos_payment_method" AS ENUM ('cash', 'card');

-- CreateTable
CREATE TABLE "fiscal_units" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "state" "fiscal_unit_state" NOT NULL DEFAULT 'pending',
    "fiskaly_organization_id" TEXT,
    "api_key" TEXT,
    "api_secret_sealed" TEXT,
    "tss_id" UUID NOT NULL,
    "tss_serial" TEXT,
    "public_key" TEXT,
    "signature_algorithm" TEXT,
    "timestamp_format" TEXT,
    "admin_pin_sealed" TEXT,
    "client_id" UUID NOT NULL,
    "client_serial" TEXT NOT NULL,
    "last_error" TEXT,
    "ready_at" TIMESTAMPTZ(6),
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "fiscal_units_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fiscal_transactions" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "kind" "fiscal_transaction_kind" NOT NULL,
    "source_id" UUID NOT NULL,
    "tx_id" UUID NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "state" "fiscal_transaction_state" NOT NULL DEFAULT 'pending',
    "payload" JSONB NOT NULL,
    "number" INTEGER,
    "time_start" TIMESTAMPTZ(6),
    "time_end" TIMESTAMPTZ(6),
    "signature_value" TEXT,
    "signature_counter" BIGINT,
    "signature_algorithm" TEXT,
    "tss_serial" TEXT,
    "client_serial" TEXT,
    "public_key" TEXT,
    "timestamp_format" TEXT,
    "qr_code_data" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "signed_at" TIMESTAMPTZ(6),

    CONSTRAINT "fiscal_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pos_receipts" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "guest_check_id" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "gross" DECIMAL(12,2) NOT NULL,
    "gross_per_rate" JSONB NOT NULL,
    "fiscal_transaction_id" UUID NOT NULL,
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pos_receipts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pos_payments" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "receipt_id" UUID NOT NULL,
    "method" "pos_payment_method" NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pos_payments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "fiscal_units_tenant_id_id_key" ON "fiscal_units"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "fiscal_units_tenant_id_location_id_key" ON "fiscal_units"("tenant_id", "location_id");

-- CreateIndex
CREATE UNIQUE INDEX "fiscal_units_tss_id_key" ON "fiscal_units"("tss_id");

-- CreateIndex
CREATE INDEX "fiscal_transactions_tenant_id_state_created_at_idx" ON "fiscal_transactions"("tenant_id", "state", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "fiscal_transactions_tenant_id_id_key" ON "fiscal_transactions"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "fiscal_transactions_tenant_id_kind_source_id_key" ON "fiscal_transactions"("tenant_id", "kind", "source_id");

-- CreateIndex
CREATE UNIQUE INDEX "fiscal_transactions_tx_id_key" ON "fiscal_transactions"("tx_id");

-- CreateIndex
CREATE INDEX "pos_receipts_tenant_id_location_id_created_at_idx" ON "pos_receipts"("tenant_id", "location_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "pos_receipts_tenant_id_id_key" ON "pos_receipts"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "pos_receipts_tenant_id_number_key" ON "pos_receipts"("tenant_id", "number");

-- CreateIndex
CREATE UNIQUE INDEX "pos_receipts_tenant_id_guest_check_id_key" ON "pos_receipts"("tenant_id", "guest_check_id");

-- CreateIndex
CREATE UNIQUE INDEX "pos_receipts_tenant_id_fiscal_transaction_id_key" ON "pos_receipts"("tenant_id", "fiscal_transaction_id");

-- CreateIndex
CREATE INDEX "pos_payments_tenant_id_receipt_id_idx" ON "pos_payments"("tenant_id", "receipt_id");

-- CreateIndex
CREATE UNIQUE INDEX "pos_payments_tenant_id_id_key" ON "pos_payments"("tenant_id", "id");

-- AddForeignKey
ALTER TABLE "fiscal_units" ADD CONSTRAINT "fiscal_units_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "fiscal_units" ADD CONSTRAINT "fiscal_units_tenant_id_location_id_fkey" FOREIGN KEY ("tenant_id", "location_id") REFERENCES "locations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "fiscal_transactions" ADD CONSTRAINT "fiscal_transactions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "fiscal_transactions" ADD CONSTRAINT "fiscal_transactions_tenant_id_unit_id_fkey" FOREIGN KEY ("tenant_id", "unit_id") REFERENCES "fiscal_units"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "pos_receipts" ADD CONSTRAINT "pos_receipts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "pos_receipts" ADD CONSTRAINT "pos_receipts_tenant_id_unit_id_fkey" FOREIGN KEY ("tenant_id", "unit_id") REFERENCES "fiscal_units"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "pos_receipts" ADD CONSTRAINT "pos_receipts_tenant_id_guest_check_id_fkey" FOREIGN KEY ("tenant_id", "guest_check_id") REFERENCES "pos_guest_checks"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "pos_receipts" ADD CONSTRAINT "pos_receipts_tenant_id_fiscal_transaction_id_fkey" FOREIGN KEY ("tenant_id", "fiscal_transaction_id") REFERENCES "fiscal_transactions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "pos_payments" ADD CONSTRAINT "pos_payments_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "pos_payments" ADD CONSTRAINT "pos_payments_tenant_id_receipt_id_fkey" FOREIGN KEY ("tenant_id", "receipt_id") REFERENCES "pos_receipts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;


ALTER TABLE "pos_receipts" ADD CONSTRAINT "pos_receipts_gross_check" CHECK ("gross" >= 0);
ALTER TABLE "pos_payments" ADD CONSTRAINT "pos_payments_amount_check" CHECK ("amount" > 0);
ALTER TABLE "fiscal_transactions" ADD CONSTRAINT "fiscal_transactions_signed_check"
  CHECK (("state" = 'signed') = ("signed_at" IS NOT NULL)
    AND ("state" <> 'signed' OR ("signature_value" IS NOT NULL AND "signature_counter" IS NOT NULL
      AND "number" IS NOT NULL AND "time_start" IS NOT NULL AND "time_end" IS NOT NULL AND "tss_serial" IS NOT NULL)));

-- Receipts and payments are append-only (GoBD: never changed or deleted), like guest checks.
REVOKE UPDATE, DELETE, TRUNCATE ON "pos_receipts", "pos_payments" FROM durby_app;
CREATE TRIGGER pos_receipts_append_only
  BEFORE UPDATE OR DELETE OR TRUNCATE ON "pos_receipts"
  FOR EACH STATEMENT EXECUTE FUNCTION pos_append_only();
CREATE TRIGGER pos_payments_append_only
  BEFORE UPDATE OR DELETE OR TRUNCATE ON "pos_payments"
  FOR EACH STATEMENT EXECUTE FUNCTION pos_append_only();

-- A fiscal transaction is updated until it is signed (retries), then never again; never deleted.
REVOKE DELETE, TRUNCATE ON "fiscal_transactions" FROM durby_app;
CREATE FUNCTION fiscal_transactions_frozen()
  RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.state = 'signed' THEN
    RAISE EXCEPTION 'fiscal_transactions: a % of a signed or any row is not allowed', TG_OP
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER fiscal_transactions_frozen
  BEFORE UPDATE OR DELETE ON "fiscal_transactions"
  FOR EACH ROW EXECUTE FUNCTION fiscal_transactions_frozen();

-- Row-level security (ADR 0005).
ALTER TABLE "fiscal_units" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fiscal_units" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "fiscal_units"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
ALTER TABLE "fiscal_transactions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fiscal_transactions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "fiscal_transactions"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
ALTER TABLE "pos_receipts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pos_receipts" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "pos_receipts"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
ALTER TABLE "pos_payments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pos_payments" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "pos_payments"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

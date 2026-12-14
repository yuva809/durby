-- Payments on invoices (docs/modules/billing.md → Payments, ADR 0105). Expand only.

ALTER TABLE "billing_invoices"
  ADD COLUMN "paid_gross" DECIMAL(16,2) NOT NULL DEFAULT 0,
  ADD COLUMN "owed_gross" DECIMAL(16,2) NOT NULL GENERATED ALWAYS AS (GREATEST("gross" - "credited_gross" - "paid_gross", 0)) STORED,
  ADD CONSTRAINT "billing_invoices_paid_check" CHECK ("paid_gross" BETWEEN 0 AND "gross");

-- Append-only (CLAUDE.md rule 7): a payment is a row with a positive amount; undoing it is a second row with the
-- negative amount that names it in reverses_id, with the reason. Each payment is reversed at most once.
CREATE TABLE "billing_invoice_payments" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "amount" DECIMAL(16,2) NOT NULL,
    "paid_on" DATE NOT NULL,
    "note" TEXT,
    "reverses_id" UUID,
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "billing_invoice_payments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "billing_invoice_payments_amount_check" CHECK (
      ("reverses_id" IS NULL AND "amount" > 0) OR ("reverses_id" IS NOT NULL AND "amount" < 0 AND "note" IS NOT NULL)
    )
);

CREATE UNIQUE INDEX "billing_invoice_payments_tenant_id_id_key" ON "billing_invoice_payments"("tenant_id", "id");
CREATE UNIQUE INDEX "billing_invoice_payments_tenant_id_reverses_id_key" ON "billing_invoice_payments"("tenant_id", "reverses_id");
CREATE INDEX "billing_invoice_payments_tenant_id_invoice_id_idx" ON "billing_invoice_payments"("tenant_id", "invoice_id");
CREATE INDEX "billing_invoices_tenant_id_owed_gross_due_date_idx" ON "billing_invoices"("tenant_id", "owed_gross", "due_date");

ALTER TABLE "billing_invoice_payments" ADD CONSTRAINT "billing_invoice_payments_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "billing_invoice_payments" ADD CONSTRAINT "billing_invoice_payments_tenant_id_invoice_id_fkey" FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "billing_invoices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "billing_invoice_payments" ADD CONSTRAINT "billing_invoice_payments_tenant_id_reverses_id_fkey" FOREIGN KEY ("tenant_id", "reverses_id") REFERENCES "billing_invoice_payments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- An issued invoice never changes; only how much of it was credited may grow, and how much was paid change.
-- owed_gross is generated after BEFORE triggers run, so it is left out of the comparison too.
CREATE OR REPLACE FUNCTION billing_invoices_frozen()
  RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
AS $$
BEGIN
  IF OLD.status = 'issued' AND (
    TG_OP = 'DELETE'
    OR NEW.credited_gross < OLD.credited_gross
    OR to_jsonb(NEW) - 'credited_gross' - 'paid_gross' - 'owed_gross' - 'updated_at'
       <> to_jsonb(OLD) - 'credited_gross' - 'paid_gross' - 'owed_gross' - 'updated_at'
  ) THEN
    RAISE EXCEPTION 'billing_invoices: a % of an issued invoice is not allowed', TG_OP
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.status = 'draft' AND NEW.paid_gross <> 0 THEN
    RAISE EXCEPTION 'billing_invoices: a draft cannot be paid'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;

-- Payments are never changed or deleted.
CREATE TRIGGER billing_invoice_payments_append_only
  BEFORE UPDATE OR DELETE OR TRUNCATE ON "billing_invoice_payments"
  FOR EACH STATEMENT EXECUTE FUNCTION pos_append_only();
REVOKE UPDATE, DELETE, TRUNCATE ON "billing_invoice_payments" FROM durby_app;

-- Row-level security (ADR 0005).
ALTER TABLE "billing_invoice_payments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "billing_invoice_payments" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "billing_invoice_payments"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

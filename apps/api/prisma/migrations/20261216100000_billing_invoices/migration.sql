-- Invoices and credit notes (docs/modules/billing.md, ADR 0102). Expand only.

CREATE TYPE "billing_invoice_kind" AS ENUM ('invoice', 'credit_note');
CREATE TYPE "billing_invoice_status" AS ENUM ('draft', 'issued');

CREATE TABLE "billing_invoices" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "kind" "billing_invoice_kind" NOT NULL DEFAULT 'invoice',
    "status" "billing_invoice_status" NOT NULL DEFAULT 'draft',
    "number" TEXT,
    "customer_id" UUID NOT NULL,
    "corrects_id" UUID,
    "language" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "service_from" DATE,
    "service_to" DATE,
    "issue_date" DATE,
    "due_date" DATE,
    "note" TEXT,
    "small_business" BOOLEAN NOT NULL DEFAULT false,
    "net" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "vat" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "gross" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "vat_breakdown" JSONB NOT NULL DEFAULT '[]',
    "credited_gross" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "seller" JSONB,
    "buyer" JSONB,
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "billing_invoices_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "billing_invoices_issued_check" CHECK (
      "status" = 'draft' OR ("number" IS NOT NULL AND "issue_date" IS NOT NULL AND "seller" IS NOT NULL AND "buyer" IS NOT NULL)
    ),
    CONSTRAINT "billing_invoices_draft_check" CHECK ("status" = 'issued' OR "number" IS NULL),
    CONSTRAINT "billing_invoices_credit_note_check" CHECK (("kind" = 'credit_note') = ("corrects_id" IS NOT NULL)),
    CONSTRAINT "billing_invoices_credited_check" CHECK ("credited_gross" BETWEEN 0 AND "gross")
);

CREATE TABLE "billing_invoice_lines" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "corrects_line_id" UUID,
    "position" INTEGER NOT NULL,
    "description" TEXT NOT NULL,
    "quantity" DECIMAL(12,3) NOT NULL,
    "unit" TEXT NOT NULL,
    "unit_price" DECIMAL(12,2) NOT NULL,
    "tax_rate" DECIMAL(5,2) NOT NULL,
    "net" DECIMAL(16,2) NOT NULL,

    CONSTRAINT "billing_invoice_lines_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "billing_invoice_lines_amounts_check" CHECK ("quantity" > 0 AND "unit_price" >= 0 AND "net" >= 0)
);

-- The PDF, made when the invoice is issued.
CREATE TABLE "billing_invoice_files" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "data" BYTEA NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "billing_invoice_files_pkey" PRIMARY KEY ("id")
);

-- sent_at: set once the mail server took it.
CREATE TABLE "billing_invoice_sends" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "requested_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sent_at" TIMESTAMPTZ(6),

    CONSTRAINT "billing_invoice_sends_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "billing_invoices_tenant_id_id_key" ON "billing_invoices"("tenant_id", "id");
CREATE UNIQUE INDEX "billing_invoices_tenant_id_number_key" ON "billing_invoices"("tenant_id", "number");
CREATE INDEX "billing_invoices_tenant_id_customer_id_idx" ON "billing_invoices"("tenant_id", "customer_id");
CREATE INDEX "billing_invoices_tenant_id_corrects_id_idx" ON "billing_invoices"("tenant_id", "corrects_id");
CREATE UNIQUE INDEX "billing_invoice_lines_tenant_id_id_key" ON "billing_invoice_lines"("tenant_id", "id");
CREATE UNIQUE INDEX "billing_invoice_lines_tenant_id_invoice_id_position_key" ON "billing_invoice_lines"("tenant_id", "invoice_id", "position");
CREATE INDEX "billing_invoice_lines_tenant_id_corrects_line_id_idx" ON "billing_invoice_lines"("tenant_id", "corrects_line_id");
CREATE UNIQUE INDEX "billing_invoice_files_tenant_id_id_key" ON "billing_invoice_files"("tenant_id", "id");
CREATE UNIQUE INDEX "billing_invoice_files_tenant_id_invoice_id_key" ON "billing_invoice_files"("tenant_id", "invoice_id");
CREATE UNIQUE INDEX "billing_invoice_sends_tenant_id_id_key" ON "billing_invoice_sends"("tenant_id", "id");
CREATE INDEX "billing_invoice_sends_tenant_id_invoice_id_idx" ON "billing_invoice_sends"("tenant_id", "invoice_id");

ALTER TABLE "billing_invoices" ADD CONSTRAINT "billing_invoices_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "billing_invoices" ADD CONSTRAINT "billing_invoices_tenant_id_customer_id_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "billing_customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "billing_invoices" ADD CONSTRAINT "billing_invoices_tenant_id_corrects_id_fkey" FOREIGN KEY ("tenant_id", "corrects_id") REFERENCES "billing_invoices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "billing_invoice_lines" ADD CONSTRAINT "billing_invoice_lines_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "billing_invoice_lines" ADD CONSTRAINT "billing_invoice_lines_tenant_id_invoice_id_fkey" FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "billing_invoices"("tenant_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;
ALTER TABLE "billing_invoice_lines" ADD CONSTRAINT "billing_invoice_lines_tenant_id_corrects_line_id_fkey" FOREIGN KEY ("tenant_id", "corrects_line_id") REFERENCES "billing_invoice_lines"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "billing_invoice_files" ADD CONSTRAINT "billing_invoice_files_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "billing_invoice_files" ADD CONSTRAINT "billing_invoice_files_tenant_id_invoice_id_fkey" FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "billing_invoices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "billing_invoice_sends" ADD CONSTRAINT "billing_invoice_sends_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "billing_invoice_sends" ADD CONSTRAINT "billing_invoice_sends_tenant_id_invoice_id_fkey" FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "billing_invoices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- An issued invoice never changes; only how much of it was credited since may grow.
CREATE FUNCTION billing_invoices_frozen()
  RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
AS $$
BEGIN
  IF OLD.status = 'issued' AND (
    TG_OP = 'DELETE'
    OR NEW.credited_gross < OLD.credited_gross
    OR to_jsonb(NEW) - 'credited_gross' - 'updated_at' <> to_jsonb(OLD) - 'credited_gross' - 'updated_at'
  ) THEN
    RAISE EXCEPTION 'billing_invoices: a % of an issued invoice is not allowed', TG_OP
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;
CREATE TRIGGER billing_invoices_frozen
  BEFORE UPDATE OR DELETE ON "billing_invoices"
  FOR EACH ROW EXECUTE FUNCTION billing_invoices_frozen();

CREATE FUNCTION billing_invoice_lines_frozen()
  RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.billing_invoices i
    WHERE i.status = 'issued'
      AND ((TG_OP <> 'INSERT' AND i.id = OLD.invoice_id) OR (TG_OP <> 'DELETE' AND i.id = NEW.invoice_id))
  ) THEN
    RAISE EXCEPTION 'billing_invoice_lines: a % on an issued invoice is not allowed', TG_OP
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;
CREATE TRIGGER billing_invoice_lines_frozen
  BEFORE INSERT OR UPDATE OR DELETE ON "billing_invoice_lines"
  FOR EACH ROW EXECUTE FUNCTION billing_invoice_lines_frozen();

CREATE TRIGGER billing_invoice_files_append_only
  BEFORE UPDATE OR DELETE OR TRUNCATE ON "billing_invoice_files"
  FOR EACH STATEMENT EXECUTE FUNCTION pos_append_only();
REVOKE UPDATE, DELETE, TRUNCATE ON "billing_invoice_files" FROM durby_app;
REVOKE TRUNCATE ON "billing_invoices", "billing_invoice_lines" FROM durby_app;
REVOKE DELETE, TRUNCATE ON "billing_invoice_sends" FROM durby_app;

-- Row-level security (ADR 0005).
ALTER TABLE "billing_invoices" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "billing_invoices" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "billing_invoices"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
ALTER TABLE "billing_invoice_lines" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "billing_invoice_lines" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "billing_invoice_lines"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
ALTER TABLE "billing_invoice_files" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "billing_invoice_files" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "billing_invoice_files"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
ALTER TABLE "billing_invoice_sends" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "billing_invoice_sends" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "billing_invoice_sends"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

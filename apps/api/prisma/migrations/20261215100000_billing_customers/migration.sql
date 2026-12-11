-- Business details and billing customers (ADR 0101). Expand only.

CREATE TABLE "business_profiles" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "legal_name" TEXT,
    "street" TEXT,
    "postal_code" TEXT,
    "city" TEXT,
    "country" TEXT NOT NULL DEFAULT 'DE',
    "vat_id" TEXT,
    "tax_number" TEXT,
    "register" TEXT,
    "directors" TEXT,
    "email" TEXT,
    "phone" TEXT,
    "bank_holder" TEXT,
    "iban" TEXT,
    "bic" TEXT,
    "small_business" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "business_profiles_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "billing_customers" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "contact" TEXT,
    "street" TEXT NOT NULL,
    "postal_code" TEXT NOT NULL,
    "city" TEXT NOT NULL,
    "country" TEXT NOT NULL,
    "vat_id" TEXT,
    "email" TEXT,
    "phone" TEXT,
    "buyer_reference" TEXT,
    "payment_days" INTEGER NOT NULL,
    "note" TEXT,
    "archived_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "billing_customers_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "business_profiles_tenant_id_key" ON "business_profiles"("tenant_id");
CREATE UNIQUE INDEX "business_profiles_tenant_id_id_key" ON "business_profiles"("tenant_id", "id");
CREATE UNIQUE INDEX "billing_customers_tenant_id_id_key" ON "billing_customers"("tenant_id", "id");
CREATE UNIQUE INDEX "billing_customers_tenant_id_number_key" ON "billing_customers"("tenant_id", "number");

ALTER TABLE "business_profiles" ADD CONSTRAINT "business_profiles_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "billing_customers" ADD CONSTRAINT "billing_customers_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "billing_customers" ADD CONSTRAINT "billing_customers_payment_days_check"
  CHECK ("payment_days" BETWEEN 0 AND 365);

-- Row-level security (ADR 0005).
ALTER TABLE "business_profiles" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "business_profiles" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "business_profiles"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE "billing_customers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "billing_customers" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "billing_customers"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

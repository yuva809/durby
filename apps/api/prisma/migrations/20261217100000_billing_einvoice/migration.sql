-- E-invoices (docs/modules/billing.md → E-invoices, ADR 0103). Expand only.

-- What a customer's invoices are made as: ZUGFeRD for everyone, XRechnung for public bodies.
ALTER TABLE "billing_customers"
  ADD COLUMN "einvoice_format" TEXT NOT NULL DEFAULT 'zugferd',
  ADD CONSTRAINT "billing_customers_einvoice_format_check" CHECK ("einvoice_format" IN ('zugferd', 'xrechnung'));

-- The XRechnung next to the PDF; written with it and, like it, never changed (billing_invoice_files_append_only).
ALTER TABLE "billing_invoice_files" ADD COLUMN "xml" BYTEA;

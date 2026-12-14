# ADR 0105: Payments on invoices

- Status: accepted (2026-12-14)
- Builds on: [ADR 0102](0102-invoices-and-credit-notes.md)

## Context

Step 4 of [billing](../modules/billing.md). Issued invoices had no record of being paid. Reminders (step 5) need to know what is owed and since when.

## Decision

- Payments are entered by hand, one row each in `billing_invoice_payments`. Part payments are allowed; a payment may
  not exceed what is owed. No bank import.
- Payments are append-only (CLAUDE.md rule 7). A mistaken payment is reversed by a new row with the negative amount,
  the reason and `reverses_id`; a unique index allows one reversal per payment. The API shows the payment as
  reversed.
- `billing_invoices.paid_gross` is kept in step in the same transaction, with the invoice locked; the frozen-invoice
  trigger lets it change. `owed_gross` is a generated column so the list can filter on it.
- The payment state (open, partial, paid, overdue) is computed, not stored, like `cancelled`. Overdue means owed and
  the due date before today in the organization's time zone.
- Recording and reversing need `billing.invoices.edit` (owners, admins, managers).

## Consequences

- Credit notes lower what is owed. Money returned after a credit note on a paid invoice is not tracked.
- The e-invoice files are not changed by payments.

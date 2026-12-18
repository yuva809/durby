# ADR 0102: Invoices and credit notes

- Status: accepted (2026-12-11)
- Builds on: [ADR 0012](0012-numbering.md), [ADR 0013](0013-outbox.md),
  [ADR 0101](0101-business-details-and-billing-customers.md)

## Context

Step 2 of [billing](../modules/billing.md): write, number, print and send invoices. Issued invoices must be numbered
without gaps and must not change (GoBD); e-invoices (step 3) need the same data.

## Decisions

1. **Draft, then issued.** Only issuing takes a number, in the same transaction, so a failure leaves no gap. Drafts can
   be thrown away.
2. **The database locks what was issued.** Triggers refuse changes to the invoice, its lines and its PDF, also from a
   bug or by hand. The one exception is `credited_gross`, which credit notes raise.
3. **Corrections are credit notes** with their own series, up to what is left of the invoice. In German they are called
   "Rechnungskorrektur": "Gutschrift" means self-billing in §14 (2) UStG. They sit in the same tables as invoices.
   "Cancelled" is computed from `credited_gross`.
4. **Net prices, VAT per rate on the sum of the lines**, as between businesses and in EN 16931. Computed with
   `decimal.js` in `packages/shared`, so the editor shows what the api stores.
5. **Seller, buyer and PDF are copied when issued.** Nothing is looked up or drawn again later.
6. **pdfkit** draws the PDF: small, no browser needed, and it can do PDF/A-3 with an attachment, which ZUGFeRD needs.
   DejaVu Sans (open licence) is embedded; it covers Latin, Greek and Cyrillic.
7. **Emails go through the outbox**: retried, and not sent twice for one request unless the worker dies between
   sending and noting it.

## Consequences

- Nothing connects invoices to the till; people must not invoice what was rung up there.
- No partial or final invoices, discounts or reverse charge yet.
- The PDFs are in the database, about 40 KB each; with many of them they should move to file storage.

## Amendment 2026-12-17: logo and closing text

`billing.invoiceLogo` and `billing.invoiceFooter` (organization scope) add a logo and up to four lines to PDFs issued
from then on. The logo is a JPEG in the setting, as in ADR 0025. The legal details stay fixed, and a logo that can't be
drawn is left out rather than stopping the invoice.

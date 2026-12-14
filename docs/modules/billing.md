# Billing module

- Code: `apps/api/src/modules/billing/`, `apps/api/src/platform/organization/business-profile.service.ts`,
  `packages/shared/src/api/billing.ts`, `apps/web/components/billing/`
- Decisions: [ADR 0101](../adr/0101-business-details-and-billing-customers.md),
  [ADR 0102](../adr/0102-invoices-and-credit-notes.md), [ADR 0103](../adr/0103-e-invoices.md),
  [ADR 0105](../adr/0105-invoice-payments.md)
- Features: `billing`; `billing.einvoice` for e-invoices

Invoices to other businesses, for example for catering and events.

| Step | What                                                   | State |
| ---- | ------------------------------------------------------ | ----- |
| 1    | Business details and customers                         | built |
| 2    | Invoices and credit notes: numbered, VAT per rate, PDF | built |
| 3    | E-invoices: XRechnung and ZUGFeRD                      | built |
| 4    | Payments: open, partly paid, paid, overdue             | built |
| 5    | Automatic reminders                                    | later |

## Business details

One row per organization in `business_profiles` (RLS), or none yet. Not behind the feature.

| Route                                  | Key                             | Notes                                         |
| -------------------------------------- | ------------------------------- | --------------------------------------------- |
| `GET /organization/business-profile`   | `platform.businessProfile.read` | Empty details when there is no row            |
| `PATCH /organization/business-profile` | `platform.businessProfile.edit` | Only the fields given; `null` empties a field |

Owners and admins edit, managers see. Web: Settings → Business details.

## Customers

`billing_customers` (RLS): number (series `billing.customer`, `C-000001`), company name, address, and optionally
contact person, VAT ID, email, phone, buyer reference (the Leitweg-ID of a public body), note; days to pay (14);
e-invoice format, `zugferd` (default) or `xrechnung`.
Archived, never deleted.

| Route                          | Key                        | Notes                                            |
| ------------------------------ | -------------------------- | ------------------------------------------------ |
| `GET /billing/customers`       | `billing.customers.read`   | `?includeArchived=true`                          |
| `POST /billing/customers`      | `billing.customers.create` | Completes its idempotency key in the transaction |
| `PATCH /billing/customers/:id` | `billing.customers.edit`   | `archived` also needs `billing.customers.delete` |

All keys are organization-wide: somebody limited to some branches doesn't hold them. Owners and admins hold all,
managers all but delete. Error: `billing.customer_not_found`. Web: `/billing/customers`, with a search over the loaded list.

## Invoices

`billing_invoices` and `billing_invoice_lines` (RLS) hold invoices and credit notes. An invoice starts as a **draft**:
no number, can be changed (the whole draft is sent each time) and deleted. **Issuing** gives it

- the next number of `billing.invoice` (`INV-2026-000001`), taken in the same transaction, so there are no gaps,
- today's date in the organization's time zone, and the due date (plus the customer's days to pay),
- copies of the seller and the buyer, so later edits don't change it,
- its PDF, stored in `billing_invoice_files` and never made again.

From then on triggers refuse any change to the invoice, its lines and its PDF, whoever asks. Only `credited_gross` may
still grow, and `paid_gross` change (see Payments). Issuing is refused (`billing.invoice_incomplete`, `details.missing`) without complete business details, a
service date or lines.

A **credit note** (German: Rechnungskorrektur) corrects an issued invoice: everything left, or some quantities of some
lines. Issued at once, numbered from `billing.creditNote` (`CN-2026-000001`). Its amounts are stored positive and
printed negative. An invoice credited in full counts as `cancelled`; that is computed, not stored.

Invoices and the till are separate: what was rung up at the till must not be invoiced too (§14c UStG: the VAT would be
due twice). The pages say so.

| Route                                     | Key                       | Notes                                                 |
| ----------------------------------------- | ------------------------- | ----------------------------------------------------- |
| `GET /billing/invoices`                   | `billing.invoices.read`   | `?state=draft\|issued\|cancelled`, `search`, `cursor` |
| `GET /billing/invoices/:id`               | `billing.invoices.read`   |                                                       |
| `GET /billing/invoices/:id/pdf`           | `billing.invoices.read`   | Issued ones only                                      |
| `GET /billing/invoices/:id/xml`           | `billing.invoices.read`   | Only when an XRechnung was made                       |
| `POST /billing/invoices`                  | `billing.invoices.create` | A draft                                               |
| `PATCH /billing/invoices/:id`             | `billing.invoices.edit`   | Drafts only                                           |
| `DELETE /billing/invoices/:id`            | `billing.invoices.edit`   | Drafts only                                           |
| `POST /billing/invoices/:id/issue`        | `billing.invoices.edit`   |                                                       |
| `POST /billing/invoices/:id/send`         | `billing.invoices.edit`   | Queues an email                                       |
| `POST /billing/invoices/:id/credit-notes` | `billing.invoices.delete` | `lines: null`: everything left                        |

Organization-wide keys: owners and admins hold all, managers all but delete. Errors: `billing.invoice_not_found`,
`billing.invoice_not_draft`, `billing.invoice_not_issued`, `billing.invoice_incomplete`, `billing.credit_exceeds`.

### Sums

`packages/shared/src/invoice-math.ts`, used by the api and the editor. Prices are net. Each line is rounded to cents;
VAT once per rate on the sum of its lines (EN 16931). Rates: 19, 7, 0 %; a small business (§19 UStG) always 0. The last
credit of a line or rate takes exactly the rest, so credit notes add up to the invoice.

### PDF

`invoice-pdf.ts` with pdfkit and embedded DejaVu Sans, A4, German or English as chosen on the invoice (labels
`billing.pdf.*`). With everything §14 (4) UStG asks for.

### E-invoices

With the feature `billing.einvoice` (every plan with `billing` has it), issuing an invoice or credit note makes it an
e-invoice (EN 16931, §14 UStG), built by `einvoice-xml.ts` as UN/CEFACT CII from the same snapshot as the PDF:

- **ZUGFeRD**, always: the PDF is PDF/A-3b and carries `factur-x.xml` (profile EN 16931, `urn:cen.eu:en16931:2017`)
  with the Factur-X XMP metadata.
- **XRechnung 3.0**, when the customer's format is `xrechnung` (public bodies): the same data with the XRechnung
  profile, stored next to the PDF in `billing_invoice_files.xml`, sent along by email and served at `:id/xml`.

Invoices have type 380. A credit note has type 384 (corrected invoice), negative quantities and amounts, and names
the invoice it corrects (BG-3); the October 2026 BMF letter accepts any practical correction type for now. VAT
category S for 19 and 7 %; E (exempt) for 0 % and for §19 UStG, with the exemption reason. Units: H87, IE, HUR, DAY,
KGM, LTR, LS. Bank transfer (58) with the IBAN when there is one. The format travels in the buyer snapshot, so a
credit note has the format of its invoice.

Issuing is refused (`billing.invoice_incomplete`) also when an e-invoice lacks something: for every e-invoice a
0 % line needs the reason in the note (`zeroRateReason`); XRechnung needs the seller's `sellerEmail`, `sellerPhone`
and `sellerIban` and the customer's `customerEmail` and `buyerReference`. Without the feature, plain PDFs as before.
Invoices issued before stay as they were. Checked against the KoSIT validator (XRechnung configuration 2026-08-31),
Mustang and veraPDF; see ADR 0103.

### Payments

Payments are entered by hand on an issued invoice (not on credit notes or drafts): amount, day paid, an optional note.
`billing_invoice_payments` (RLS) is append-only: no change, no delete. A payment entered by mistake is reversed by a
second row with the negative amount, the reason and `reverses_id` naming it; a unique index allows one reversal each.
`billing_invoices.paid_gross` is the sum of the payments not
reversed, kept in the same transaction with the invoice row locked; `owed_gross` is a generated column,
`max(gross − credited − paid, 0)`.

A payment may not be more than is owed (`billing.payment_too_large`). The payment state of an issued invoice that is
not cancelled, computed by `paymentState()` in `packages/shared/src/invoice-payments.ts`:

| State     | When                                                         |
| --------- | ------------------------------------------------------------ |
| `paid`    | nothing owed                                                 |
| `overdue` | something owed and the due date is before today (local time) |
| `partial` | something paid, something owed, not overdue                  |
| `open`    | nothing paid, not overdue                                    |

| Route                                                    | Key                     | Notes                      |
| -------------------------------------------------------- | ----------------------- | -------------------------- |
| `POST /billing/invoices/:id/payments`                    | `billing.invoices.edit` | `amount`, `paidOn`, `note` |
| `POST /billing/invoices/:id/payments/:paymentId/reverse` | `billing.invoices.edit` | `reason`                   |

The list takes `?payment=open|partial|paid|overdue` and shows `owed`; the detail also the payments. Errors:
`billing.invoice_not_payable`, `billing.payment_too_large`, `billing.payment_not_found`, `billing.payment_reversed`.
The amount is not written into the e-invoice: issued files never change.

### Email

`billing.invoice.send_requested` (the id of a `billing_invoice_sends` row) is written with the request; the worker
sends the stored PDF, and the XRechnung when there is one, and sets `sent_at`. A failure is retried; a redelivery after it was sent does nothing.

### Web

`/billing` lists them, `/billing/invoices/new` and `/billing/invoices/:id` write a draft with totals while typing, or
show what was issued.

## Audit

`platform.business_profile.updated`, `billing.customer.created|updated|archived|restored`: ids, the customer number
and the names of the changed fields, never the values.

`billing.invoice.created|updated|deleted|issued|sent`, `billing.credit_note.issued`: number, kind, status, customer id,
number of lines and gross.
`billing.invoice.payment_recorded|payment_reversed`: the same, and the paid sum.

## Tests

`apps/api/test/billing-customers.e2e.spec.ts`, `apps/api/test/billing-invoices.e2e.spec.ts`,
`packages/shared/src/invoice-math.test.ts`, `packages/shared/src/business-ids.test.ts`,
`packages/shared/src/einvoice.test.ts`, `packages/shared/src/invoice-payments.test.ts`, `apps/api/src/modules/billing/einvoice-xml.spec.ts`,
`apps/web/components/billing/billing.test.tsx`.

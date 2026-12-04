# ADR 0093: Fiscal step 4: partial refunds, tips, signed voids, digital receipts, ELSTER data

- Status: accepted (no live use in Germany before a tax advisor signs off)
- Date: 2026-12-03
- Spec: [fiscal](../modules/fiscal.md). Follows [ADR 0090](0090-fiskaly-tse.md), [ADR 0091](0091-fiscal-storno-cash-training.md),
  [ADR 0092](0092-fiscal-closing-dsfinvk.md).

## Context

After steps 1–3 a German till still lacked partial refunds, tips, a correct signature for voided kitchen orders, a
digital receipt and the data for the ELSTER registration of each till (§146a (4) AO). Split bills already exist
(guest check shares, each signed as its own receipt). Cancelling a bill does not void its orders (the items can be
billed again), so it needs no TSE step.

## Decisions

1. **Partial refund** (`POST /fiscal/receipts/:id/refund {amounts: [{taxRate, gross}], method, reason}`,
   `pos.bills.cancel`): a receipt `kind = refund` with `refunds_receipt_id`, negative gross per rate and one negative
   payment, signed as `receipt_type: CANCELLATION`. Never more per rate than the sale has left
   (`fiscal.refund_too_large`); not for a storno, refund, training booking or cancelled sale (`fiscal.cannot_refund`,
   `fiscal.receipt_cancelled`). Refunds and the storno of one sale share the advisory lock; a storno after refunds takes
   back only the rest. DSFinV-K: a `Beleg` with negative `Umsatz` lines (VERIFY).
2. **Tips**: checkout takes an optional `tip`; the payments then add up to total plus tip. Stored as
   `pos_receipts.tip` (not in `gross`), signed as a `NULL` VAT line, printed "Trinkgeld", taken back whole by a storno,
   never by a refund. DSFinV-K business case `TrinkgeldAN` (employee tip, not taxable; VERIFY); the Z-Bon shows tips
   apart from revenue; cash and card totals include them.
3. **Voids**: a kitchen void ticket is now signed with negative quantities (it was signed positive before).
4. **Digital receipt**: `POST /fiscal/receipts/:id/link` (`pos.bills.print`, a new link each call) answers
   `<organizationId>.<secret>`; only the secret's SHA-256 is stored (`pos_receipt_links`, append-only, RLS), valid
   90 days. The counter shows it as a QR code to `/r#<token>`; the page sends it as a bearer token to
   `GET /public/receipt` (public, rate-limited per address) and shows the receipt. No email in this step.
5. **ELSTER data**: `GET /fiscal/units` also answers the location's name and address; Settings → Fiscal lists every
   ready till with TSE serial, till serial, date in use, TSE type and software, downloadable as CSV for "Mein ELSTER".
   The tax number is entered there by the owner.
6. **Verfahrensdokumentation**: a template in [docs/compliance](../compliance/verfahrensdokumentation.md) that each
   restaurant completes.

## Not in this step

- **Vouchers** (Einzweck/Mehrzweck: VAT at sale or at redemption): needs the tax advisor first.
- Item-level refunds.

## Addendum 2026-12-04: receipts by email

`POST /fiscal/receipts/:id/email` makes a new link (as above) and mails it in the guest's language, sent before the
answer with a short wait (`MailDispatcher`, like invitations). The address is used for that mail only: not stored,
not in the audit entry (`pos.receipt.emailed`), not logged. A per-user rate limit keeps the till from being a spam
relay. Link base: the organization's partner domain, else `WEB_BASE_URL`.

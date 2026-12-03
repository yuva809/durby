# ADR 0092: Fiscal step 3: daily closing (Kassenabschluss) and DSFinV-K export

- Status: accepted (step 3 of 3; no live use in Germany before a tax advisor signs off)
- Date: 2026-12-03
- Spec: [fiscal](../modules/fiscal.md). Follows [ADR 0090](0090-fiskaly-tse.md), [ADR 0091](0091-fiscal-storno-cash-training.md).

## Context

A German till closes each business day (Kassenabschluss, Z-Bon) and must hand the tax office a DSFinV-K export on
request. fiskaly offers this as its DSFinV-K API v1 (`https://dsfinvk.fiskaly.com/api/v1`, OpenAPI at
`/_spec.json`, same `/auth` as SIGN DE): cash registers, cash point closings with every transaction, and exports.

## Decisions

1. **One closing per "Close day"** (`POST /fiscal/closings {locationId}`, `pos.bills.print`): it covers every TSE
   transaction of the location's till after the previous closing (`last_transaction_id`, uuidv7 order). Refused
   while a transaction is still pending (`fiscal.closing_unsigned`) or nothing was booked (`fiscal.closing_empty`);
   refused transactions are included with their error message, as DSFinV-K allows. Closings are numbered per till
   (1, 2, …; DSFinV-K `cash_point_closing_export_id`, printed Z-Bon 1, 2 …); the business date is today in the
   location's time zone.
2. **Saved first, uploaded after**: the Z-Bon totals and the exact DSFinV-K payload are stored (frozen by trigger;
   only the upload state changes), then uploaded at once and by the outbox (`fiscal.closing.upload`, retried with
   the step-1 backoff). Before the first upload the till is registered as a `MASTER` cash register linked to its TSS.
3. **Mapping** (VERIFY with the tax advisor): receipts → `Beleg`, training → `AVTraining`, storno →
   `AVBelegstorno` (storno true), cash in/out → `AVTransfer` with business case `Einzahlung`/`Auszahlung`, orders →
   `AVBestellung` without amounts. One line per VAT rate (business case `Umsatz`); payments `Bar`/`Unbar`; VAT ids
   19 % → 1, 7 % → 2, 0 % → 5. Training bookings are listed but not summed.
4. **Exports** (`platform.settings.manage`): `POST /fiscal/exports {locationId, from, to}` asks fiskaly for business
   dates `from`–`to`; `GET /fiscal/exports?locationId=` refreshes pending ones; `GET /fiscal/exports/:id/file`
   streams the tar from fiskaly.

## Next steps

- Item-level lines (article, quantity, price) and storno references to the original transaction.
- Partial refunds and tips: done in [ADR 0093](0093-fiscal-refunds-tips-links-elster.md); vouchers still open.

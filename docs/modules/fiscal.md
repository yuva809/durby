# Fiscal module (TSE, payments, receipts)

German fiscal signing with the fiskaly SIGN DE cloud TSE ([ADR 0090](../adr/0090-fiskaly-tse.md),
[ADR 0091](../adr/0091-fiscal-storno-cash-training.md), [ADR 0092](../adr/0092-fiscal-closing-dsfinvk.md),
[ADR 0093](../adr/0093-fiscal-refunds-tips-links-elster.md)).

## Setup (Settings → Fiscal (TSE))

- One **fiscal unit** per location: a managed fiskaly organization and API key, a TSS and one client (the till).
  `POST /api/v1/fiscal/units { locationId }` (`platform.settings.manage`) starts or continues the setup;
  `GET /api/v1/fiscal/units` lists the states (`pending`, `ready`, `failed`, `retired`) with the TSS and till serials
  needed for the ELSTER registration.
- The location needs an address in the form "Street 1, 12345 Town" (`fiscal.address_missing`).
- Server settings: `FISKALY_API_KEY`, `FISKALY_API_SECRET` (Durby's fiskaly account) and `FISCAL_ENCRYPTION_KEY`
  (`openssl rand -hex 32`); optional `FISKALY_SIGN_URL`, `FISKALY_MANAGEMENT_URL`. All three or none.

## Signing

- **Orders**: every kitchen/bar ticket (`pos.kitchen_ticket.created`, handler `fiscal.signOrder`) becomes a signed
  order transaction with its lines (quantity, name, unit price).
- **Receipts**: `POST /api/v1/fiscal/checkout { guestCheckId, payments: [{ method: cash|card, amount }] }`
  (`pos.bills.print`): the payments must equal the check total. Creates the receipt (series `pos.receipt`,
  `RE-{YYYY}-{seq}`), its payments and a receipt transaction (gross per VAT rate, amounts per payment type), signs it
  at once and answers the receipt with its TSE fields. `GET /api/v1/fiscal/receipts/:id` reads it again.
- Where: at the billing counter (Checkout → View) and **at the table** (the order screen's Bills list → Pay), so a
  waiter can take payment and print the signed receipt without leaving service. Same endpoint, same permission.
- Setting `pos.payAtTable` (default on; all locations or per location, Settings → Kitchen & bar): on, the order
  screen has **Pay**, which bills what is unbilled and opens the pay form at once (or the newest unpaid check),
  plus Pay per check in Bills. Off: payment only at Checkout. The table order response carries `payAtTable`.
- A paid check carries `receiptId` (its sale receipt without a storno; null again after a storno) in the order's
  bills, `GET /pos/checks` and `GET /pos/checks/:id`. Service and Checkout then show it as **Paid**, open the TSE
  receipt instead of the pay form, and a reprint prints the TSE receipt, not the interim bill.
- Not signed yet (fiskaly unreachable or too slow): `tseFailed: true`, printed as "TSE ausgefallen";
  `fiscal.transaction.retry` signs it later. A final refusal marks the transaction failed for a person to look at.

## Slow TSE ([ADR 0114](../adr/0114-slow-tse.md))

Checkout, storno, partial refund, voucher sale and its storno, and cash in/out all work the same way:

1. The booking commits with its pending TSE transaction, a safety retry, and its (unsigned) answer under the
   request's Idempotency-Key. Repeating the request replays that answer and never books again.
2. The till then asks fiskaly, with no database transaction open, for at most `pos.tseWaitSeconds` in all.
3. Signed in time: the answer carries the TSE fields. Otherwise it is a normal 201 with `tseFailed: true`, and the
   background signs it. Nothing after step 1 can turn the answer into an error.

- Setting `pos.tseWaitSeconds` (default 5, 2 to 15; all locations or per location): Settings → Fiscal → When the TSE is
  slow. fiskaly advises 3 to 5 seconds.
- A background try waits up to 30 s, "Retry now" up to 20 s.
- fiskaly refuses a transaction it knows already (an earlier answer was lost): Durby reads it back and stores that
  signature. This also repairs, with "Retry now", receipts an earlier release marked as refused for that reason.
- Code: `till-signer.ts` (the till), `fiscal.handlers.ts` (the background), `fiscal-signer.ts` (both).
- VERIFY against the fiskaly test environment: what a repeated start (revision 1) of a finished transaction answers, and
  reading a transaction back (`GET /tss/:id/tx/:id`). So far only the fake was used.

## Storno, cash in/out, training, outages (step 2)

- **Storno**: `POST /api/v1/fiscal/receipts/:id/cancel { reason }` (`pos.bills.cancel`): a new receipt with every
  amount negated, signed as `CANCELLATION`; once per sale; the check can be paid again. Printed "STORNO zu Beleg …".
- **Receipts list**: `GET /api/v1/fiscal/receipts?locationId=` (latest 100), the counter's Receipts tab.
- **Cash in/out**: `POST /api/v1/fiscal/cash-movements { locationId, direction: in|out, amount, reason }`
  (`pos.bills.print`), signed as `TRANSFER` (VAT `NULL`, `CASH`, negative out).
- **Training**: checkout with `training: true` signs `TRAINING`; printed "TRAININGSBUCHUNG – kein Beleg".
- **Outages**: `GET /api/v1/fiscal/transactions` (pending or refused) and `POST /api/v1/fiscal/transactions/:id/retry`
  (`platform.settings.manage`), in Settings → Fiscal.

## Daily closing and DSFinV-K (step 3)

- **Close day**: `POST /api/v1/fiscal/closings { locationId }` (`pos.bills.print`): everything since the last closing
  of the till; answers the Z-Bon (totals per VAT rate and payment type, cash in/out, stornos, receipt range) and
  uploads the DSFinV-K cash point closing to fiskaly (retried). `GET /api/v1/fiscal/closings?locationId=`,
  `GET /api/v1/fiscal/closings/:id`. Counter: "Close day" and the Closings tab.
- **Export**: `POST /api/v1/fiscal/exports { locationId, from, to }`, `GET /api/v1/fiscal/exports?locationId=`,
  `GET /api/v1/fiscal/exports/:id/file` (tar), `platform.settings.manage`, in Settings → Fiscal.
- Optional server setting `FISKALY_DSFINVK_URL` (default `https://dsfinvk.fiskaly.com/api/v1`).

## Refunds, tips, voids, digital receipts, ELSTER (step 4)

- **Partial refund**: `POST /api/v1/fiscal/receipts/:id/refund { amounts: [{ taxRate, gross }], method, reason }`
  (`pos.bills.cancel`): a `refund` receipt, signed as `CANCELLATION`, never more per rate than is left; a later storno
  takes back only the rest. Printed "ERSTATTUNG zu Beleg …".
- **Tips**: checkout `tip`; payments = total + tip; signed as a `NULL` VAT line; DSFinV-K `TrinkgeldAN`; Z-Bon "Tips".
  Who got which tips: [reports → Tips](reports.md) (ADR 0108), through `TipReader`.
- **Paying, in the web**: tap Cash or Card (nothing is chosen at first), then enter the amount; it starts as the whole
  amount due, after tip and voucher. Cash given above it is change. Less leaves a rest, which one tap puts on the other
  method. A card takes at most what is due; more is a tip. `cashGiven` is sent only when there is change.
- **Change** (ADR 0106): checkout `cashGiven`, at least the cash payment (`fiscal.cash_given_too_low`), stored as
  `pos_receipts.cash_given`. The receipt shows "Given" and "Change" (given minus cash); only the cash due is booked,
  signed and exported. Stornos and refunds have none.
- **Voids**: kitchen void tickets are signed with negative quantities.
- **Digital receipt**: `POST /api/v1/fiscal/receipts/:id/link` (`pos.bills.print`) → `{ token, expiresAt }` (90 days);
  QR code to `/r#<token>`; the page reads `GET /api/v1/public/receipt` with the token as bearer.
- **ELSTER**: `GET /api/v1/fiscal/units` includes location name and address; Settings → Fiscal shows the ELSTER data
  of every ready till with a CSV download. Template: [Verfahrensdokumentation](../compliance/verfahrensdokumentation.md).
- **By email**: `POST /api/v1/fiscal/receipts/:id/email { email, locale? }` (`pos.bills.print`) makes a new link and
  mails it (`{ outcome: sent | failed | pending, expiresAt }`). The address is not stored, audited or logged; audit
  `pos.receipt.emailed`; rate limit per staff user (`fiscal.receipt_mail.user`). The counter offers it under the QR code.

## Multi-purpose vouchers (step 5, ADR 0095)

- `POST /api/v1/fiscal/vouchers` sells one (receipt `voucher_sale`, signed `NULL`, code `GS-XXXX-XXXX`, valid to the
  end of the 3rd year after the sale year); `GET /api/v1/fiscal/vouchers/:code` shows balance and expiry.
- Checkout `vouchers: [{ code, amount }]`: a negative `NULL` line; cash/card pay the rest and the tip.
- Storno gives vouchers back; a voucher sale is cancellable only while unspent. Refunds are money only.
- Z-Bon: vouchers sold/redeemed; DSFinV-K `MehrzweckgutscheinKauf` / `MehrzweckgutscheinEinloesung`.
- Not supported: single-purpose vouchers.

## Receipt (80 mm)

Operator name, location and address; receipt and guest check numbers; items at their full
price, each discounted one with a "Discount" line under it
([ADR 0036](../adr/0036-guest-checks-splits-merges-discounts.md) §5; a storno shows both with the sign turned); total and
VAT per rate (net, tax, gross); payments; TSE start and end time, transaction number, signature counter, TSE serial, till serial, signature
algorithm, signature value; QR code from fiskaly's `qr_code_data`.

## Data

`fiscal_units`, `fiscal_transactions` (frozen once signed), `pos_receipts`, `pos_payments`, `pos_cash_movements` and `pos_receipt_links`
(append-only), `fiscal_closings` (frozen except the upload state), `fiscal_exports`; RLS on all. Errors: `fiscal.not_configured`, `fiscal.location_not_found`, `fiscal.address_missing`, `fiscal.not_ready` (TSE needed but not ready; a location that never had one gets a plain bill, ADR 0096),
`fiscal.check_not_found`, `fiscal.check_paid`, `fiscal.check_cancelled`, `fiscal.payment_mismatch`,
`fiscal.receipt_not_found`, `fiscal.receipt_cancelled`, `fiscal.cannot_cancel`, `fiscal.transaction_not_found`, `fiscal.closing_unsigned`, `fiscal.closing_empty`,
`fiscal.closing_not_found`, `fiscal.export_not_found`, `fiscal.export_not_ready`, `fiscal.cannot_refund`,
`fiscal.refund_too_large`, `fiscal.receipt_link_not_found`.
Audit: `fiscal.unit.enabled`, `pos.receipt.created`, `pos.receipt.cancelled`, `pos.cash_movement.created`, `fiscal.closing.created`,
`fiscal.export.requested`, `pos.receipt.refunded`, `pos.receipt.link_created`.

# Fiscal module (TSE, payments, receipts)

German fiscal signing with the fiskaly SIGN DE cloud TSE ([ADR 0090](../adr/0090-fiskaly-tse.md)). Step 1 of 3.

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
- Not signed yet (fiskaly unreachable): `tseFailed: true`, printed as "TSE ausgefallen"; `fiscal.transaction.retry`
  signs it later. A final refusal marks the transaction failed for a person to look at.

## Receipt (80 mm)

Operator name, location and address; receipt and guest check numbers; items; total and VAT per rate (net, tax,
gross); payments; TSE start and end time, transaction number, signature counter, TSE serial, till serial, signature
algorithm, signature value; QR code from fiskaly's `qr_code_data`.

## Data

`fiscal_units`, `fiscal_transactions` (frozen once signed), `pos_receipts` and `pos_payments` (append-only); RLS on
all. Errors: `fiscal.not_configured`, `fiscal.location_not_found`, `fiscal.address_missing`, `fiscal.not_ready`,
`fiscal.check_not_found`, `fiscal.check_paid`, `fiscal.check_cancelled`, `fiscal.payment_mismatch`,
`fiscal.receipt_not_found`. Audit: `fiscal.unit.enabled`, `pos.receipt.created`.

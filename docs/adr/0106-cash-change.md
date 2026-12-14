# ADR 0106: Change on cash payments

Date: 2026-12-14. Status: accepted.

## Context

Guests often hand over more cash than the bill. The cashier needs the change shown, and guests expect it on the
receipt ("Gegeben / Rückgeld").

## Decision

- Checkout takes an optional `cashGiven`: at least the cash payment, and only when there is one.
- Only the cash due is booked: payments, the TSE transaction and DSFinV-K stay as before. The change is never a
  payment and never revenue.
- `pos_receipts.cash_given` keeps the amount given, written with the receipt (the table stays append-only), so a
  reprint shows the same lines. The change is computed: given minus the cash payments.
- Stornos and refunds have no amount given.

## Consequences

- One nullable column; receipts from before have none and print as before.

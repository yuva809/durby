# ADR 0096: Bills without a TSE

Date: 2026-12-10. Status: accepted.

## Context

Pay at the table reached production before any location there had a TSE. Every payment was refused
(`fiscal.not_ready`), so no check could be paid.

## Decision

- A location whose TSE was never switched on gets a **plain bill**: the same receipt, number, payments and audit, with no
  TSE transaction and no TSE block. `pos_receipts.unit_id` and `fiscal_transaction_id` are NULL, always together.
- Once a location's TSE was ready (`fiscal_units.ready_at`), every sale, storno and refund is signed. A missing key or a
  retired TSE refuses the sale (`fiscal.not_ready`) instead of skipping the signature.
- Vouchers, cash in/out and the daily closing still need the TSE.
- A storno or refund follows the location's state at that moment, not the original receipt's.
- An item's VAT rate the TSE can't take (not 19, 7 or 0 %) answers `fiscal.vat_rate_unsupported`; it was a 500.

## Consequences

- Plain bills are in no Z-Bon and no DSFinV-K export.
- VERIFY with the tax advisor: in Germany an electronic till must be protected by a TSE (§146a AO). Plain bills are a
  stopgap until each location's TSE is on.

# ADR 0095: Fiscal step 5: multi-purpose vouchers (Mehrzweckgutscheine)

- Status: accepted (tax treatment to be confirmed by the tax advisor; see VERIFY)
- Date: 2026-12-04

## Context

Restaurants sell gift vouchers that can be spent on food (7 %) and drinks (19 %). Such a voucher is a
multi-purpose voucher (§3 (14), (15) UStG): selling it is not a taxable sale; VAT arises when it is spent. ADR 0093
left vouchers out until this was decided; the owner chose to build multi-purpose vouchers only.

## Decision

1. **Sale**: `POST /fiscal/vouchers { locationId, amount, payments, training? }` (`pos.bills.print`). A receipt of
   kind `voucher_sale` (no guest check, no tax rates) signed as `RECEIPT` with one not-taxable (`NULL`) amount. The
   voucher (`pos_vouchers`) gets a random code `GS-XXXX-XXXX` (no 0/O/1/I/L), spendable at every location of the
   organization until the end of the third year after the sale year (§§195, 199 BGB). Training vouchers have no
   balance.
2. **Balance** = sum of `pos_voucher_entries` (+ sold, − spent, + given back by a storno, − its sale's storno). Both
   tables are append-only with RLS. Every write holds the voucher's advisory lock, so two checkouts can't overspend.
3. **Spending**: checkout takes `vouchers: [{ code, amount }]` (max 3). Payments + vouchers = total + tip; vouchers
   don't pay the tip. TSE: the voucher amount is a negative `NULL` line (merged with the tip's line); payment types
   only cash/card. `pos_receipts.voucher` keeps the amount.
4. **Storno** of a sale gives the voucher amounts back. A voucher sale can be cancelled only while unspent
   (`fiscal.voucher_used`). Partial refunds pay back money only, never more than was paid in money.
5. **DSFinV-K / Z-Bon**: lines `MehrzweckgutscheinKauf` and `MehrzweckgutscheinEinloesung` (VAT id 5), outside
   revenue; Z-Bon shows vouchers sold (count) and redeemed.
6. Look-up `GET /fiscal/vouchers/:code` (rate-limited per user); codes may be typed in any case, without dashes.

## VERIFY (tax advisor, fiskaly test)

- Voucher sale signed as `RECEIPT` with a `NULL` amount; redemption as a negative `NULL` line on the sale.
- The DSFinV-K business case names and VAT id 5 for both.
- Expiry rule and whether unspent balances after expiry need booking.
- Single-purpose vouchers (one VAT rate, VAT at sale) are not supported.

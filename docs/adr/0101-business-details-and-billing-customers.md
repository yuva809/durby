# ADR 0101: Business details and billing customers

- Status: accepted (2026-12-11)
- Builds on: [ADR 0008](0008-audit-log.md), [ADR 0012](0012-number-series.md), ADR 0050 (staff matrix)

## Context

Invoices to other businesses (steps 2 to 5 of [billing](../modules/billing.md)) need complete details of seller and
buyer. Durby knew only the organization's name.

## Decisions

1. **One set of business details per organization**, `business_profiles`, with RLS: address, tax and bank details may
   not be in `organizations`. Part of the platform, not of billing: later receipts and contracts need them too, and
   every organization can fill them in.
2. **May be incomplete.** The page says what invoices still need: legal name, address, and a VAT ID or tax number
   (§14 (4) UStG). Writing an invoice will check it.
3. **Billing has customers of its own**, `billing_customers`. Those of `orders` need inventory, and their address is
   one free text; e-invoices need its parts.
4. **Checks find typing mistakes** (IBAN checksum, VAT ID format, the German check digit). No register is asked.
5. **The audit log names the changed fields, never their values**: bank details and people can't be erased there.
   So it shows that the IBAN changed, when, and by whom.
6. **Archived, never deleted**: invoices will point at them.

## Consequences

- Branches owned by different companies can't have details of their own yet.
- A wholesale customer who also gets invoices is entered twice until orders lead to invoices.
- An invoice must copy both sides' details when it is issued: later edits must not change it.

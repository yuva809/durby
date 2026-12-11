# ADR 0097: Sold out, allergens and additives

- Status: accepted (2026-12-11)
- Builds on: [ADR 0049](0049-variants-modifiers-sold-out-pictures.md) §4 (sold out), ADR 0026 (QR menu), ADR 0050
  (staff matrix), ADR 0081 (business day)

## Context

Guests order dishes that ran out. And German restaurants must be able to tell guests the 14 EU allergens (LMIV) and
the additives (LMZDV) of each dish; the menu had no place for either.

## Decisions

1. **Sold out as in ADR 0049 §4**, owned by catalog. One change: the till shows a sold-out product greyed out instead of
   hiding it, so a waiter who searches for it sees why it can't be ordered. The QR menu hides it.
2. **A key of its own**, `catalog.availability.edit`: kitchen and bar know first that something ran out, but hold no
   catalog or order key. Its list carries no prices, so it gives them nothing else.
3. **Allergens and additives are fixed keys on the product**, not free text: they translate, can't be misspelled and
   can be filtered later. The kinds of cereal and nut are keys too, because Annex II names them.
4. **"Checked" is explicit.** An empty list alone could mean "none" or "nobody looked"; showing the second as the first
   could hurt someone. Until a person ticks "checked and complete", guests are told to ask the staff.
5. **Expand only.** New columns with defaults and one new table; the previous release ignores them.

## Consequences

- Existing products all start as not checked; the owner goes through them once.
- Allergens are per product; price-rule or recipe changes don't update them.
- VERIFY with a food-law adviser: the additive list and wording, and that the QR menu plus the staff's answer is
  enough (written information must be available on request in the restaurant).

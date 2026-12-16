# ADR 0109: Bookings from other channels, first by file

- Status: accepted
- Date: 2026-12-16
- Spec: [reservations](../modules/reservations.md) → Import. Builds on
  [ADR 0019](0019-reservations-exclusion-constraint-and-redis-holds.md) and [Import Data](../platform/import.md).

## Context

Restaurants that take bookings on OpenTable or a similar service had to retype them. A live connection needs access
from that service, which we don't have. Their exported lists can be read today.

## Decisions

1. **File import first.** It copies upcoming bookings once; it doesn't keep two systems in sync, and the page says so.
2. **`reservations.channel` and `external_ref`**, both nullable; unique per location and channel. `source` stays
   `staff` (who brought them in): a new enum value would break the previous release after a rollback (ADR 0004). A live
   connection can use the same columns.
3. **Each row by itself**, unlike the other imports: one booking without a table must not hold back the rest. The
   browser sends batches of 10, each one transaction with its own idempotency key and one answer per row.
4. **Guests were confirmed elsewhere**, so pacing and reservation hours don't refuse (audited as a staff override). A
   table is never booked twice, and a party that fits nowhere is listed.
5. **Nothing is made twice**: a booking is known by its channel's number, else by time, party size and guest. A known one
   is never changed; a different time or party size is reported. One import per location at a time (advisory lock).
6. **No confirmation email.** Reminders are the person's choice at each import, off by default: off marks the reminder
   as sent. Marketing consent is never imported.
7. **Dates that can be read two ways are asked about**, never guessed.

## Consequences

- While bookings keep coming in on the other service, both can give away the same table between uploads.
- Changes and cancellations made there later are not applied.
- The other system's number is erased with the guest. It is never in audit entries or events.
- The column names of a real OpenTable export still have to be checked against a sample file.

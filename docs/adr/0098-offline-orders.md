# ADR 0098: Orders survive a lost connection

- Status: accepted (2026-12-11); decision 8 amended by [ADR 0099](0099-open-till-offline.md); the first consequence
  amended by [ADR 0104](0104-tickets-from-the-ordering-device.md) (the app prints tickets from the ordering device)
- Builds on: [ADR 0072](0072-handheld-waiter-app.md) (replaces its decision 6 for sending orders)

## Context

When the Wi-Fi dropped, an order simply failed. Its Idempotency-Key lived only in memory, so a reload after a timeout
could send the same order twice. The guests keep ordering; waiters need to keep writing it down.

## Decisions

1. **Orders only.** With the till open, orders are saved on the device and go out by themselves when the connection is
   back. Paying, voids, moving and discounts stay online: they need the current bill, and a payment needs its TSE
   signature and number from the server.
2. **Saved before sent, with its key.** Each order gets its key when it is saved and keeps it through timeouts, gateway
   errors and reloads until the api answers, so it arrives once. If the device can't save, the till sends directly as
   before and says when that fails.
3. **Never sent on its own after 12 hours.** The api forgets keys after 24 hours; past that a retry could be a second
   order. A person checks the table, then sends or deletes it.
4. **First in, first out per table.** An order that is stuck holds back only its own table.
5. **Orders belong to one person in one organization.** Keys are per user, and the order must carry the right name.
   Anyone else on the device sees only how many wait. Signing out with waiting orders asks first.
6. **A refusal is kept and shown**, never dropped: the waiter edits it or deletes it. An order that was tried and not
   answered can't be deleted, because the kitchen may have it.
7. **One sender at a time** across tabs (Web Locks).
8. **What was read stays in memory.** Menu, floor and table orders are kept for the open page only, and the service
   worker still caches static files only (ADR 0072 decision 3). The queue in IndexedDB is the one thing stored; a row is
   deleted once the api accepted it. It holds no sign-in tokens.

## Consequences

- **The kitchen gets nothing until the connection is back.** The till says so; staff tell the kitchen in person.
- Opening or reloading the till without a connection: ADR 0099.
- Orders wait in the browser: clearing its data or losing the device loses them.
- Anyone with access to the unlocked device's browser storage can read waiting orders.
- Tickets that went out in the background aren't printed by the waiter's browser; where no printer takes them over, the
  bar asks for it.
- The price is the api's at arrival; the bar tells when it differs from the one shown.

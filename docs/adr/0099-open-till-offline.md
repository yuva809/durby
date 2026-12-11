# ADR 0099: The till opens without a connection

- Status: accepted (2026-12-11); decision 3 amended by [ADR 0104](0104-tickets-from-the-ordering-device.md) (the
  location's ticket printers are kept too)
- Builds on: [ADR 0098](0098-offline-orders.md). Amends [ADR 0072](0072-handheld-waiter-app.md) decision 3 and ADR 0098
  decision 8.

## Context

Since ADR 0098 an open till takes orders without a connection. But a reload, a restarted tablet or a closed app showed
the browser's error page until the network was back. Opening needs a page, a person and a menu on the device.

## Decisions

1. **12 hours, no PIN.** The person last signed in on the device can open Service for 12 hours after the api last
   confirmed the sign-in. A PIN was considered: whoever holds the unlocked device can already open the till online with
   the refresh cookie, so it would protect little and everyone would have to set one first.
2. **Only people who take orders, and only Service.** The kept session holds the two order permissions and nothing else.
3. **What is kept**: the person's email and organization, menu, prices, table plans, locations, currency and locale.
   Not kept: orders, bills, guests, tokens. Deleted on sign-out, when expired, and when someone else signs in.
4. **The cached page is empty.** The server renders Service without knowing who asks; sign-in and data load in the
   browser. No other page is cached. It is stored only after all files it names are.
5. **No access token, so no calls.** Offline the session can't call the api. A call first renews the sign-in, and is
   dropped if another person or organization came back, so nothing goes out in the wrong name.
6. **Unknown is said.** Whether a table is occupied isn't kept, so it shows as unknown rather than free.

## Consequences

- Someone whose access was removed while the device was offline can still see the menu and save orders for up to 12
  hours. The api refuses those orders when the connection is back.
- Anyone with the unlocked device can read the menu, prices and that person's email.
- The device must have opened Service online once since the last sign-in.

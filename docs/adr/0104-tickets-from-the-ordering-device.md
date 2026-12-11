# ADR 0104: Kitchen tickets from the ordering device when offline

- Status: accepted (2026-12-11)
- Builds on: [ADR 0032](0032-android-app-lan-printing.md) (LAN printing in the app), [ADR 0033](0033-printers-print-queue-and-updates.md)
  (printers, print jobs), [ADR 0098](0098-offline-orders.md) (orders survive a lost connection), [ADR 0099](0099-open-till-offline.md)
  (the till opens offline). Amends ADR 0098's consequence "the kitchen gets nothing until the connection is back", ADR 0099
  decision 3 (what is kept) and ADR 0033 decision 13 (which devices print).

## Context

Since ADR 0098 waiters keep ordering when the api can't be reached, but the kitchen and the bar get nothing until it
is back: print jobs are queued by the api, and a till claims them from the api. Staff walk orders to the kitchen by
hand. The Durby Android app already prints over the LAN (raw TCP 9100) on any device that runs it, and the station
printers are on that LAN whether the internet is there or not. No hub and no new hardware is needed for the device that
took the order to print its tickets itself.

## Decisions

1. **The device that takes an order prints its tickets** on every printer that serves the station, when the api can't be
   reached. Any device with the Durby app does this, whether or not "This device prints" is on (that switch is about the
   print queue). Browsers don't: they have no print object.
2. **Only when the api surely didn't get the order.** The device was already without a connection when it tried (or the
   browser says it has none), or the gateway answered that the api is down (502, or 503 without Retry-After). A try that
   timed out, or a 504, may have reached the api, which then queued its jobs: the device doesn't print by itself, and the
   waiting order offers **Print tickets here** with "its tickets may then print twice".
3. **By the api's rules.** One ticket per station, kitchen first; a station whose processing is off makes no ticket
   (ADR 0031); each ticket to every printer that is on and serves its station. The ticket is the usual one, with "Offline
   order · no number yet" in place of the order number (the api gives the number at sync).
4. **What the device keeps.** The location's ticket printers (address, port, width, mode, stations, on/off), the
   processing switches, the ticket text and the setting are read from `GET /pos/ticket-printing?locationId=`
   (`pos.orders.take` at the location) and kept with the offline till (ADR 0099), so a device opened without a
   connection prints too. This adds printer addresses to what ADR 0099 decision 3 keeps on the device.
5. **Busy or unreachable.** A printer that printed nothing (not reachable, busy with another device's job, paper out,
   cover open) is tried again after 1, 2, 4 and 8 s, then shows **not printed** with **Reprint** on the waiting order.
   A print lost while sending (or the app not answering) may have printed: shown as **may have printed, check the
   printer** with Reprint, never repeated by itself. Each printer is its own lane; the retries share the print's job id,
   so the app never prints it twice.
6. **Sent after printing.** A waiting order is not sent while any of its printers is still printing, so the api never
   queues a ticket the device is printing right now.
7. **Never twice: the api learns what printed.** Tries after the first unanswered one carry `takenAt` (when the waiter
   saved the order) and `devicePrints`: per station the printers that printed (`sent`) or may have (`unsure`). At sync
   `POST /pos/tables/:id/tickets` checks every printer is one of the table's location (else `400
pos.device_print_invalid`, nothing written), stores a print job row per reported printer as printed or needs check
   (`printed_on_device`, claimed by the sender, audited `pos.print_job.printed_on_device`) and queues no job for it.
   The station's other printers get their job as usual. Idempotent as every send: a replay answers the stored response.
8. **No old tickets by surprise.** When the order was taken longer ago than `pos.printJobMaxAgeSeconds` at the location,
   the jobs created at sync are stored as needs check with `print.expired`: shown with Reprint on the till, the order page
   and the station's screen, never printed by themselves. This holds for every order that waited, printed on the device
   or not.
9. **The first try is the plain order.** The api hashes a request with its Idempotency-Key. An order sent at once never
   carries the new fields, so it looks as it always did. If a later, longer body meets a key the api already has (the
   first try's answer was lost), it answers `idempotency.key_reused`; the device then sends the plain order again under
   the same key and gets the stored answer: never a second order. Its tickets were queued then, so in that rare case
   they print twice.
10. **Setting** `pos.ticketsFromOrderingDevice` (`offline` | `always`, default `offline`, organization, brand and
    location, `dataBound: false`). This step implements `offline` and shows it on Settings → Printers; `always`
    (the device prints every order, online too, through jobs the api creates already claimed by the sender) comes in its
    own step and acts as `offline` until then.

## Consequences

- With the app on waiters' devices the kitchen gets tickets while the internet is down, as long as the LAN works.
- An order printed on the device can still be refused at sync (sold out, for example). The waiting order then says its
  tickets were printed, so the waiter tells the kitchen.
- Printer addresses (private LAN addresses only) are kept on every device that takes orders, for up to 12 hours with the
  rest of the offline till.
- **Rollback.** The previous release's strict schema refuses `takenAt` and `devicePrints`: orders waiting on a device
  with them are refused there and must be sent again (Edit, Send), and their tickets print again. Orders sent at once
  are unaffected. The column `printed_on_device` is expand-only; the previous release ignores it.
- A printer that is busy longer than about 15 s with another device's jobs shows "not printed" on the second device.
  Reprint sends it again.
- Two devices printing the same order can't happen: an order belongs to the device it was saved on (ADR 0098).

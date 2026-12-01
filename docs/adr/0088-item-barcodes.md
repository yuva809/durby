# ADR 0088: Item barcodes, case codes and two camera readers

- Status: accepted
- Date: 2026-12-01
- Spec: [inventory](../modules/inventory.md) → Barcodes. Builds on [ADR 0086](0086-stock-counts.md) (stock counts)
  and [ADR 0087](0087-item-packs-and-content.md) (an item's own cases).

## Context

Counting and receiving by searching names is slow on a phone. Products carry barcodes, and the code on a case differs
from the one on a bottle. Phones differ: Android Chrome has a built-in barcode reader, iPhones don't. Many kitchens
already own USB or Bluetooth scanners, which type the code and Enter like a keyboard.

## Decisions

1. **`stock_item_barcodes`** (tenant, item, code, `is_case`), unique per organization, at most 10 per item, set as a
   list with the item (`barcodes: [{ code, case? }]`, replacing it). A code in use elsewhere: 409
   `inventory.barcode_taken` naming that item. Case codes only on items counted in their own cases (ADR 0087).
   Codes: 4–64 digits, letters, `-` and `.`. Changes show in the item's audit (`barcodes` as text).
2. **`GET /inventory/barcodes/:code`** (`inventory.stock.read`) answers `{ itemId, itemName, case }`; archived items
   and unknown codes are 404 `inventory.barcode_not_found`.
3. **Two readers behind one Scan button**: the browser's `BarcodeDetector` where present, else zxing
   (`@zxing/browser`, pinned), imported only when a camera opens, so pages without scanning don't load it. The
   camera stops as soon as a code is read or the dialog closes. Without a camera the dialog says to type the code.
4. **Hardware scanners need nothing special**: on the count sheet a code typed into the search followed by Enter,
   when no item name matches, is looked up like a scanned one.
5. **Where**: the count sheet jumps to the item's line (to its packs input for a case code); receipts and transfers
   add a line for the item (in cases for a case code); the item dialog has fields for piece and case codes with Scan.

## Consequences

- The web app gains a ~400 KB dependency, loaded on demand.
- Camera access needs HTTPS (or localhost), as every deployed domain already is.

# Orders module

- Code: `apps/api/src/modules/orders/`, `packages/shared/src/api/orders.ts`, `apps/web/components/orders/`,
  `apps/web/lib/orders/`
- Decisions: [ADR 0044](../adr/0044-operations-menu-orders-fulfilment.md)
- Feature: `orders` (depends on `inventory`; in every plan with inventory)

Sales orders of a distribution business (AsiaMight): staff enter an order for a customer, it leaves from one
warehouse, and later steps pick, pack and deliver it. Orders sell **stock items**, not menu products, so they are a
module of their own beside table service.

## Entities

| Table                | What                                                        | Notes                                                                            |
| -------------------- | ----------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `order_customers`    | name, code?, phone?, email?, address?, note?, archived_at   | Organization-wide. Archived, never deleted. `code` unique among active customers |
| `sales_orders`       | number, status, customer, location, warehouse, total, …     | `location_id` = the warehouse's location (access and filters). Never deleted     |
| `sales_order_lines`  | item, quantity (3 dp), unit price (2 dp), line total (2 dp) | Replaced as a whole while the order is a draft                                   |
| `sales_order_events` | status, note?, user, time                                   | The timeline. **Append-only** (trigger + revoked UPDATE/DELETE)                  |
| `stock_items`        | + `sale_price` (2 dp, nullable)                             | The default unit price on new order lines                                        |

RLS (`tenant_isolation`) on all four new tables. Numbers come from the series `orders.salesOrder`
(`SO-{YYYY}-{seq:6}`, yearly, ADR 0012).

### Money

Line total = quantity × unit price rounded half up to cents (`decimal.js`); the order total is the sum of the rounded
line totals. The web shows the same preview with BigInt cents (`lib/orders/form.ts`). Never floats (CLAUDE.md rule 6).

### Statuses

`draft → confirmed → picking → packed → dispatched → delivered`, and `cancelled` from draft, confirmed, picking or
packed. Step 2 has **confirm** (draft → confirmed) and **cancel**; picking, packing and delivery come with step 3. A
draft can be edited; anything else answers `orders.not_editable`. Every move writes a timeline row and an audit row,
under a row lock (`SELECT … FOR UPDATE`), so two clicks can't both move it.

## Permissions

| Key                       | Scope        | Owner | Admin | Manager | Staff | Restaurant roles |
| ------------------------- | ------------ | ----- | ----- | ------- | ----- | ---------------- |
| `orders.orders.read`      | location     | ✓     | ✓     | ✓       | ✓     | –                |
| `orders.orders.create`    | location     | ✓     | ✓     | ✓       | –     | –                |
| `orders.orders.edit`      | location     | ✓     | ✓     | ✓       | –     | –                |
| `orders.customers.read`   | location     | ✓     | ✓     | ✓       | ✓     | –                |
| `orders.customers.create` | organization | ✓     | ✓     | ✓       | –     | –                |
| `orders.customers.edit`   | organization | ✓     | ✓     | ✓       | –     | –                |

Order keys are checked at the order's branch (the warehouse's location): an order elsewhere is 404 without read, 403
without the write key. They show as Create / Edit / View columns in Add Staff (ADR 0037).

## API (`/api/v1/orders`, `@RequireFeature('orders')`)

| Route                  | Key                       | Notes                                                                                                                     |
| ---------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `GET /customers`       | `orders.customers.read`   | `?includeArchived=true`                                                                                                   |
| `POST /customers`      | `orders.customers.create` | Idempotent, completes in the transaction                                                                                  |
| `PATCH /customers/:id` | `orders.customers.edit`   | Fields; `archived` also needs `.delete` (ADR 0051)                                                                        |
| `GET /`                | `orders.orders.read`      | `status` (repeatable), `locationId`, `customerId`, `from`, `to`, `limit` ≤ 200, `cursor`; newest first                    |
| `GET /:id`             | `orders.orders.read`      | With lines and timeline                                                                                                   |
| `POST /`               | `orders.orders.create`    | `customerId`, `warehouseId`, `lines[]` (each item once, ≤ 200), `requestedDate?`, `deliveryAddress?`, `note?`, `confirm?` |
| `PATCH /:id`           | `orders.orders.edit`      | Drafts only; `lines` replace all lines                                                                                    |
| `POST /:id/confirm`    | `orders.orders.edit`      | draft → confirmed                                                                                                         |
| `POST /:id/cancel`     | `orders.orders.delete`    | `reason?`; up to packed                                                                                                   |

Lines refuse unknown or archived items and parents with variants (`orders.item_not_found`, ADR 0038).

### Errors

`orders.customer_not_found`, `orders.customer_code_taken`, `orders.order_not_found`, `orders.warehouse_not_found`,
`orders.item_not_found`, `orders.not_editable`, `orders.invalid_transition`.

### Audit

`orders.customer.created|updated` (snapshot: id, code, archive time — **no contact details**),
`orders.sales_order.created|updated|status_changed` (number, status, customer, location, warehouse, line count, total
— no address or notes). Both show under the module "Orders" in the audit log.

## Web

- **Order History** (`/orders`, operations menu): a table (order, date, customer, branch · warehouse, items, total,
  status), filters for status, branch and dates (sent to the api), a search over the loaded orders, Load more. A row
  opens the order in a side panel: facts, lines with totals, timeline; Edit and Confirm on drafts, Cancel with an
  optional reason.
- **New order** dialog: customer (with "New customer" inline), warehouse ("ships from"; preselected when there is one),
  requested date, delivery address (filled from the customer's address), items with quantity and price (the sale
  price to start with), a live total, "Confirm at once" (on by default).
- **Customers** (`/orders/customers`): list, add, edit, archive / restore.
- **Inventory → item**: "Sale price" while the organization has `orders`.

## Tests

- API unit: `order-math.spec.ts` (rounding, totals, allowed moves, cursor).
- API e2e (Docker): `test/orders.e2e.spec.ts` — customers and code uniqueness, no contact details in audit rows,
  create / edit / confirm / cancel with exact totals and the timeline, confirm at once, paging and filters, refused
  items / customers / warehouses, staff read-only, other organizations see nothing.
- Web: `components/orders/orders.test.tsx`, `lib/orders/form.test.ts`.

## Step 3: picking and delivery

| Route                     | Key                   | From → to                                                                         |
| ------------------------- | --------------------- | --------------------------------------------------------------------------------- |
| `POST /:id/start-picking` | `orders.picking.use`  | confirmed → picking                                                               |
| `POST /:id/pick`          | `orders.picking.use`  | confirmed / picking → packed; `lines[]` = every line once, `0` ≤ picked ≤ ordered |
| `POST /:id/dispatch`      | `orders.delivery.use` | packed → dispatched; `driverName?`, `driverPhone?`, `vehicle?`, `note?`           |
| `POST /:id/deliver`       | `orders.delivery.use` | dispatched → delivered; `note?` (who received it)                                 |
| `POST /:id/return`        | `orders.delivery.use` | dispatched → returned; `note?` (why)                                              |

Both keys are location-scoped (admin and manager by default; give them to warehouse staff in Add Staff). All five
complete their idempotency key in the business transaction.

- **Stock.** Picking books one `issue` stock document (`GI-YYYY-000001`) for the picked quantities at the average
  cost, refused below zero unless the branch allows negative stock (`inventory.insufficient_stock`; the order stays
  where it was). A return, or a cancel after picking, books one `restock` document (`RS-…`) at the cost the goods
  went out at. Both name the order (`stock_documents.source_order_id`) and show in Inventory → Documents.
- **Short picks.** A line can be picked below what was ordered (0 = nothing on the shelf); the order ships what was
  picked. `sales_order_lines.picked_quantity` keeps it.
- **Delivery details** (`driver_name`, `driver_phone`, `vehicle`, `dispatched_at`, `delivered_at`) live on the order,
  never in audit snapshots (personal data).
- **Statuses** now: draft → confirmed → (picking) → packed → dispatched → delivered | returned; cancel up to packed.

### Web

- **Picking** (`/picking`): confirmed and picking orders, oldest first, filter by warehouse. "Start picking"; "Pick"
  opens the lines with the ordered quantities filled in ("All as ordered"), shows short lines, refuses more than
  ordered, and "Picked and packed" books the stock.
- **Delivery Tracking** (`/deliveries`): three columns, Ready to dispatch (packed), On the way (dispatched, with driver
  and time), Delivered (last 7 days). Dispatch asks for driver, phone, vehicle and a note; Delivered asks who received
  it; Came back asks why and books the goods back in.
- The order panel shows picked quantities and the delivery details.

### Tests

- Web: `components/orders/fulfilment.test.tsx` (queue order, pick with prefilled and short quantities, over-pick
  refused, board columns, dispatch body, return with reason).
- API e2e (Docker): `test/orders.e2e.spec.ts` → picking and delivery: stock after pick, issue numbering, full
  timeline, driver phone kept out of the audit log, returns and cancels booking back at issue cost, insufficient
  stock refused, keys enforced.

## Branch requests (ADR 0045)

A branch asks a warehouse for goods; the owner or an admin decides; the warehouse picks and packs; a driver delivers;
the branch confirms what arrived. One `stock_requests` row carries the request number `SRQ-…` and, from approval, the
transfer number `TRF-…`.

| Who               | Role key         | Does                                                        |
| ----------------- | ---------------- | ----------------------------------------------------------- |
| Branch manager    | `branch`         | Request cart, follows its requests, confirms receipt        |
| Owner, Admin      | `owner`, `admin` | Approves (quantities may change, 0 drops a line) or rejects |
| Warehouse (Lager) | `warehouse`      | Picks and packs on the Picking page, assigns a driver       |
| Driver            | `driver`         | My Deliveries: Picked up, Delivered                         |

The three roles exist in every organization but are listed only with the `orders` module.

**Approval (ADR 0056).** With the setting `orders.requestsNeedApproval` off (Branches page), a request is approved as
it is sent: lines as asked, its transfer number at once, a timeline step `approved` without a user, no notification
to approvers.

**Main warehouse and branch stores (ADR 0053).** One warehouse may be the main one (`warehouses.is_main`, chosen in
its edit dialog by someone with `inventory.warehouses.edit` everywhere): requests then always come from it
(`orders.request_main_only` otherwise). A request names the branch's warehouse or the branch (`toLocationId`); a branch
without a warehouse gets its store, named like the branch, with its first request.

**Branches without their own stock (ADR 0080).** With the setting `orders.branchStores` off (default on), a request
names no destination (`to_warehouse_id` null, `keepsStock: false` on destinations) and no store is made. Packing moves
the goods into In transit as always; on receipt they leave it as a stock document of kind `delivery` (transfer
numbering), and what did not arrive is booked short. A request into a store archived since is delivered the same way.

**More than is there (ADR 0065).** A branch may ask for more than the warehouse has. Approving does not check stock;
packing does.

**Warehouses supply branches (ADR 0067).** A warehouse may instead supply only the branches ticked on it
(`warehouses.supplies_location_ids`; one supplier per branch, ticking moves a branch). A branch's requests come from
the warehouse that has it ticked, else the main one; destinations carry `supplierWarehouseId`. A supplying warehouse is
never a branch's store.

**Statuses:** `submitted → approved → (picking) → packed → in_transit → delivered → received`; `rejected` or
`cancelled` before approval only; receipt can be confirmed from `packed` on.

**Stock:** packing moves the picked goods from the source into **In transit** (`warehouses.is_transit`, one per
organization); receiving moves what arrived into the branch's warehouse (or delivers it, above) and books the rest out of In transit as a
shortage. Packing is refused below zero stock unless the location allows it. Packing may send more than approved and add
products nobody asked for (lines marked `added_at_packing`, ADR 0066).

| Route (`/api/v1/stock-requests`)                    | Key (where)                                                                                                                   |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `GET /`, `GET /:id`                                 | signed in; a branch its own, who picks or assigns at the source its requests, approvers all, a driver `?mine=true` (ADR 0066) |
| `GET /warehouses`, `GET /availability/:warehouseId` | `orders.requests.create` (quantities only, no costs; availability with each item's category)                                  |
| `GET /destinations`                                 | `orders.requests.create`: the caller's branches with their warehouse or none yet (ADR 0053)                                   |
| `GET /drivers/:warehouseId`                         | `orders.delivery.assign` at the warehouse                                                                                     |
| `POST /`, `POST /:id/cancel`                        | `orders.requests.create` at the branch                                                                                        |
| `POST /:id/approve`, `/reject`                      | `orders.requests.approve`                                                                                                     |
| `POST /:id/start-picking`, `/pack`                  | `orders.picking.use` at the source (+ `orders.delivery.assign` to name a driver)                                              |
| `POST /:id/driver`                                  | `orders.delivery.assign` at the source                                                                                        |
| `POST /:id/pick-up`, `/deliver`                     | `orders.delivery.use`, the assigned driver (or someone who assigns drivers)                                                   |
| `POST /:id/receive`                                 | `orders.requests.receive` at the branch                                                                                       |

Every step: row lock, timeline row (append-only `stock_request_events`), audit row (`orders.stock_request.*`, no
notes), idempotency key completed in the transaction. Errors: `orders.request_not_found`, `orders.request_invalid`,
`orders.request_main_only`, `orders.request_transition`, `orders.request_not_yours`, `orders.driver_not_found`, `inventory.insufficient_stock`.

**Web:** Stock Requests (`/requests`, one menu item, ADR 0052; with approve, reject, cancel, receive, and a "Request
stock" button opening the request cart `/requests/new`: categories, search, Add / − / +, a sticky cart bar and a side
sheet to send; quantities only, kept in the browser until sent, ADR 0053), the
transfers section of Picking (To pick / Packed / Received, pick with a driver, assign later), My Deliveries
(`/my-deliveries`); Delivery Tracking shows transfers to those who assign drivers. Picking reads the source
warehouse's stock when its dialog opens: an In stock column, a line short of stock starts at what is there and says
how much is missing ("Short 2 pc"), and quantities beyond the stock are named before packing (packing below zero is
refused unless the location allows negative stock). Stock Requests is a table (request,
branch, items, requested by, date, status, transfer number) searched by number, with tabs for the stage (All,
Waiting for approval with its count, In progress, Done; kept in the address as `?tab=`). Tapping anywhere on a row
opens the request, so a tablet that scrolls the number out of view can still open and approve it.

**Order History (ADR 0063).** In the operations menu Order History is the branch requests for everyone who reads
them (Stock Requests merged into it; owners and admins approve there); customer orders are **Sales Orders**
(`/orders`). Requests come from the branches only: the cart and "Request stock" are offered to those who ask for
goods and don't approve them, and the api answers 403 `orders.request_branch_only` to an approver. Approving shows
Requested, On hand (the source warehouse's stock) and To send; a short line starts at what is there.

**Documents (ADR 0064).** Every request has an Order Confirmation from the moment it is sent
(`/requests/:id/oc`, numbered like the request) and, once packed, a Delivery Challan (`/requests/:id/dc`, numbered
like the transfer, with the driver, a column for what arrived and lines to sign): printable A4 pages, quantities
only, linked from Order History's OC / DC column, the request's panel, the cart after sending and the branch's
Delivery Tracking.

**A branch's view (ADR 0059).** In the operations menu a branch (asks for goods, neither approves nor reads sales
orders) has its own menu: Inventory (category tiles from `GET /api/v1/inventory/categories`, a "Request cart"
button), Order History (`/requests`), Delivery Tracking (`/deliveries`: its requests with their steps, the driver and
"Confirm receipt", and what arrived in the last 7 days) and Feedback; `/` opens Inventory.

**Tests:** `apps/api/src/modules/orders/stock-requests.spec.ts`, `apps/api/test/stock-requests.e2e.spec.ts` (Docker),
`apps/web/components/requests/requests.test.tsx`, `apps/web/lib/orders/request-cart.test.ts`, `apps/web/lib/nav/layouts.test.ts`
(menus per role).

## Overview of branch orders (ADR 0112)

`GET /api/v1/stock-requests/overview?from=&to=&locationId=&itemId=` (`orders.requests.approve`, days of the organization,
at most 366): orders and as many days before, waiting now, goods packed at purchase cost (with `inventory.prices.read`),
average time from sent to arrived, asked lines that arrived in full, orders per day, week (from Monday) or month, the
active branches and the 20 products in the most orders. Rejected and cancelled requests don't count.

**Web:** the home page (`components/orders/requests-overview.tsx`) without till sales, a section below the sales
overview otherwise. Tapping a branch or a product filters everything else by it.

**Hints (ADR 0113).** `GET /api/v1/stock-requests/hints` (`orders.requests.approve`), "Look at this" on the page:
branches silent for longer than is usual for them, products that run out soon at the speed of the last four weeks (first),
how many are out of stock that went out in those weeks, and stock no branch orders. Whatever the period and filters; tapping a branch or product filters the page by it.

**What can the user configure?** On the page: the period (7, 30, 90 days, 12 months), branch and product. For the
organization, under Customize on the page (setting `orders.overview`, `platform.settings.manage`): the period it opens
with (default 30 days), the blocks shown (default all), and
when the hints speak up: `orders.quietBranchFactor` (2, from 2 to 10 times the usual days), `orders.runsOutDays` (7, 1 to 60) and `orders.notOrderedDays` (30, 7 to 365), also in Settings.

**Tests:** `apps/api/src/modules/orders/requests-overview.spec.ts`, `apps/api/test/stock-requests.e2e.spec.ts`,
`apps/web/components/orders/requests-overview.test.tsx`.

## Later

Partial re-picks of short lines, proof of delivery (photo or signature), delivery notes to print.

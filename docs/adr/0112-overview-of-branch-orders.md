# ADR 0112: Overview of branch orders

- Status: accepted
- Date: 2027-01-02
- Spec: [orders](../modules/orders.md) → Overview of branch orders. Builds on [ADR 0045](0045-branch-stock-requests.md)
  (branch requests), [ADR 0082](0082-owner-overview.md) (owner overview) and ADR 0103 (dynamic by default).
- 0110 and 0111 are also used by open pull requests; this number leaves them room.

## Context

The home page shows the till's sales. A business that supplies its branches from a warehouse has none, so its owner saw
an empty page, while who orders what was in the branch requests all along.

## Decisions

1. **Read from the requests, no fact tables.** One read-only snapshot over at most 366 days and as many before. A
   supplier's branches send tens of requests a week; fact tables (ADR 0081) can follow if an organization outgrows this.

2. **For those who approve requests** (`orders.requests.approve`), no new permission. The value only with
   `inventory.prices.read` (ADR 0060).

3. **What counts.** Requests by the day they were sent, in the organization's time zone, without rejected and cancelled
   ones. Goods are what was packed (into In transit), at the cost they left with: purchase cost, not sales. Products
   packed at cost 0 are counted and named as missing. Arrival is the first of delivered and received. Complete are the
   asked lines of received requests that arrived with at least what was asked; products added at packing were not asked.

4. **Products are ranked by the number of orders they are in**: boxes and kilos can't be compared.

5. **Compared with as many days before** only when the first request is at least that old; else the page says so.

6. **Two filters by tapping**: a branch and a product. Each list ignores its own filter, so one can go on to the next.

7. **Where:** in place of the sales overview when there are no sales, below it when there are. Nobody with sales loses
   anything; an organization whose branches never ordered sees nothing new.

8. **Configurable** (`orders.overview`, organization): the period it opens with and the blocks hidden, edited on the page
   by who manages settings. Hidden, not shown, is stored: a block added later appears.

## Consequences

- Inventory gets a read port (`RequestGoodsReader`): orders never reads movements for this.
- Changing when something arrived is not possible, so a branch that confirms late makes the average longer.

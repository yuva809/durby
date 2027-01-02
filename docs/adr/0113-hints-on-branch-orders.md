# ADR 0113: Hints on the overview of branch orders

- Status: accepted
- Date: 2027-01-02
- Spec: [orders](../modules/orders.md) → Overview of branch orders. Builds on
  [ADR 0112](0112-overview-of-branch-orders.md).

## Context

Numbers and rankings say how it goes, not what to do. An owner should see what needs a look without comparing anything.

## Decisions

1. **Hints, one sentence each**, about now: neither the period nor the filters of the page change them.
   - **A quiet branch:** silent for more than `orders.quietBranchFactor` (default 2) times its usual days. Usual is the
     median of its last 10 gaps between order days, so one holiday doesn't count. It needs 3 gaps, looks back 180 days (a
     branch silent for longer has closed), and up to 3 days are never silence (a weekend).
   - **Running out:** stock in the warehouses branches are supplied from, divided by the speed of the last 28 days (fewer
     while there are no more, at least 7), lasts at most `orders.runsOutDays` (default 7). Speed is what left: to
     branches, sold, used. Corrections and moves between warehouses are no demand, and one delivery is no speed: at
     least two.
   - **Nobody orders it:** in stock, in no branch order of the last `orders.notOrderedDays` (default 30), and not added
     since. Nothing is said before there are orders that old.
   - **Out of stock** (amended 2027-01-02, after the first look at real data): products that went out at least twice in
     those days and are gone. One line with the list behind it, what went out most often first: dozens of them hid what
     is about to run out, which comes first.
2. **Settings of their own**, edited under Customize on the page or in Settings, at organization scope.
3. **Worked out when asked**, no background job and no notification: out of stock and expiring stock notify already
   (ADR 0110).

## Consequences

- A seasonal product that stops is named until it is ordered again or gone.
- Incoming deliveries are unknown to the system, so a product already reordered is still named.

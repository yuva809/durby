# ADR 0110: Waiters correct orders, with a reason

- Status: accepted
- Date: 2026-12-31
- Spec: [pos](../modules/pos.md), [fiscal](../modules/fiscal.md), [rbac](../platform/rbac.md)
- Amends: [ADR 0016](0016-table-service-before-tse.md) §7, [ADR 0036](0036-guest-checks-splits-merges-discounts.md)
  (who cancels, who discounts), [ADR 0091](0091-fiscal-storno-cash-training.md) and
  [ADR 0093](0093-fiscal-refunds-tips-links-elster.md) (the permission for storno and refund)

## Context

Waiters could not cancel a sent item, but could close a table. With a wrong order they closed the table without a bill
and entered it again, so Sales counted both and nobody saw why. Correcting orders is a waiter's daily work. The fraud
risk that kept it with managers is better met by making every correction visible than by forbidding it.

`pos.bills.cancel` allowed two things: cancelling an unpaid bill, and storno or refund of a paid receipt.

## Decisions

1. **The Waiter role gets** `pos.orders.void`, `pos.bills.cancel`, `pos.orders.discount` and `pos.receipts.refund`, in
   every organization. The Cashier role is unchanged. A restaurant that wants less unticks them per person in Manage
   Staff, or uses its own role.
2. **`pos.receipts.refund` is new** (location scope): storno and partial refund of a paid receipt. `pos.bills.cancel`
   now only cancels unpaid bills, so a restaurant can allow one without the other. The migration copies
   `pos.bills.cancel` to it in custom roles and in personal grants and denies, so nobody else gains or loses anything.
3. **Cancelling a sent item stores a reason** on its void ticket (`pos_kitchen_tickets.reason`), like discounts, bill
   cancellations, stornos and refunds already do. Transfers write void tickets too; they never have one.
4. **The api enforces it** while `pos.cancelReasonRequired` is on (the default): `400 pos.cancel_reason_required`. The
   text isn't checked against the list, which may change while the dialog is open (as for discounts).
5. **The list is the restaurant's**: `pos.cancelReasons`, the same shape and editor as `pos.discountReasons`.

## What can the user configure?

| Setting                    | Default          | Where                                          |
| -------------------------- | ---------------- | ---------------------------------------------- |
| `pos.cancelReasons`        | built-in reasons | Settings → Service, all locations or one       |
| `pos.cancelReasonRequired` | on               | Settings → Service, all locations or one       |
| The four permissions       | from the role    | Manage Staff (one person), Roles (an own role) |

## Consequences

- One nullable column; void tickets from before have no reason.
- A till page still open from before the release sends no reason and is refused until it is reloaded.
- The report that shows these corrections, and the check when closing a table with unpaid items, are the next step.

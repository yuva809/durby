# ADR 0087: Per-item cases and content ("1 case = 12 bottles = 9 l")

- Status: accepted
- Date: 2026-11-30
- Spec: [inventory](../modules/inventory.md) → Pack conversions. Builds on [ADR 0055](0055-pack-size-and-invoice-units.md)
  (an item's pack: `packCount × packSize packUnit`) and [ADR 0038](0038-inventory-units-variants-boms-production.md) (org-wide units).

## Context

Org-wide units ("Case = 24 pc") don't fit when every product comes in its own case, and bars sell drinks by the
centilitre from bottles kept in stock by the piece. Every item already records its pack (Cola: 12 × 0.33 l;
Rum: 6 × 0.7 l), but nothing converted with it.

## Decisions

1. **Cases.** An item counted by the piece (`pc`) with a pack count of 2 or more can be received, transferred and
   counted in its own cases (`inPacks: true` on a line). The server books `cases × packCount` pieces; a receipt's
   cost per case becomes cost per piece (4 decimals). Elsewhere, or with `unitId`, 400 `inventory.unit_mismatch`.
   Stock shows "4 cases + 3" under the pieces.
2. **Content.** A recipe line may give `contentUnit` (`g`, `kg`, `ml`, `l`) for an item counted by the piece whose
   content per piece (`packSize packUnit`) is of the same dimension; its quantity is then content (40 ml). Stored as
   entered (`recipe_lines.content_unit`); converted when used: pieces = quantity × scale ÷ packSize. Consumption,
   dish cost and the recipe read-out use the same conversion, so a changed bottle size applies from then on.
3. **Rounding.** A ticket's consumption per item is rounded to 3 decimals once (0.0571… × 3 → 0.171), like every
   movement. Per drink the error is below 0.001 bottles.
4. **Content stays convertible.** While a recipe takes an item by content, the item's unit and content per piece
   must keep that dimension: 409 `inventory.content_in_recipe`. Consumption therefore never meets a line it can't
   book.

## Consequences

- The web has no recipe editor yet; content units are set through the recipes API until it has one.

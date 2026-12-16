# ADR 0073: Floor plan designer and generator

- Status: accepted (2026-11-20, amended 2026-11-24 before any code: decisions 2, 3, 4, 6 and 10; amended 2026-12-08:
  decision 11, phones; amended 2026-12-09: decision 11, host map; amended 2026-12-16: decision 11, close-up on phones)
- Date: 2026-11-20
- Step: table management, floor plan (builds on areas and floor positions, [pos](../modules/pos.md) → Areas, and
  [ADR 0069](0069-table-management-placements-moves-merges.md)). Uses `pos.tables.read`, `.create`, `.edit` and
  `pos.orders.read` ([ADR 0007](0007-rbac.md), [ADR 0037](0037-crud-permission-keys.md)).

## Context

The tables page places each table by dragging it on a plan, and a table has a shape, a colour and an area. A new
room means placing every table by hand, and the plan can't hold anything besides tables. Managers asked for a
generator that makes a starting plan from a table count and room size, and a designer to fine-tune it. Waiters see a
plain grid on Service; `dining_tables.floor_x` / `floor_y` are read by the tables page only.

## Decisions

1. **A plan per area.** Each dining area has its own plan. Tables without an area keep today's dragging on the tables
   page.
2. **Plans are versioned and append-only.** `pos_floor_plan_versions` holds one row per save: location, area, version
   number, the layout as JSON, who and when. Restoring an old version writes a new one that copies it (CLAUDE rule 7).
   A version outlives its area: an empty area can be deleted, its history can't, so `area_id` has no foreign key.
3. **The layout is validated.** A room of `width` × `height` units (longer side 1000, the same unit both ways, so a round
   table stays round) and items: a table (an existing one, or a new one with name, seats and shape) or a piece (wall,
   door, bar, decor), each with a position and a size inside the room. Integers, strict limits, no table and no new name
   twice. A table of another area is refused when saving.
4. **Publishing makes a version live**: `pos_floor_plan_publications` (append-only) names the version; the newest one per
   area is live. Every screen reads the live plan. `dining_tables` positions are not touched, so there is one source of
   truth and a rollback shows the old positions. Publishing creates the new tables of the layout (as `POST /pos/tables`
   would, audited), writes a version with their real ids and makes that one live, all in one transaction. It never
   changes, archives or deletes an existing table.
5. **The generator is a pure function.** From a table count, the seats per table, a shape and a room size it produces a
   layout in rows, spaced for the seats. Existing tables of the area are placed first, in their order; the others are
   new. It saves nothing. If the tables don't fit it says how many do, and it never leaves an existing table out.
6. **Designer behaviour**: drag, resize, snap to a 10-unit grid, add and delete pieces, take a table off the plan (it
   stays a table), exact values and keyboard, undo and redo. Saved versions are the history beyond that.
7. **No rotation in version one.** Rectangular tables keep the long-table shape, and rotation is a later decision.
   **Amended 2026-12-09 (rotation, layout schema version 2):** tables and pieces may stand at an angle.
   - **What rotation means:** `rotation` is whole degrees clockwise around the item's centre, 0–359 (360 is stored as 0;
     negative or decimal values are refused). `x`, `y`, `width` and `height` stay the **unrotated** box, so its corner
     may lie outside the room; what must lie inside is the rotated item (its bounding box). Chairs are drawn from the
     table's seats and shape, never stored.
   - **Versions inside the JSON, no migration:** a layout with rotation carries `schemaVersion: 2`. A layout without
     `schemaVersion` is version 1: exactly the old shape, no `rotation` anywhere (a rotation in it is refused), read as
     every item at 0°. Stored rows are never rewritten: the api stores and serves a layout as it was sent, so a version
     written before keeps its bytes and its history. Code reads an item's angle as `rotation ?? 0`.
   - **Release order (rollbacks and open tablets):** older images and bundles parse layouts strictly and would refuse
     version 2, and service and host tablets can run an old bundle for hours. So it ships in two releases:
     1. **C0, reader only** (api and web): every parser of layouts accepts version 2 and rotation; nothing writes it.
        C0 goes `development` → `main` as its own release.
     2. **C, the writer** (rotate in the designer, rotated drawing, chairs) is merged into `development` only once C0 has
        been in production for about a day, so no running image or open bundle is older than C0. A rollback of C then
        lands on C0, which still reads every saved plan.
   - **Designer (C):** a rotate handle above the selected item (a 44 px target that never pans or scrolls under a finger)
     snaps to 15°, Shift turns freely; `[` and `]` turn by 15°; a Rotation field takes whole degrees; each turn (a whole
     handle drag included) is one undo step. Walls, doors, bars and decor turn too. An item turned against a wall moves
     back inside. On the grid the corner snaps upright, the centre at an angle. A layout gets `schemaVersion: 2` when an
     angle is first set; a plan never turned stays version 1.
   - **Geometry (C):** overlaps are tested at the items' angles (separating axes); the room check, tap targets (44 px
     around the turned table's bounds), the zoom's fit and keyboard focus panning use the rotated bounds.
   - **Drawing (C):** the table and its chairs turn; name, seats and state icons stay upright, sized from the turned
     table's bounds. Chairs are spread evenly by shape (round: around the circle from the top; square: the four sides,
     opposite ones first; long: both long sides first, the ends once those are full), one per seat while they fit at the
     least spacing. They hide at compact detail (under 56 px), as the rest of the detail does. On Service and Host they
     take the state's colour, softly; Host fills as many as a seated party. Service knows no party size for a till order,
     so it fills none.
   - **Hint (C):** the designer names tables whose chairs touch another table or its chairs, or cross a wall. It is
     soft: it never blocks saving or publishing.
8. **Permissions**: viewing a plan needs `pos.tables.read` (on Service `pos.orders.read`); saving, restoring and publishing
   need `pos.tables.edit`, and publishing new tables also `pos.tables.create`, at the area's location.
9. **Audit**: `pos.floor_plan.saved`, `pos.floor_plan.restored`, `pos.floor_plan.published`, with the area, the version
   number and counts (no free text).
10. **Two people editing**: a save or restore names the version it is based on. If a newer one exists it answers
    `409 pos.floor_plan_changed`. Writes lock the area's row.
11. **Service shows the live plan** at every width, with a Plan / List switch kept in the page address. A table that left
    the area or is out of service disappears from the plan; one of the area that is not on it is listed below. Areas
    without a live plan show the list.
    **Amended 2026-12-08 (phones):** waiters take orders on phones, so phones show the plan too, and phones, tablets and
    desktops draw it through one component (`ZoomablePlan`):
    - It starts with the whole room in view (fit). Pinch, Ctrl + wheel, the + / − / fit buttons and a double tap on empty
      floor zoom, from fit up to the zoom at which the smallest table is about 96 px (between 2× and 6×). The viewport is at
      most 70 % of the window high. A rotated phone or resized window recomputes fit: it stays at fit if nobody zoomed,
      otherwise it keeps the middle point.
    - Page scroll comes first: at fit one finger scrolls the page (`touch-action: pan-y`) and two fingers pinch the plan;
      zoomed in, one finger moves the plan. A pointer that moved more than 8 px is a drag and opens no table. A tap on a
      table opens its order at once (no double-tap delay on tables).
    - Every table is a tap target of at least 44 px, cut back at the midline where it would reach a neighbour; the drawn
      table keeps its size.
    - Under 56 px on screen a table shows its name, its state's colour and the ready bell; larger, also minutes, bill and
      next booking.
    - Zoom is per area and not kept in the address; a newly published version starts again at fit.

    **Amended 2026-12-16 (close-up on phones):** with the whole room in view, tables on a phone were too small to read.
    Below 640 px Service shows one area at a time and starts cropped to its drawn tables, zoomed in until the smallest is
    56 px (within the same zoom limits), from the top left corner. The plan takes what is left of the screen (40 to 70 %
    of the window). While its whole height is in view, one finger scrolls the page up and down and moves the plan
    sideways; otherwise it moves the plan. One button replaces + / − / fit: all tables, or back to the close-up. Free
    tables are outlined and open ones filled in their own colour. Tablets, desktops and the host map are unchanged.

    **Amended 2026-12-09 (host map):** `/host` shows the same live plans through the same `ZoomablePlan`, each table in
    its booking state ([reservations](../modules/reservations.md) → Host map). Host holds no pos order key, so the plans
    come from `GET /reservations/floor/plans` on `reservations.bookings.read`, through pos's read port
    (`PosFloorReader.livePlans`): layout only, never order data. pos still knows nothing of bookings.

12. **Tables are set up in the plan (D1, amended 2026-12-11, layout schema version 3).** The designer becomes the main
    place to set up tables ([ADR 0103](0103-product-principle-dynamic-by-default.md): edit in place, presets that can be
    adjusted, duplicated and bulk-edited). The Tables page keeps working and links to each area's plan.
    - **Where each field lives:** position, size, angle and **seats per side** are plan data, versioned with the plan.
      Name, shape and seats live on the table (`dining_tables`, pos); the covers range (min, max) and the booking mode
      (online and staff, staff only, walk-ins only) live on the table's booking rule (`reservation_table_rules`,
      reservations). A draft changes none of them: a plan table may carry `update` (the changed fields, with the values
      the draft started from) next to `create`, and publishing applies both in one transaction.
    - **Seats per side** (`seatSides`): absent means Auto; otherwise a count for top, right, bottom and left, in the
      table's own frame (they turn with it). Round tables have none. **One capacity rule:** with fixed sides the seats
      are the sum of the side counts, which the designer keeps in sync and the api checks where the layout carries both.
      The covers' max defaults to the seats; a max above the seats is allowed, with a warning.
    - **Schema version 3:** `seatSides`, `update` and the booking fields of `create` need `schemaVersion: 3`. Versions 1
      and 2 still load as before. Layouts are still stored and served as sent.
    - **Smart chairs (drawing only):** in Auto, the long sides take seats first (for 2 seats, one each on opposite long
      sides; a square's long sides are top and bottom) at a comfortable spacing, then the ends, then tighter spacing.
      A side gets no chairs where its chair strip, plus an 8-unit gap, meets another table, a wall or bar piece, or the
      room's edge, tested at the items' angles. In Auto the seats move to the free sides; with fixed counts those
      chairs are not drawn and the designer says so. Round tables lose the chairs facing a blocked side. Chairs are
      lighter (thin outline, muted fill), and compact detail still shows only the number and seats.
    - **Release order (reader first, as C0):** production and open tablets would refuse version 3, so:
      1. **D1-0, reader and smart chairs:** every parser accepts version 3; chairs follow `seatSides` and hide on
         touching sides; host party fit uses the covers range. Nothing writes version 3. **C and D1-0 go `development`
         → `main` together** once D1-0 is checked on dev; a rollback lands on C0, and no version 3 plan exists yet.
      2. **D1, the writer** (table panel, presets, bulk tools, archiving at publish) follows about a day later.
    - **Publishing (D1):** pos calls the hooks other modules register on its public `TableHooks` port (reservations
      registers its own; pos imports nothing of theirs), inside the publish transaction:
      - booking rules are applied by reservations, which checks `reservations.setup.edit` and audits them;
      - tables taken off the plan may be archived (never deleted). Publishing locks those tables' rows (`FOR UPDATE`);
        a booking takes a shared lock on its tables through pos's read port (`FOR KEY SHARE`, active tables only) before
        it checks availability. So a booking being made either commits first and blocks the archive, or waits and then
        finds the table archived and refuses it. Blocked, with `409 pos.table_in_use` naming the table and the reason, by an open order (pos) or a future
        booking (reservations). A combination that includes an archived table is listed in the publish dialog and
        archived in the same transaction: no live combination points at an archived table;
      - renaming a table with an open order or a booking today is allowed; the dialog warns;
      - when a field the draft changed was also changed elsewhere (the Tables page) since the draft started, the dialog
        shows both values and the user chooses; nothing is overwritten silently. Swapped names are renamed through
        temporary names, as names are unique among a location's active tables.
    - **Party fit (host, D1-0):** a table fits a party when min ≤ party ≤ max (max absent: the seats), it is not
      walk-ins only, and it is free for the turn; the best are those with the smallest such capacity. The availability
      engine already reads the rule this way.
    - **Presets** (2-top, square 4-top, long 4-top, 6-top, round 8, booth, high-top) are code defaults in
      `packages/shared`; a restaurant adjusts the tables they create. Editable presets would be a location setting
      (ADR 0010), added when restaurants ask.
    - **Next (D2):** pick combinations (min and max party) on the plan and use them in host party fit; then server
      sections.

## Consequences

- Expand-only migration: two new tables. A rollback needs nothing.
- The tables page's "All" tab is a grid once its location has a live plan (several rooms can't share one canvas).
- Not in version one: multi-floor plans, live multi-user editing, 3D, background images, the host screen.

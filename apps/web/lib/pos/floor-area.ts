/**
 * The area a phone's Service page shows, in the address (docs/modules/pos.md → Phones), so the way back from a table
 * leads to its area. Empty: the tables without an area.
 */
export const FLOOR_AREA_PARAM = 'area';

export const floorHref = (area: string | null): string =>
  `/service?${new URLSearchParams({ [FLOOR_AREA_PARAM]: area ?? '' }).toString()}`;

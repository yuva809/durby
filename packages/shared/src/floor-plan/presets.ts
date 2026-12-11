import type { TableShape } from '../api/pos-tables';
import type { TableBookingMode } from '../api/reservations';
import type { SeatSides } from './layout';

/**
 * Table presets of the designer (docs/modules/pos.md → D1, ADR 0073 decision 12): code defaults that only fill in a new
 * table, which can then be changed like any other. Sizes in plan units (the room's longer side is 1000).
 */
export const TABLE_PRESET_KEYS = [
  'two',
  'squareFour',
  'longFour',
  'six',
  'roundEight',
  'booth',
  'highTop',
] as const;
export type TablePresetKey = (typeof TABLE_PRESET_KEYS)[number];

export interface TablePreset {
  shape: TableShape;
  seats: number;
  width: number;
  height: number;
  /** Absent: Auto. */
  seatSides?: SeatSides;
  /** Absent: the rule's default (online and staff). */
  bookingMode?: TableBookingMode;
}

export const TABLE_PRESETS: Readonly<Record<TablePresetKey, TablePreset>> = {
  two: { shape: 'square', seats: 2, width: 70, height: 70 },
  squareFour: { shape: 'square', seats: 4, width: 90, height: 90 },
  longFour: { shape: 'long', seats: 4, width: 120, height: 70 },
  six: { shape: 'long', seats: 6, width: 160, height: 80 },
  roundEight: { shape: 'round', seats: 8, width: 130, height: 130 },
  // Benches on the long sides, none at the ends.
  booth: {
    shape: 'long',
    seats: 4,
    width: 130,
    height: 80,
    seatSides: { top: 2, right: 0, bottom: 2, left: 0 },
  },
  highTop: { shape: 'round', seats: 4, width: 70, height: 70, bookingMode: 'walk_in_only' },
};

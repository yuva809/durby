import { z } from 'zod';
import { MAX_PARTY_SIZE } from '../reservation-settings';
import { isLocalDate, isLocalTime } from '../time/zoned';
import { BOOKING_CHANNELS, guestEmail } from './reservations';

/**
 * Bookings from another system's file (docs/modules/reservations.md → Import, ADR 0109). The browser reads the file
 * and sends clean rows in small batches; each batch is one transaction, and every row gets its own answer.
 */

/** Rows in one call: few enough for one short transaction. */
export const BOOKING_IMPORT_BATCH = 10;
/** Rows in one file. */
export const BOOKING_IMPORT_MAX_ROWS = 2000;
export const BOOKING_IMPORT_NAME_MAX = 100;
export const BOOKING_IMPORT_NOTE_MAX = 500;
export const BOOKING_IMPORT_REF_MAX = 60;

export const bookingImportRowSchema = z.strictObject({
  /** The row's number in the file, given back in the answer. */
  row: z.int().min(1),
  /** The wall clock at the restaurant. */
  date: z.string().refine(isLocalDate, { message: 'Expected a date YYYY-MM-DD' }),
  time: z.string().refine(isLocalTime, { message: 'Expected a time HH:MM' }),
  partySize: z.int().min(1).max(MAX_PARTY_SIZE),
  name: z.string().trim().min(1).max(BOOKING_IMPORT_NAME_MAX),
  /** The other system's confirmation number. */
  ref: z.string().trim().min(1).max(BOOKING_IMPORT_REF_MAX).optional(),
  /** As written there; one that can't be read is left out, the booking is still made. */
  phone: z.string().trim().min(1).max(40).optional(),
  email: guestEmail.optional(),
  note: z.string().trim().min(1).max(BOOKING_IMPORT_NOTE_MAX).optional(),
});

export const importBookingsRequestSchema = z.strictObject({
  locationId: z.uuid(),
  channel: z.enum(BOOKING_CHANNELS),
  /** Off: no reminder email, the other system may send its own. */
  sendReminders: z.boolean(),
  rows: z.array(bookingImportRowSchema).min(1).max(BOOKING_IMPORT_BATCH),
});

export const BOOKING_IMPORT_OUTCOMES = [
  'created',
  /** Imported before. */
  'exists',
  /** Imported before, but time or party size are no longer the same. Nothing is changed. */
  'differs',
  /** Not needed: in the past. */
  'skipped',
  'failed',
] as const;

export const BOOKING_IMPORT_REASONS = [
  'past',
  /** No table free for this party at this time. */
  'no_table',
  /** No table or combination takes this many guests. */
  'party_size',
  /** The clock skips this time (spring forward). */
  'time',
] as const;

export const bookingImportResultSchema = z.object({
  row: z.int(),
  outcome: z.enum(BOOKING_IMPORT_OUTCOMES),
  reason: z.enum(BOOKING_IMPORT_REASONS).nullable(),
  /** Durby's booking number: created, exists and differs. */
  number: z.string().nullable(),
  /** The phone number couldn't be read and was left out. */
  phoneLeftOut: z.boolean(),
});

export const importBookingsResponseSchema = z.object({ data: z.array(bookingImportResultSchema) });

export type BookingImportRow = z.infer<typeof bookingImportRowSchema>;
export type ImportBookingsRequest = z.infer<typeof importBookingsRequestSchema>;
export type BookingImportResult = z.infer<typeof bookingImportResultSchema>;
export type BookingImportReason = (typeof BOOKING_IMPORT_REASONS)[number];
export type ImportBookingsResponse = z.infer<typeof importBookingsResponseSchema>;

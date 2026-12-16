import { z } from 'zod';
import { additiveList, allergenList } from './catalog';

/** Sold out (86) per location (docs/modules/catalog.md → Sold out, ADR 0049 §4, ADR 0097). */

export const availabilityQuerySchema = z.object({ locationId: z.uuid() });

export const setAvailabilityRequestSchema = z.strictObject({
  locationId: z.uuid(),
  productId: z.uuid(),
  /** true: sold out until the next business day; false: on the menu again. */
  soldOut: z.boolean(),
});

/** What kitchen, bar and waiters need to answer "is there any, and what is in it?". No prices. */
export const availabilityItemSchema = z.object({
  productId: z.uuid(),
  name: z.string(),
  menuNumber: z.string().nullable(),
  categoryName: z.string(),
  soldOut: z.boolean(),
  allergens: allergenList,
  additives: additiveList,
  allergensChecked: z.boolean(),
});

export const availabilityResponseSchema = z.object({ data: z.array(availabilityItemSchema) });
export const setAvailabilityResponseSchema = z.object({
  productId: z.uuid(),
  soldOut: z.boolean(),
});

export type AvailabilityQuery = z.infer<typeof availabilityQuerySchema>;
export type AvailabilityItem = z.infer<typeof availabilityItemSchema>;
export type AvailabilityResponse = z.infer<typeof availabilityResponseSchema>;
export type SetAvailabilityRequest = z.infer<typeof setAvailabilityRequestSchema>;
export type SetAvailabilityResponse = z.infer<typeof setAvailabilityResponseSchema>;

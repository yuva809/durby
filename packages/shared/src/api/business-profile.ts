import { z } from 'zod';
import {
  bicSchema,
  BUSINESS_TEXT_MAX_LENGTH,
  businessCountrySchema,
  ibanSchema,
  vatIdSchema,
} from '../business-ids';

/** /api/v1/organization/business-profile (docs/modules/billing.md, ADR 0101): what invoices say about the seller. */

const line = z.string().trim().min(1).max(BUSINESS_TEXT_MAX_LENGTH).nullable();

export const updateBusinessProfileRequestSchema = z
  .strictObject({
    legalName: line,
    street: line,
    postalCode: line,
    city: line,
    country: businessCountrySchema,
    vatId: vatIdSchema.nullable(),
    taxNumber: line,
    /** E.g. "Amtsgericht München, HRB 12345". */
    register: line,
    directors: line,
    email: z.email().max(254).nullable(),
    phone: line,
    bankHolder: line,
    iban: ibanSchema.nullable(),
    bic: bicSchema.nullable(),
    /** §19 UStG: no VAT on its invoices. */
    smallBusiness: z.boolean(),
  })
  .partial();

const stored = z.string().nullable();

export const businessProfileSchema = z.object({
  legalName: stored,
  street: stored,
  postalCode: stored,
  city: stored,
  country: z.string(),
  vatId: stored,
  taxNumber: stored,
  register: stored,
  directors: stored,
  email: stored,
  phone: stored,
  bankHolder: stored,
  iban: stored,
  bic: stored,
  smallBusiness: z.boolean(),
});

export type BusinessProfile = z.infer<typeof businessProfileSchema>;
export type UpdateBusinessProfileRequest = z.infer<typeof updateBusinessProfileRequestSchema>;

export const EMPTY_BUSINESS_PROFILE: BusinessProfile = {
  legalName: null,
  street: null,
  postalCode: null,
  city: null,
  country: 'DE',
  vatId: null,
  taxNumber: null,
  register: null,
  directors: null,
  email: null,
  phone: null,
  bankHolder: null,
  iban: null,
  bic: null,
  smallBusiness: false,
};

/** `taxId`: a VAT ID or a tax number, either will do (§14 (4) UStG). */
export type MissingBusinessDetail = 'legalName' | 'street' | 'postalCode' | 'city' | 'taxId';

/** What an invoice can't be written without. */
export function missingBusinessDetails(profile: BusinessProfile): MissingBusinessDetail[] {
  const missing: MissingBusinessDetail[] = [];
  for (const key of ['legalName', 'street', 'postalCode', 'city'] as const)
    if (!profile[key]) missing.push(key);
  if (!profile.vatId && !profile.taxNumber) missing.push('taxId');
  return missing;
}

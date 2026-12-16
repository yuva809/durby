import { describe, expect, it } from 'vitest';
import {
  createBillingCustomerRequestSchema,
  EMPTY_BUSINESS_PROFILE,
  ibanSchema,
  isIban,
  isVatId,
  missingBusinessDetails,
  updateBusinessProfileRequestSchema,
  vatIdSchema,
} from './index';

describe('VAT IDs', () => {
  it.each(['DE136695976', 'ATU12345678', 'FRXX123456789', 'NL123456789B01', 'CHE123456789'])(
    'accepts %s',
    (id) => expect(isVatId(id)).toBe(true),
  );
  it.each(['DE136695977', 'DE13669597', 'AT12345678', '136695976', 'D1', ''])(
    'refuses "%s"',
    (id) => expect(isVatId(id)).toBe(false),
  );
  it('tidies what was typed', () => {
    expect(vatIdSchema.parse(' de 136.695-976 ')).toBe('DE136695976');
  });
});

describe('IBANs', () => {
  it.each(['DE89370400440532013000', 'GB82WEST12345698765432', 'AT611904300234573201'])(
    'accepts %s',
    (iban) => expect(isIban(iban)).toBe(true),
  );
  it.each(['DE89370400440532013001', 'DE8937040044053201300', 'DE', ''])('refuses "%s"', (iban) =>
    expect(isIban(iban)).toBe(false),
  );
  it('tidies what was typed', () => {
    expect(ibanSchema.parse('de89 3704 0044 0532 0130 00')).toBe('DE89370400440532013000');
  });
});

describe('business details', () => {
  it('knows what is missing; a tax number does instead of a VAT ID', () => {
    expect(missingBusinessDetails(EMPTY_BUSINESS_PROFILE)).toEqual([
      'legalName',
      'street',
      'postalCode',
      'city',
      'taxId',
    ]);
    expect(
      missingBusinessDetails({
        ...EMPTY_BUSINESS_PROFILE,
        legalName: 'A',
        street: 'B 1',
        postalCode: '80331',
        city: 'C',
        taxNumber: '143/123/12345',
      }),
    ).toEqual([]);
  });

  it('refuses unknown fields and countries', () => {
    expect(updateBusinessProfileRequestSchema.safeParse({ country: 'XX' }).success).toBe(false);
    expect(updateBusinessProfileRequestSchema.safeParse({ tenantId: 'x' }).success).toBe(false);
  });
});

it('a customer pays within 14 days in Germany unless it says otherwise', () => {
  const body = { name: 'A GmbH', street: 'B 1', postalCode: '80331', city: 'München' };
  expect(createBillingCustomerRequestSchema.parse(body)).toMatchObject({
    country: 'DE',
    paymentDays: 14,
  });
  expect(createBillingCustomerRequestSchema.safeParse({ ...body, paymentDays: 366 }).success).toBe(
    false,
  );
});

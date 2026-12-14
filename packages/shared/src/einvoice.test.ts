import { describe, expect, it } from 'vitest';
import { type EinvoiceCheck, missingEinvoiceDetails } from './einvoice';

const full: EinvoiceCheck = {
  format: 'xrechnung',
  smallBusiness: false,
  seller: { email: 'a@b.de', phone: '0221 1', iban: 'DE89370400440532013000' },
  customer: { email: 'c@d.de', buyerReference: '991-01234-56' },
  taxRates: ['19.00', '7.00'],
  note: null,
};

describe('missingEinvoiceDetails', () => {
  it('names nothing when all is there', () => {
    expect(missingEinvoiceDetails(full)).toEqual([]);
  });

  it('XRechnung needs ways to reach both sides and the IBAN; ZUGFeRD not', () => {
    const empty = {
      ...full,
      seller: { email: null, phone: null, iban: null },
      customer: { email: null, buyerReference: null },
    };
    expect(missingEinvoiceDetails(empty)).toEqual([
      'sellerEmail',
      'sellerPhone',
      'sellerIban',
      'customerEmail',
      'buyerReference',
    ]);
    expect(missingEinvoiceDetails({ ...empty, format: 'zugferd' })).toEqual([]);
  });

  it('0 % needs a reason in the note, unless §19 UStG', () => {
    const zero = { ...full, format: 'zugferd' as const, taxRates: ['0.00'] };
    expect(missingEinvoiceDetails(zero)).toEqual(['zeroRateReason']);
    expect(missingEinvoiceDetails({ ...zero, note: '  ' })).toEqual(['zeroRateReason']);
    expect(missingEinvoiceDetails({ ...zero, note: 'Steuerfrei nach § 4 Nr. 14 UStG' })).toEqual(
      [],
    );
    expect(missingEinvoiceDetails({ ...zero, smallBusiness: true })).toEqual([]);
  });
});

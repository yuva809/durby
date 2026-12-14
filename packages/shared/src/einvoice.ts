/** E-invoices (docs/modules/billing.md → E-invoices, ADR 0103). */

/** `zugferd`: the PDF carries the data. `xrechnung`: for public bodies, an XML file besides. */
export const EINVOICE_FORMATS = ['zugferd', 'xrechnung'] as const;
export type EinvoiceFormat = (typeof EINVOICE_FORMATS)[number];

/** What an e-invoice can't be issued without (`billing.invoice_incomplete`, details.missing). */
export const EINVOICE_MISSING = [
  'zeroRateReason',
  'sellerEmail',
  'sellerPhone',
  'sellerIban',
  'customerEmail',
  'buyerReference',
] as const;
export type EinvoiceMissing = (typeof EINVOICE_MISSING)[number];

export interface EinvoiceCheck {
  format: EinvoiceFormat;
  smallBusiness: boolean;
  seller: { email: string | null; phone: string | null; iban: string | null };
  customer: { email: string | null; buyerReference: string | null };
  taxRates: readonly string[];
  note: string | null;
}

/** 0 % without §19 UStG needs its reason in the note; XRechnung needs ways to reach both sides and the IBAN. */
export function missingEinvoiceDetails(check: EinvoiceCheck): EinvoiceMissing[] {
  const missing: EinvoiceMissing[] = [];
  const zero = check.taxRates.some((rate) => Number(rate) === 0);
  if (zero && !check.smallBusiness && !check.note?.trim()) missing.push('zeroRateReason');
  if (check.format === 'xrechnung') {
    if (!check.seller.email) missing.push('sellerEmail');
    if (!check.seller.phone) missing.push('sellerPhone');
    if (!check.seller.iban) missing.push('sellerIban');
    if (!check.customer.email) missing.push('customerEmail');
    if (!check.customer.buyerReference) missing.push('buyerReference');
  }
  return missing;
}

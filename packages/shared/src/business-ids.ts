import { z } from 'zod';

/** Checks of the details on invoices (ADR 0101): they find typing mistakes, no register is asked. */

export const BUSINESS_TEXT_MAX_LENGTH = 200;

/** ISO 3166-1 alpha-2: the EU, its neighbours and a few more. */
// prettier-ignore
export const COUNTRY_CODES = [
  'DE', 'AT', 'CH', 'BE', 'BG', 'CY', 'CZ', 'DK', 'EE', 'ES', 'FI', 'FR', 'GB', 'GR', 'HR', 'HU', 'IE', 'IS', 'IT',
  'LI', 'LT', 'LU', 'LV', 'MC', 'MT', 'NL', 'NO', 'PL', 'PT', 'RO', 'RS', 'SE', 'SI', 'SK', 'SM', 'TR', 'UA', 'US',
  'CN', 'HK', 'IN', 'JP', 'KR', 'SG', 'TH', 'VN',
] as const;

export const businessCountrySchema = z.enum(COUNTRY_CODES);

/** Per EU country, what follows the two letters. Greece writes EL; XI is Northern Ireland. */
const EU_VAT: Readonly<Record<string, RegExp>> = {
  AT: /^U\d{8}$/,
  BE: /^[01]\d{9}$/,
  BG: /^\d{9,10}$/,
  CY: /^\d{8}[A-Z]$/,
  CZ: /^\d{8,10}$/,
  DE: /^\d{9}$/,
  DK: /^\d{8}$/,
  EE: /^\d{9}$/,
  EL: /^\d{9}$/,
  ES: /^[A-Z0-9]\d{7}[A-Z0-9]$/,
  FI: /^\d{8}$/,
  FR: /^[A-Z0-9]{2}\d{9}$/,
  HR: /^\d{11}$/,
  HU: /^\d{8}$/,
  IE: /^\d[A-Z0-9+*]\d{5}[A-Z]{1,2}$/,
  IT: /^\d{11}$/,
  LT: /^(\d{9}|\d{12})$/,
  LU: /^\d{8}$/,
  LV: /^\d{11}$/,
  MT: /^\d{8}$/,
  NL: /^\d{9}B\d{2}$/,
  PL: /^\d{10}$/,
  PT: /^\d{9}$/,
  RO: /^\d{2,10}$/,
  SE: /^\d{12}$/,
  SI: /^\d{8}$/,
  SK: /^\d{10}$/,
  XI: /^(\d{9}|\d{12}|GD\d{3}|HA\d{3})$/,
};

/** The check digit of a German VAT ID (ISO 7064 MOD 11,10). */
function germanCheckDigit(digits: string): boolean {
  let product = 10;
  for (const digit of digits.slice(0, 8)) {
    const sum = (Number(digit) + product) % 10 || 10;
    product = (2 * sum) % 11;
  }
  return (11 - product) % 10 === Number(digits[8]);
}

/** A VAT ID without spaces, dots and dashes, in capitals. */
export function isVatId(vatId: string): boolean {
  const prefix = vatId.slice(0, 2);
  const rest = vatId.slice(2);
  if (!/^[A-Z]{2}$/.test(prefix)) return false;
  const eu = EU_VAT[prefix];
  if (!eu) return /^[A-Z0-9]{2,15}$/.test(rest);
  return eu.test(rest) && (prefix !== 'DE' || germanCheckDigit(rest));
}

/** An IBAN without spaces, in capitals: its shape and its checksum (ISO 13616). */
export function isIban(iban: string): boolean {
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
  if (iban.startsWith('DE') && !/^DE\d{20}$/.test(iban)) return false;
  let remainder = 0;
  for (const char of iban.slice(4) + iban.slice(0, 4)) {
    for (const digit of String(parseInt(char, 36))) {
      remainder = (remainder * 10 + Number(digit)) % 97;
    }
  }
  return remainder === 1;
}

const compact = (pattern: RegExp) =>
  z
    .string()
    .max(60)
    .transform((value) => value.replace(pattern, '').toUpperCase());

export const vatIdSchema = compact(/[\s.-]/g).refine(isVatId);
export const ibanSchema = compact(/\s/g).refine(isIban);
export const bicSchema = compact(/\s/g).refine((bic) =>
  /^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(bic),
);

import Decimal from 'decimal.js';

/** Sums of invoices (docs/modules/billing.md → Sums, ADR 0102): the api stores them, the editor previews the same. */

export interface InvoiceAmountLine {
  quantity: string;
  /** Net. */
  unitPrice: string;
  taxRate: string;
}

export interface InvoiceVat {
  taxRate: string;
  net: string;
  vat: string;
}

export interface InvoiceSums {
  /** Per line, in the given order. */
  lineNets: string[];
  net: string;
  vat: string;
  gross: string;
  byRate: InvoiceVat[];
}

const cents = (value: Decimal) => value.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

/** Quantity × net price, rounded to cents. */
export const invoiceLineNet = (line: Pick<InvoiceAmountLine, 'quantity' | 'unitPrice'>): string =>
  cents(new Decimal(line.quantity).times(line.unitPrice)).toFixed(2);

/** VAT on `net` at `taxRate` percent, rounded to cents. */
export const vatOf = (net: string, taxRate: string): string =>
  cents(new Decimal(net).times(taxRate).dividedBy(100)).toFixed(2);

/** Lines are rounded one by one; VAT once per rate on their sum (EN 16931). Highest rate first. */
export function sumInvoice(lines: readonly InvoiceAmountLine[]): InvoiceSums {
  const lineNets = lines.map(invoiceLineNet);
  const nets = new Map<string, Decimal>();
  lines.forEach((line, i) => {
    const rate = new Decimal(line.taxRate).toFixed(2);
    nets.set(rate, (nets.get(rate) ?? new Decimal(0)).plus(lineNets[i]!));
  });
  return {
    lineNets,
    ...totalsOf(
      [...nets].map(([taxRate, net]) => ({
        taxRate,
        net: net.toFixed(2),
        vat: vatOf(net.toFixed(2), taxRate),
      })),
    ),
  };
}

/** Totals over the amounts per rate. */
export function totalsOf(rates: readonly InvoiceVat[]): Omit<InvoiceSums, 'lineNets'> {
  const byRate = [...rates].sort((a, b) => new Decimal(b.taxRate).comparedTo(a.taxRate));
  const net = byRate.reduce((sum, r) => sum.plus(r.net), new Decimal(0));
  const vat = byRate.reduce((sum, r) => sum.plus(r.vat), new Decimal(0));
  return {
    byRate,
    net: net.toFixed(2),
    vat: vat.toFixed(2),
    gross: net.plus(vat).toFixed(2),
  };
}

/** A line of an issued invoice and what earlier credit notes took of it. */
export interface CreditableLine extends InvoiceAmountLine {
  id: string;
  net: string;
  creditedQuantity: string;
  creditedNet: string;
}

export interface CreditSums extends Omit<InvoiceSums, 'lineNets'> {
  lines: { lineId: string; quantity: string; net: string }[];
}

/**
 * What a credit note over `wanted` (line id → quantity; null: everything left) amounts to. Null when it takes more
 * than is left, names an unknown line, or nothing. The last credit of a line or a rate takes exactly the rest, so
 * the parts never add up to a cent more or less than the invoice.
 */
export function sumCredit(
  invoice: { lines: readonly CreditableLine[]; byRate: readonly InvoiceVat[] },
  creditedVat: ReadonlyMap<string, string>,
  wanted: ReadonlyMap<string, string> | null,
): CreditSums | null {
  const byId = new Map(invoice.lines.map((line) => [line.id, line]));
  if (wanted && [...wanted.keys()].some((id) => !byId.has(id))) return null;
  const lines: CreditSums['lines'] = [];
  const nets = new Map<string, Decimal>();
  for (const line of invoice.lines) {
    const left = new Decimal(line.quantity).minus(line.creditedQuantity);
    const quantity = wanted ? new Decimal(wanted.get(line.id) ?? 0) : left;
    if (quantity.isZero()) continue;
    if (quantity.isNegative() || quantity.greaterThan(left)) return null;
    const netLeft = new Decimal(line.net).minus(line.creditedNet);
    const net = quantity.equals(left)
      ? netLeft
      : Decimal.min(
          invoiceLineNet({ quantity: quantity.toString(), unitPrice: line.unitPrice }),
          netLeft,
        );
    lines.push({ lineId: line.id, quantity: quantity.toFixed(3), net: net.toFixed(2) });
    const rate = new Decimal(line.taxRate).toFixed(2);
    nets.set(rate, (nets.get(rate) ?? new Decimal(0)).plus(net));
  }
  if (lines.length === 0) return null;
  const rates = [...nets].map(([taxRate, net]): InvoiceVat => {
    const whole = invoice.byRate.find((r) => r.taxRate === taxRate);
    const vatLeft = new Decimal(whole?.vat ?? 0).minus(creditedVat.get(taxRate) ?? 0);
    const credited = invoice.lines
      .filter((line) => new Decimal(line.taxRate).equals(taxRate))
      .reduce((sum, line) => sum.plus(line.creditedNet), new Decimal(0));
    const last = net.plus(credited).equals(whole?.net ?? 0);
    const vat = last ? vatLeft : Decimal.min(vatOf(net.toFixed(2), taxRate), vatLeft);
    return { taxRate, net: net.toFixed(2), vat: vat.toFixed(2) };
  });
  return { lines, ...totalsOf(rates) };
}

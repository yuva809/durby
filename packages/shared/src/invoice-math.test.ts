import { describe, expect, it } from 'vitest';
import { type CreditableLine, sumCredit, sumInvoice } from './invoice-math';

const line = (quantity: string, unitPrice: string, taxRate: string) => ({
  quantity,
  unitPrice,
  taxRate,
});

describe('sumInvoice', () => {
  it('rounds each line, and VAT once per rate', () => {
    expect(
      sumInvoice([
        line('3', '0.33', '7.00'),
        line('1.5', '9.99', '19.00'),
        line('1', '0.02', '7.00'),
      ]),
    ).toEqual({
      lineNets: ['0.99', '14.99', '0.02'],
      byRate: [
        { taxRate: '19.00', net: '14.99', vat: '2.85' },
        { taxRate: '7.00', net: '1.01', vat: '0.07' },
      ],
      net: '16.00',
      vat: '2.92',
      gross: '18.92',
    });
  });

  it('has no VAT at 0 %, and no float errors', () => {
    expect(sumInvoice([line('3', '0.10', '0.00')])).toMatchObject({ vat: '0.00', gross: '0.30' });
    expect(sumInvoice([])).toEqual({
      lineNets: [],
      byRate: [],
      net: '0.00',
      vat: '0.00',
      gross: '0.00',
    });
  });
});

describe('sumCredit', () => {
  /** An invoice, credited step by step. */
  function invoice(...lines: ReturnType<typeof line>[]) {
    const sums = sumInvoice(lines);
    const open: CreditableLine[] = lines.map((l, i) => ({
      ...l,
      id: String(i),
      net: sums.lineNets[i]!,
      creditedQuantity: '0',
      creditedNet: '0',
    }));
    const vat = new Map<string, string>();
    let gross = 0;
    const credit = (wanted: Record<string, string> | null) => {
      const result = sumCredit(
        { lines: open, byRate: sums.byRate },
        vat,
        wanted && new Map(Object.entries(wanted)),
      );
      if (!result) return null;
      for (const l of result.lines) {
        const target = open.find((o) => o.id === l.lineId)!;
        target.creditedQuantity = String(Number(target.creditedQuantity) + Number(l.quantity));
        target.creditedNet = (Number(target.creditedNet) + Number(l.net)).toFixed(2);
      }
      for (const r of result.byRate)
        vat.set(r.taxRate, (Number(vat.get(r.taxRate) ?? 0) + Number(r.vat)).toFixed(2));
      gross += Math.round(Number(result.gross) * 100);
      return result;
    };
    return { sums, credit, credited: () => (gross / 100).toFixed(2) };
  }

  it('takes everything at once', () => {
    const { sums, credit } = invoice(line('2', '10', '19.00'), line('1', '5', '7.00'));
    expect(credit(null)).toMatchObject({ net: sums.net, vat: sums.vat, gross: sums.gross });
    expect(credit(null)).toBeNull();
  });

  it('in parts adds up to the invoice, to the cent', () => {
    const { sums, credit, credited } = invoice(
      line('3', '0.35', '19.00'),
      line('7', '0.07', '19.00'),
    );
    for (let i = 0; i < 3; i++) credit({ 0: '1' });
    for (let i = 0; i < 6; i++) credit({ 1: '1' });
    credit(null);
    expect(credited()).toBe(sums.gross);
    const thirds = invoice(line('1', '10.00', '7.00'));
    for (const q of ['0.333', '0.333', '0.334']) expect(thirds.credit({ 0: q })).not.toBeNull();
    expect(thirds.credited()).toBe(thirds.sums.gross);
  });

  it('refuses more than is left, unknown lines and nothing', () => {
    const { credit } = invoice(line('2', '10', '19.00'));
    expect(credit({ 0: '3' })).toBeNull();
    expect(credit({ 9: '1' })).toBeNull();
    expect(credit({})).toBeNull();
    expect(credit({ 0: '1.5' })).not.toBeNull();
    expect(credit({ 0: '0.501' })).toBeNull();
  });
});

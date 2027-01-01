import { describe, expect, it } from 'vitest';
import { readDate, readLots, stripDates } from './invoice-dates';
import { parseInvoice } from './invoice-pdf';

describe('readDate', () => {
  it('reads European, ISO and month-only dates as printed', () => {
    expect(readDate('22.08.2027')).toBe('2027-08-22');
    expect(readDate('8-3-2028')).toBe('2028-03-08');
    expect(readDate('05/06/27')).toBe('2027-06-05');
    expect(readDate('2027-03-31')).toBe('2027-03-31');
    // Good until the end of the month.
    expect(readDate('02/2028')).toBe('2028-02-29');
  });

  it('takes no impossible date', () => {
    expect(readDate('31.02.2027')).toBeNull();
    expect(readDate('12.25.2027')).toBeNull();
    expect(readDate('00.01.2027')).toBeNull();
  });
});

describe('readLots', () => {
  it('reads the labels suppliers print', () => {
    for (const row of [
      'MHD 31.03.2027',
      'MHD: 31.03.2027',
      'Mindestens haltbar bis 31.03.2027',
      'Best before date: 31-03-2027',
      'BBD 31/03/2027',
      'EXP. 31.03.2027',
      'Expiry date 2027-03-31',
      'THT 31-03-2027',
      'L/Data: 31.03.2027',
      'Scadenza 31/03/2027',
      'DDM: 31/03/2027',
    ]) {
      expect(readLots(row).lots, row).toEqual([{ lotNumber: null, expiresOn: '2027-03-31' }]);
    }
  });

  it('pairs each date with the batch number before it', () => {
    expect(
      readLots('Cod.Int.: 185643 L/Data: 20.03.2027 Cod.Int.: - 196126 L/Data: 23.02.2027').lots,
    ).toEqual([
      { lotNumber: '185643', expiresOn: '2027-03-20' },
      { lotNumber: '196126', expiresOn: '2027-02-23' },
    ]);
    expect(readLots('Charge: L2207A MHD 31.03.2027').lots).toEqual([
      { lotNumber: 'L2207A', expiresOn: '2027-03-31' },
    ]);
    expect(readLots('Cod.Int.: 176932 Cal. 100 PP L/Data: 01.06.2027').lots).toEqual([
      { lotNumber: '176932', expiresOn: '2027-06-01' },
    ]);
  });

  it('takes no other date, and says when a labelled one is unreadable', () => {
    expect(readLots('DDT 0082184148 of 07.11.2026 PO of NO 1457208 of 05.11.2026')).toEqual({
      lots: [],
      unclear: false,
    });
    expect(readLots('Batch No')).toEqual({ lots: [], unclear: false });
    expect(readLots('EXPORT 31.03.2027').lots).toEqual([]);
    expect(readLots('MHD 31.02.2027')).toEqual({ lots: [], unclear: true });
  });

  it('takes labelled dates out of a row', () => {
    expect(stripDates('Basmati rice 5kg MHD 31.03.2027 10 12,50 125,00')).toBe(
      'Basmati rice 5kg 10 12,50 125,00',
    );
  });
});

describe('parseInvoice: best-before dates', () => {
  const HEAD = ['INVOICE', '10163527', '07.11.2026', '1 4'];

  it('gives each product the batches printed below it', () => {
    const { lines } = parseInvoice([
      ...HEAD,
      '10434 GOLDEN MORN 12x300GR NG CAR 4 12,000 0,000 48,000 2,51 120,48 41%',
      'Cod.Int.: 185643 L/Data: 20.03.2027 Cod.Int.: - 196126 L/Data: 23.02.2027',
      '_______',
      '10282 GOLDEN MORN 6*900G NG CAR 6 6,000 0,000 36,000 5,82 209,52 41%',
      'Cod.Int.: 195445 L/Data: 22.08.2027',
    ]);
    // How much of each batch came is not printed.
    expect(lines[0]!.lots).toEqual([
      { lotNumber: '196126', expiresOn: '2027-02-23', quantity: null },
      { lotNumber: '185643', expiresOn: '2027-03-20', quantity: null },
    ]);
    expect(lines[1]!.lots).toEqual([
      { lotNumber: '195445', expiresOn: '2027-08-22', quantity: '6' },
    ]);
  });

  it('finds the date after a page break, past the next page’s heading', () => {
    const { lines } = parseInvoice([
      ...HEAD,
      '7202 JUMBO POWDER AROMA 10x1KG ES CAR 1 10,000 0,000 10,000 4,81 48,10 41%',
      ...HEAD,
      '5 - BANK TRANSFER 30DAYS INV.DATE - 26.952,21 92477250',
      'Cod.Int.: 184316 L/Data: 31.05.2028',
      '7203 JUMBO POWDER CHICKEN 10x1KG ES CAR 5 10,000 0,000 50,000 4,81 240,50 41%',
    ]);
    expect(lines[0]!.lots).toEqual([
      { lotNumber: '184316', expiresOn: '2028-05-31', quantity: '1' },
    ]);
    expect(lines[1]!.lots).toBeUndefined();
  });

  it('adds free goods to their batch, and keeps different batches apart with their quantities', () => {
    const paid = '1593 MALTA BOTTLE 24x330ML GB CAR 5 24,000 0,000 120,000 1,04 124,80 41%';
    const free = '1593 MALTA BOTTLE 24x330ML GB CAR 1 24,000 0,000 24,000 0,00 0,00 41%';
    const same = parseInvoice([
      ...HEAD,
      paid,
      'Cod.Int.: 183822 L/Data: 12.05.2027',
      free,
      'Cod.Int.: 183822 L/Data: 12.05.2027',
    ]).lines;
    expect(same).toHaveLength(1);
    expect(same[0]!.lots).toEqual([
      { lotNumber: '183822', expiresOn: '2027-05-12', quantity: '6' },
    ]);
    const other = parseInvoice([
      ...HEAD,
      paid,
      'Cod.Int.: 183822 L/Data: 12.05.2027',
      free,
      'Cod.Int.: 190000 L/Data: 01.02.2027',
    ]).lines;
    expect(other[0]!.lots).toEqual([
      { lotNumber: '190000', expiresOn: '2027-02-01', quantity: '1' },
      { lotNumber: '183822', expiresOn: '2027-05-12', quantity: '5' },
    ]);
  });

  it('reads a date on the product’s own row, labelled or in a best-before column', () => {
    const labelled = parseInvoice([
      '1103-002 African Catfish 1 x 4kg MHD 31.03.2027 50,00 € 11,00 0% € 550,00',
    ]).lines[0]!;
    expect(labelled).toMatchObject({
      description: 'African Catfish 1 x 4kg',
      quantity: '50.00',
      checks: true,
      lots: [{ lotNumber: null, expiresOn: '2027-03-31', quantity: '50.00' }],
    });
    const column = parseInvoice([
      'Product ID Description Best before Qty Unit price VAT Total',
      '1103-002 African Catfish 1 x 4kg 31-03-2027 50,00 € 11,00 0% € 550,00',
    ]).lines[0]!;
    expect(column).toMatchObject({
      description: 'African Catfish 1 x 4kg',
      lots: [{ lotNumber: null, expiresOn: '2027-03-31', quantity: '50.00' }],
    });
  });

  it('leaves lines without a printed date as they were, and marks an unreadable one', () => {
    const [plain, unclear] = parseInvoice([
      '1103-002 African Catfish 1 x 4kg 50,00 € 11,00 0% € 550,00',
      'Batch No',
      '1971-002 Yellow Croakers 5 x 2kg 30,00 € 41,50 0% € 1.245,00',
      'MHD: 31.02.2027',
    ]).lines;
    expect(plain!.lots).toBeUndefined();
    expect(plain!.dateUnclear).toBeUndefined();
    expect(unclear!.dateUnclear).toBe(true);
  });
});

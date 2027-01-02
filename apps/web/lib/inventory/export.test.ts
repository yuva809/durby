import { createTranslator } from '@durby/i18n';
import type { ProductCategory, StockItem } from '@durby/shared';
import { describe, expect, it } from 'vitest';
import { toCsv } from '../csv';
import { csvRows, excelDateFormat, expiryTable, inventoryTable, pdfBlob, xlsxBlob } from './export';
import type { ItemRow } from './overview';

const t = createTranslator('en', {});
const id = (n: number) => `0190a000-0000-7000-8000-0000000001${String(n).padStart(2, '0')}`;

const RICE = { id: id(1), name: 'African Item', parentId: null } as ProductCategory;
const BASMATI = { id: id(2), name: 'Rice', parentId: id(1) } as ProductCategory;
const categories = [RICE, BASMATI];

function row(name: string, over: Partial<ItemRow> = {}, item: Partial<StockItem> = {}): ItemRow {
  return {
    item: { id: id(50), name, sku: null, unit: 'kg', categoryId: id(2), ...item } as StockItem,
    quantity: '12.500',
    value: '31.25',
    low: false,
    expiresOn: null,
    ...over,
  };
}

const ROWS = [
  row('Basmati rice', { expiresOn: '2027-02-23' }),
  row(
    'Crème fraîche',
    { quantity: '2.000', value: '5.10', low: true },
    { sku: 'CF-1', unit: 'pc', categoryId: null },
  ),
];

describe('inventoryTable', () => {
  it('has the columns of the page, values and a total for people who see prices', () => {
    const table = inventoryTable(ROWS, { t, prices: true, categories });
    expect(table.header).toEqual([
      'Item',
      'Article no.',
      'Category',
      'Unit',
      'Quantity',
      'Value',
      'Low stock',
      'Best before',
    ]);
    expect(table.rows[0]!.map((c) => c.text)).toEqual([
      'Basmati rice',
      '',
      'African Item › Rice',
      t('inventory.units.kg'),
      '12.5',
      '31.25',
      '',
      '2027-02-23',
    ]);
    expect(table.rows[1]![6]!.text).toBe('Yes');
    // Numbers stay numbers for Excel: quantity with up to 3 decimals, value with 2.
    expect(table.rows[0]![4]).toMatchObject({ number: '12.500', decimals: 3 });
    expect(table.rows[0]![5]).toMatchObject({ number: '31.25', decimals: 2, money: true });
    expect(table.total).toBe('36.35');
  });

  it('leaves out value and total without prices (ADR 0060)', () => {
    const table = inventoryTable(ROWS, { t, prices: false, categories });
    expect(table.header).not.toContain('Value');
    expect(table.rows[0]).toHaveLength(7);
    expect(table.total).toBeNull();
  });

  it('gives CSV the same text as before', () => {
    const table = inventoryTable(ROWS, { t, prices: true, categories });
    const csv = toCsv(table.header, csvRows(table));
    expect(csv).toContain('Basmati rice,,African Item › Rice,');
    expect(csv).toContain('Crème fraîche,CF-1,,');
  });
});

describe('expiryTable', () => {
  const lot = {
    id: id(60),
    warehouseId: id(61),
    warehouseName: 'Lager',
    itemId: id(50),
    itemName: 'Golden Morn',
    unit: 'box' as const,
    lotNumber: '196126' as string | null,
    expiresOn: '2099-02-23' as string | null,
    quantity: '3.000',
    tracksLots: true,
  };
  const texts = (rows: Parameters<typeof expiryTable>[0]) =>
    expiryTable(rows, { t }).rows.map((r) => r.map((c) => c.text));

  it('has a row per batch, and notes what is expired or only the earliest date', () => {
    expect(expiryTable([lot], { t }).header).toEqual([
      'Item',
      'Batch number',
      'Best before',
      'Quantity',
      'Unit',
      'Warehouse',
      'Note',
    ]);
    expect(
      texts([
        lot,
        { ...lot, lotNumber: null, expiresOn: '2000-01-01', tracksLots: false },
        { ...lot, lotNumber: null, expiresOn: null },
      ]),
    ).toEqual([
      ['Golden Morn', '196126', '2099-02-23', '3', 'box', 'Lager', ''],
      ['Golden Morn', '', '2000-01-01', '3', 'box', 'Lager', 'Expired, Earliest date of all stock'],
      ['Golden Morn', '', '', '3', 'box', 'Lager', ''],
    ]);
  });

  it('has no batch number column when no row has one', () => {
    const table = expiryTable([{ ...lot, lotNumber: null }], { t });
    expect(table.header).not.toContain('Batch number');
    expect(table.rows[0]).toHaveLength(table.header.length);
  });

  it('lists stock without a date with its columns empty to fill in', () => {
    const undated = {
      warehouseId: lot.warehouseId,
      warehouseName: 'Lager',
      itemId: lot.itemId,
      itemName: 'Golden Morn',
      sku: null,
      categoryId: null,
      unit: 'box' as const,
      quantity: '3.000',
      tracksLots: true,
    };
    expect(texts([undated])).toEqual([['Golden Morn', '', '', '3', 'box', 'Lager', '']]);
    // Nothing to fill in for an item without batches.
    expect(texts([{ ...undated, tracksLots: false }])).toEqual([
      ['Golden Morn', '', '3', 'box', 'Lager', ''],
    ]);
  });
});

it('writes dates in the viewer’s order', () => {
  expect(excelDateFormat('de-DE')).toBe('dd.mm.yyyy');
  expect(excelDateFormat('en-US')).toBe('mm/dd/yyyy');
});

/** An 8 × 8 picture. */
const JPEG =
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAIAAgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDi6KKK+ZP3E//Z';

describe('files', () => {
  const table = inventoryTable(ROWS, { t, prices: true, categories });
  const heading = {
    title: 'Inventory',
    lines: ['Demo Bistro', 'Printed 26 Nov 2026, 10:00', 'Warehouse: All warehouses'],
    totalLabel: 'Total',
    page: (page: number, pages: number) => `Page ${page} of ${pages}`,
    money: (amount: string) => `€${amount}`,
  };

  it('writes an Excel workbook with numeric cells', async () => {
    const blob = await xlsxBlob(table, { sheet: 'Inventory', totalLabel: 'Total' });
    const { default: readXlsxFile } = await import('read-excel-file/universal');
    const [sheet] = await readXlsxFile(await blob.arrayBuffer());
    expect(sheet!.sheet).toBe('Inventory');
    const rows = sheet!.data;
    expect(rows[0]).toEqual(table.header);
    // Numbers, so sums work in Excel.
    expect(rows[1]!.slice(4, 6)).toEqual([12.5, 31.25]);
    // A date, so it sorts and filters in Excel; none stays empty.
    expect(rows[1]![7]).toEqual(new Date('2027-02-23T00:00:00Z'));
    expect(rows[2]![7]).toBeNull();
    expect(rows[3]![0]).toBe('Total');
    expect(rows[3]![5]).toBe(36.35);
  });

  it('writes a PDF with the rows, the total and page numbers', async () => {
    const blob = await pdfBlob(table, heading);
    const text = new TextDecoder('latin1').decode(await blob.arrayBuffer());
    expect(text.startsWith('%PDF')).toBe(true);
    expect(text).toContain('Basmati rice');
    expect(text).toContain('Page 1 of 1');
    expect(text).toContain('36.35');
  });

  it('has the logo on every page, once in the file', async () => {
    const logo = {
      data: `data:image/jpeg;base64,${JPEG}`,
      width: 400,
      height: 400,
    };
    const long = inventoryTable(
      Array.from({ length: 60 }, (_, n) => row(`Item ${n}`)),
      { t, prices: true, categories },
    );
    const text = new TextDecoder('latin1').decode(
      await (await pdfBlob(long, { ...heading, logo })).arrayBuffer(),
    );
    const pages = text.match(/\/Type \/Page\b/g)!.length;
    expect(pages).toBeGreaterThan(1);
    expect(text.match(/\/I0 Do/g)).toHaveLength(pages);
    expect(text.match(/\/Subtype \/Image/g)).toHaveLength(1);
  });
});

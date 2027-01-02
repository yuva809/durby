import type { Translator } from '@durby/i18n';
import type { ProductCategory, StockLot, UndatedStock } from '@durby/shared';
import { isExpired } from './expiry';
import type { PdfLogo } from '../brand-logo';
import { logoSize } from '../pos/bill-logo';
import { shortQuantity } from './format';
import { categoryPath, type ItemRow, sumDecimals } from './overview';

/**
 * Export of the inventory page and of the best-before page (docs/modules/inventory.md → Categories and the operations
 * inventory page, Best-before dates): what is listed, as Excel, CSV or PDF, made in the browser. One table feeds all
 * three; the writers are loaded on first use.
 */

export interface ExportCell {
  /** As shown and in CSV. */
  text: string;
  /** A decimal string, written as a number to Excel. */
  number?: string;
  decimals?: 2 | 3;
  /** An amount in the organization's currency (PDF formats it). */
  money?: boolean;
  /** A calendar day, "2027-03-31": a date to Excel, in the viewer's format in the PDF, as it is in CSV. */
  date?: string;
}

const text = (value: string): ExportCell => ({ text: value });
const day = (value: string | null): ExportCell =>
  value === null ? text('') : { text: value, date: value };
const amount = (quantity: string): ExportCell => ({
  text: shortQuantity(quantity),
  number: quantity,
  decimals: 3,
});

export interface ExportTable {
  header: string[];
  rows: ExportCell[][];
  /** The sum of the value column; null without prices. */
  total: string | null;
}

export function inventoryTable(
  listed: readonly ItemRow[],
  {
    t,
    prices,
    categories,
  }: { t: Translator; prices: boolean; categories: readonly ProductCategory[] },
): ExportTable {
  return {
    header: [
      t('inventory.fields.item'),
      t('inventory.fields.sku'),
      t('inventory.fields.category'),
      t('inventory.fields.unit'),
      t('inventory.fields.quantity'),
      ...(prices ? [t('inventory.fields.value')] : []),
      t('inventory.overview.lowStock'),
      t('inventory.fields.expiresOn'),
    ],
    rows: listed.map((r) => [
      text(r.item.name),
      text(r.item.sku ?? ''),
      text(categoryPath(categories, r.item.categoryId)),
      text(t(`inventory.units.${r.item.unit}`)),
      amount(r.quantity),
      ...(prices
        ? [
            r.value === null
              ? text('')
              : { text: r.value, number: r.value, decimals: 2 as const, money: true },
          ]
        : []),
      text(r.low ? t('inventory.overview.yes') : ''),
      // The earliest of all the item's stock listed.
      day(r.expiresOn),
    ]),
    total: prices
      ? sumDecimals(
          listed.map((r) => r.value ?? '0'),
          2,
        )
      : null,
  };
}

/**
 * The best-before page's list (ADR 0110): a row per batch. The note says what the page shows next to a date: expired,
 * or that an item without batches has one date for all of it. Stock without a date has the same columns, its number and
 * date empty to fill in by hand on paper. Without any batch number there is no column for it, except to fill in for items
 * that track batches.
 */
export function expiryTable(
  listed: readonly (StockLot | UndatedStock)[],
  { t }: { t: Translator },
): ExportTable {
  const numbers = listed.some((r) => ('lotNumber' in r ? Boolean(r.lotNumber) : r.tracksLots));
  return {
    header: [
      t('inventory.fields.item'),
      ...(numbers ? [t('inventory.expiry.lotNumber')] : []),
      t('inventory.fields.expiresOn'),
      t('inventory.fields.quantity'),
      t('inventory.fields.unit'),
      t('inventory.fields.warehouse'),
      t('inventory.fields.note'),
    ],
    rows: listed.map((r) => {
      const expiresOn = 'expiresOn' in r ? r.expiresOn : null;
      const notes = [
        ...(expiresOn !== null && isExpired(expiresOn) ? [t('inventory.lots.expired')] : []),
        ...(expiresOn !== null && !r.tracksLots ? [t('inventory.expiry.earliestOnly')] : []),
      ];
      return [
        text(r.itemName),
        ...(numbers ? [text(('lotNumber' in r ? r.lotNumber : null) ?? '')] : []),
        day(expiresOn),
        amount(r.quantity),
        text(t(`inventory.units.${r.unit}`)),
        text(r.warehouseName),
        text(notes.join(', ')),
      ];
    }),
    total: null,
  };
}

/** The viewer's own date order as an Excel format, e.g. "dd.mm.yyyy". */
export function excelDateFormat(locale?: string): string {
  const code: Partial<Record<Intl.DateTimeFormatPartTypes, string>> = {
    day: 'dd',
    month: 'mm',
    year: 'yyyy',
  };
  return new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit', year: 'numeric' })
    .formatToParts(new Date())
    .map((p) => code[p.type] ?? p.value)
    .join('');
}

const shownDate = (value: string) =>
  new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' }).format(
    new Date(`${value}T00:00:00Z`),
  );

export const csvRows = (table: ExportTable): string[][] =>
  table.rows.map((row) => row.map((cell) => cell.text));

const valueColumn = (table: ExportTable) => table.rows[0]?.findIndex((c) => c.money) ?? -1;

/** A workbook with one sheet: bold, frozen header; numbers as numbers; the value total. */
export async function xlsxBlob(
  table: ExportTable,
  { sheet, totalLabel }: { sheet: string; totalLabel: string },
): Promise<Blob> {
  const { default: writeXlsxFile } = await import('write-excel-file/browser');
  const dates = excelDateFormat();
  const head = table.header.map((value) => ({ value, fontWeight: 'bold' as const }));
  const body = table.rows.map((row) =>
    row.map((cell) =>
      cell.date !== undefined
        ? { value: new Date(`${cell.date}T00:00:00Z`), type: Date, format: dates }
        : cell.number === undefined
          ? { value: cell.text, type: String }
          : {
              value: Number(cell.number),
              type: Number,
              format: cell.decimals === 2 ? '#,##0.00' : '#,##0.###',
            },
    ),
  );
  const at = valueColumn(table);
  const foot =
    table.total !== null && at >= 0
      ? [
          table.header.map((_, i) =>
            i === 0
              ? { value: totalLabel, fontWeight: 'bold' as const }
              : i === at
                ? {
                    value: Number(table.total),
                    type: Number,
                    format: '#,##0.00',
                    fontWeight: 'bold' as const,
                  }
                : null,
          ),
        ]
      : [];
  const widths = table.header.map((h, i) =>
    Math.min(48, Math.max(h.length, ...table.rows.map((r) => r[i]?.text.length ?? 0)) + 2),
  );
  return writeXlsxFile([head, ...body, ...foot], {
    sheet,
    columns: widths.map((width) => ({ width })),
    stickyRowsCount: 1,
  }).toBlob();
}

export interface PdfHeading {
  title: string;
  /** Organization, printed time, filters: one per line under the title. */
  lines: string[];
  totalLabel: string;
  page: (page: number, pages: number) => string;
  money: (amount: string) => string;
  /** The brand's logo, top right on every page: large on the first, small on the others. */
  logo?: PdfLogo | null;
}

const LOGO_FIRST = { width: 200, height: 84 };
const LOGO_NEXT = { width: 120, height: 36 };
const LOGO_TOP = 20;
const LOGO_GAP = 10;

/** A4 landscape: title and lines, the logo, the table (header on every page), the total, "Page x of y". */
export async function pdfBlob(table: ExportTable, heading: PdfHeading): Promise<Blob> {
  const [{ jsPDF }, { autoTable }] = await Promise.all([
    import('jspdf'),
    import('jspdf-autotable'),
  ]);
  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  const margin = 36;
  const { logo } = heading;
  doc.setFontSize(16);
  doc.text(heading.title, margin, margin + 6);
  doc.setFontSize(9);
  heading.lines.forEach((line, i) => doc.text(line, margin, margin + 24 + i * 12));
  const at = valueColumn(table);
  const right = Object.fromEntries(
    table.header.flatMap((_, i) =>
      table.rows.some((r) => r[i]?.number !== undefined) ? [[i, { halign: 'right' as const }]] : [],
    ),
  );
  autoTable(doc, {
    startY: Math.max(
      margin + 24 + heading.lines.length * 12,
      logo ? LOGO_TOP + logoSize(logo.width, logo.height, LOGO_FIRST).height + LOGO_GAP : 0,
    ),
    margin: {
      // Of the pages after the first.
      top: logo ? LOGO_TOP + LOGO_NEXT.height + LOGO_GAP : margin,
      left: margin,
      right: margin,
      bottom: margin + 12,
    },
    head: [table.header.map((content, i) => ({ content, styles: right[i] ?? {} }))],
    body: table.rows.map((row) =>
      row.map((c) => (c.money ? heading.money(c.text) : c.date ? shownDate(c.date) : c.text)),
    ),
    ...(table.total !== null && at >= 0
      ? {
          foot: [
            table.header.map((_, i) =>
              i === at
                ? { content: heading.money(table.total!), styles: { halign: 'right' as const } }
                : i === 0
                  ? heading.totalLabel
                  : '',
            ),
          ],
          showFoot: 'lastPage' as const,
        }
      : {}),
    styles: { fontSize: 8, cellPadding: 4, overflow: 'linebreak' },
    headStyles: { fillColor: [60, 60, 60] },
    footStyles: { fillColor: [235, 235, 235], textColor: 20 },
    columnStyles: right,
  });
  const pages = doc.getNumberOfPages();
  for (let page = 1; page <= pages; page += 1) {
    doc.setPage(page);
    doc.setFontSize(8);
    const { width, height } = doc.internal.pageSize;
    if (logo) {
      const size = logoSize(logo.width, logo.height, page === 1 ? LOGO_FIRST : LOGO_NEXT);
      // The alias keeps one copy in the file, whatever the number of pages.
      const x = width - margin - size.width;
      doc.addImage(logo.data, 'JPEG', x, LOGO_TOP, size.width, size.height, 'logo');
    }
    doc.text(heading.page(page, pages), width - margin, height - margin / 2, { align: 'right' });
  }
  return doc.output('blob');
}

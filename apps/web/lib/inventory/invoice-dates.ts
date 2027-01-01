/**
 * Best-before dates and batch numbers printed on vendor invoices (docs/modules/inventory.md → Vendor invoices, ADR 0110).
 * Only a date with a best-before label counts ("MHD 31.03.2027", "L/Data: 22.08.2027"), or one in a column headed
 * with such a label: an invoice prints order and delivery dates too, and a guessed date is worse than none.
 */

/** A batch as printed: its number, when there is one, and its date as "2027-03-31". */
export interface PrintedLot {
  lotNumber: string | null;
  expiresOn: string;
}

const DATE = String.raw`(?:\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[./-]\d{1,2}[./-](?:\d{4}|\d{2})|\d{1,2}[./-]\d{4})(?!\d)`;

/** German, English, Dutch, Italian, French and Spanish labels; longer ones first. */
const LABEL = String.raw`(?<![\p{L}\d])(?:mindesthaltbarkeitsdatum|mindesthaltbar(?:keit)?(?:\s+bis)?|mindestens\s+haltbar\s+bis|zu\s+verbrauchen\s+bis|haltbar\s+bis|verfall(?:s?datum)?|m\.?h\.?d\.?|best[\s-]+before(?:\s+end)?(?:\s+date)?|use[\s-]+by(?:\s+date)?|expiry(?:\s+date)?|expiration(?:\s+date)?|expires(?:\s+on)?|exp\.?(?:\s+date)?|b\.?b\.?[de]\.?|ten\s+minste\s+houdbaar\s+tot|houdbaar\s+tot|t\.?h\.?t\.?|l/data|data\s+(?:di\s+)?scadenza|scadenza|scad\.?|t\.?m\.?c\.?|d\.?l\.?u\.?o\.?|d\.?d\.?m\.?|date\s+d['’]expiration|caducidad|fecha\s+de\s+caducidad)(?![\p{L}\d])`;

const LABELLED = new RegExp(String.raw`${LABEL}\s*[:.]?\s*(?<date>${DATE})`, 'giu');
const LABEL_ONLY = new RegExp(LABEL, 'iu');

/** A batch number after its label; it has a digit in it ("Batch No" alone is an empty field). */
const LOT =
  /(?<![\p{L}\d])(?:cod\.?\s*int\.?|ch(?:arge)?n?(?:[-.\s]*(?:nr|no|b))?|lot(?:to|e|nummer)?(?:[-.\s]*(?:nr|no|number))?|batch(?:[-.\s]*(?:nr|no|number))?|partij(?:nr|nummer)?)[.:\s#-]+(?<lot>(?=[A-Z/-]*\d)[A-Z0-9][A-Z0-9/-]{1,62})(?![\p{L}\d])/giu;

/** A date standing alone in a best-before column: with its full year, so no price or size passes for one. */
const BARE_DATE = /(?<![\d.,/-])(?:\d{1,2}[./-]\d{1,2}[./-]\d{4}|\d{4}-\d{2}-\d{2})(?![\d/-])/u;

/**
 * "22.08.2027", "8-3-2028", "05/06/27" (day first), "2027-03-31", "02/2028" (the month's last day) as "2027-08-22";
 * null when there is no such day.
 */
export function readDate(text: string): string | null {
  const parts = text.split(/[./-]/).map(Number);
  let year: number, month: number, day: number;
  if (parts.length === 2) {
    [month, year] = parts as [number, number];
    day = new Date(Date.UTC(year, month, 0)).getUTCDate();
  } else if (/^\d{4}-/.test(text)) {
    [year, month, day] = parts as [number, number, number];
  } else {
    [day, month, year] = parts as [number, number, number];
  }
  if (year < 100) year += 2000;
  if (year < 2000 || year > 2099 || month < 1 || month > 12 || day < 1) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date.toISOString().slice(0, 10);
}

/** The labelled dates of a row, each with the batch number printed before it. `unclear`: one is no possible date. */
export function readLots(row: string): { lots: PrintedLot[]; unclear: boolean } {
  const numbers = [...row.matchAll(LOT)].map((m) => ({ at: m.index, text: m.groups!.lot! }));
  const lots: PrintedLot[] = [];
  let unclear = false;
  let from = 0;
  for (const match of row.matchAll(LABELLED)) {
    const number = numbers.filter((n) => n.at >= from && n.at < match.index).at(-1);
    from = match.index + match[0].length;
    const expiresOn = readDate(match.groups!.date!);
    if (expiresOn) lots.push({ lotNumber: number?.text ?? null, expiresOn });
    else unclear = true;
  }
  return { lots, unclear };
}

/** The row without its labelled dates and the batch numbers with them, for the table reader. */
export function stripDates(row: string): string {
  if (!new RegExp(LABELLED.source, 'iu').test(row)) return row;
  return row.replace(LABELLED, ' ').replace(LOT, ' ').replace(/\s+/g, ' ').trim();
}

/** A heading such as "Best before" or "MHD" without a date: the table has a column of them. */
export const headsDateColumn = (row: string): boolean =>
  LABEL_ONLY.test(row) && !new RegExp(DATE, 'u').test(row);

/** The date of a row in a table with a best-before column, and the row without it. */
export function takeBareDate(row: string): { row: string; text: string } | null {
  const match = BARE_DATE.exec(row);
  if (!match) return null;
  const rest = `${row.slice(0, match.index)} ${row.slice(match.index + match[0].length)}`;
  return { row: rest.replace(/\s+/g, ' ').trim(), text: match[0] };
}

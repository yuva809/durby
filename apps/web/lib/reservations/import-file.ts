import {
  BOOKING_IMPORT_MAX_ROWS,
  BOOKING_IMPORT_NAME_MAX,
  BOOKING_IMPORT_NOTE_MAX,
  BOOKING_IMPORT_REF_MAX,
  type BookingImportRow,
  guestEmail,
  isLocalDate,
  MAX_PARTY_SIZE,
} from '@durby/shared';
import { cellText, splitCsv } from '../catalog/import-file';
import { isExcel, separatorOf } from '../imports/table';

/**
 * Reads another system's list of bookings in the browser (docs/modules/reservations.md → Import, ADR 0109): CSV or
 * Excel, headers matched loosely in English and German, dates in the usual ways of writing them.
 */

export const BOOKING_IMPORT_TEMPLATE = [
  'date',
  'time',
  'party_size',
  'name',
  'confirmation_number',
  'phone',
  'email',
  'note',
  'status',
] as const;

type Field =
  | 'date'
  | 'time'
  | 'partySize'
  | 'name'
  | 'firstName'
  | 'lastName'
  | 'ref'
  | 'phone'
  | 'email'
  | 'note'
  | 'status';

/** Headers without case, spaces and punctuation (umlauts stay). */
const FIELDS: Readonly<Record<Field, readonly string[]>> = {
  date: [
    'date',
    'visitdate',
    'reservationdate',
    'bookingdate',
    'datetime',
    'dateandtime',
    'visitdatetime',
    'reservationdatetime',
    'datum',
    'besuchsdatum',
    'reservierungsdatum',
  ],
  time: [
    'time',
    'visittime',
    'reservationtime',
    'bookingtime',
    'starttime',
    'uhrzeit',
    'zeit',
    'beginn',
  ],
  partySize: [
    'partysize',
    'party',
    'size',
    'guests',
    'covers',
    'people',
    'pax',
    'numberofguests',
    'personen',
    'personenzahl',
    'gäste',
    'anzahlpersonen',
    'anzahlgäste',
  ],
  name: ['name', 'guestname', 'guest', 'fullname', 'customer', 'customername', 'gast', 'gastname'],
  firstName: ['firstname', 'guestfirstname', 'vorname'],
  lastName: ['lastname', 'surname', 'guestlastname', 'nachname'],
  ref: [
    'confirmationnumber',
    'confirmation',
    'confirmationno',
    'confnumber',
    'conf',
    'reservationid',
    'reservationnumber',
    'bookingid',
    'bookingnumber',
    'reference',
    'bestätigungsnummer',
    'reservierungsnummer',
    'buchungsnummer',
  ],
  phone: [
    'phone',
    'phonenumber',
    'guestphone',
    'guestphonenumber',
    'mobile',
    'mobilephone',
    'telefon',
    'telefonnummer',
    'handy',
  ],
  email: ['email', 'emailaddress', 'guestemail', 'mail'],
  note: [
    'note',
    'notes',
    'visitnotes',
    'guestrequest',
    'guestrequests',
    'specialrequest',
    'specialrequests',
    'comments',
    'notiz',
    'notizen',
    'bemerkung',
    'bemerkungen',
    'anmerkung',
  ],
  status: ['status', 'reservationstatus', 'bookingstatus', 'visitstatus'],
};

const normalize = (header: string) => header.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const FIELD_OF = new Map(
  (Object.entries(FIELDS) as [Field, readonly string[]][]).flatMap(([field, names]) =>
    names.map((n) => [n, field] as const),
  ),
);

export interface BookingFile {
  header: string[];
  /** Blank lines left out. */
  records: string[][];
  columns: ReadonlyMap<Field, number>;
}

export type BookingFileProblem =
  | { kind: 'empty' }
  | { kind: 'unreadable' }
  | { kind: 'missingColumns'; columns: string[] }
  | { kind: 'tooManyRows'; max: number };

export type ReadBookingFile =
  { ok: true; file: BookingFile } | { ok: false; problem: BookingFileProblem };

/** One Excel cell: dates with their time, the rest as everywhere. */
const excelText = (value: unknown) =>
  value instanceof Date ? value.toISOString().slice(0, 16).replace('T00:00', '') : cellText(value);

export async function readBookingFile(file: File): Promise<ReadBookingFile> {
  const unreadable = { ok: false, problem: { kind: 'unreadable' } } as const;
  if (isExcel(file.name)) {
    try {
      const { default: readXlsxFile } = await import('read-excel-file/browser');
      const sheets = await readXlsxFile(file, {
        parseNumber: (text: string) => ({ number: text }),
      });
      return bookingTable((sheets[0]?.data ?? []).map((r: unknown[]) => r.map(excelText)));
    } catch {
      return unreadable;
    }
  }
  if (!/\.(csv|txt)$/i.test(file.name) && file.type !== 'text/csv') return unreadable;
  const text = (await file.text()).replace(/^\uFEFF/, '');
  return bookingTable(splitCsv(text, separatorOf(text)));
}

export function bookingTable(table: readonly string[][]): ReadBookingFile {
  const [header, ...records] = table.filter((r) => r.some((c) => c.trim() !== ''));
  if (!header || records.length === 0) return { ok: false, problem: { kind: 'empty' } };
  const columns = new Map<Field, number>();
  header.forEach((h, i) => {
    const field = FIELD_OF.get(normalize(h));
    if (field && !columns.has(field)) columns.set(field, i);
  });
  const dateAt = columns.get('date');
  const missing = [
    ...(dateAt === undefined ? ['date'] : []),
    // The date column may carry the time as well.
    ...(columns.has('time') ||
    (dateAt !== undefined && records.some((r) => readTime(timePart(r[dateAt] ?? '')) !== null))
      ? []
      : ['time']),
    ...(columns.has('partySize') ? [] : ['party_size']),
    ...(columns.has('name') || columns.has('lastName') || columns.has('firstName') ? [] : ['name']),
  ];
  if (missing.length > 0)
    return { ok: false, problem: { kind: 'missingColumns', columns: missing } };
  if (records.length > BOOKING_IMPORT_MAX_ROWS)
    return { ok: false, problem: { kind: 'tooManyRows', max: BOOKING_IMPORT_MAX_ROWS } };
  return { ok: true, file: { header, records, columns } };
}

/** 03/04: which number is the day. */
export type DateOrder = 'dmy' | 'mdy';

const MONTHS: Readonly<Record<string, number>> = Object.fromEntries(
  [
    ['jan', 'january', 'januar'],
    ['feb', 'february', 'februar'],
    ['mar', 'march', 'mär', 'märz', 'mrz'],
    ['apr', 'april'],
    ['may', 'mai'],
    ['jun', 'june', 'juni'],
    ['jul', 'july', 'juli'],
    ['aug', 'august'],
    ['sep', 'sept', 'september'],
    ['oct', 'october', 'okt', 'oktober'],
    ['nov', 'november'],
    ['dec', 'december', 'dez', 'dezember'],
  ].flatMap((names, i) => names.map((n) => [n, i + 1])),
);

const NUMERIC_DATE = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4}|\d{2})(?!\d)/;
/** "Fri, 18 Dec 2026" → "18 Dec 2026"; a month name stays. */
const withoutWeekday = (text: string) =>
  text
    .trim()
    .replace(
      /^(mon|tue|wed|thu|fri|sat|sun|mo|di|mi|do|fr|sa|so)[a-zäöü]*[.,]*\s+(?=\S)/i,
      (found) => (MONTHS[found.trim().toLowerCase().replace(/[.,]/g, '')] ? found : ''),
    );

function localDate(year: string, month: number, day: string): string | null {
  const y = year.length === 2 ? `20${year}` : year;
  const date = `${y}-${String(month).padStart(2, '0')}-${day.padStart(2, '0')}`;
  return isLocalDate(date) ? date : null;
}

/** The date a cell starts with, as YYYY-MM-DD; null when it is none. A dot means day first. */
export function readDate(cell: string, order: DateOrder): string | null {
  const text = withoutWeekday(cell);
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?!\d)/.exec(text);
  if (m) return localDate(m[1]!, Number(m[2]), m[3]!);
  m = /^(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4}|\d{2})(?!\d)/.exec(text);
  if (m) return localDate(m[3]!, Number(m[2]), m[1]!);
  m = NUMERIC_DATE.exec(text);
  if (m) {
    return order === 'dmy'
      ? localDate(m[3]!, Number(m[2]), m[1]!)
      : localDate(m[3]!, Number(m[1]), m[2]!);
  }
  m = /^(\d{1,2})\.?[\s-]+(\p{L}+)\.?,?[\s-]+(\d{4})(?!\d)/u.exec(text);
  if (m) {
    const month = MONTHS[m[2]!.toLowerCase()];
    return month ? localDate(m[3]!, month, m[1]!) : null;
  }
  m = /^(\p{L}+)\.?\s+(\d{1,2}),?\s+(\d{4})(?!\d)/u.exec(text);
  if (m) {
    const month = MONTHS[m[1]!.toLowerCase()];
    return month ? localDate(m[3]!, month, m[2]!) : null;
  }
  return null;
}

/** What follows the date in a cell holding both. */
function timePart(cell: string): string {
  const m =
    /(?:\d{4}|[/.-]\d{2})(?:-\d{1,2}-\d{1,2})?[T,\s]+(?:at\s+|um\s+)?(\d{1,2}[:.].*|\d{1,2}\s*[ap]\.?m\.?)$/i.exec(
      cell.trim(),
    );
  return m?.[1] ?? '';
}

/** A time as HH:MM: "19:00", "19.00 Uhr", "7:00 PM", Excel's part of a day ("0.8125"). */
export function readTime(cell: string): string | null {
  const text = cell.trim().toLowerCase();
  const hhmm = (h: number, min: number) =>
    h < 24 && min < 60 ? `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}` : null;
  if (/^0\.\d{3,}$/.test(text)) {
    const minutes = Math.round(Number(text) * 1440);
    return hhmm(Math.floor(minutes / 60), minutes % 60);
  }
  // A time Excel stored as a date: 1899-12-31T19:00.
  const m =
    /^(?:1(?:899|900|904)-\d{2}-\d{2}t)?(\d{1,2})(?:[:.](\d{2}))?(?::\d{2})?\s*(uhr|([ap])\.?m\.?)?$/.exec(
      text,
    );
  if (!m || (m[2] === undefined && !m[3])) return null;
  let hour = Number(m[1]);
  if (m[4]) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (m[4] === 'p' ? 12 : 0);
  }
  return hhmm(hour, Number(m[2] ?? 0));
}

/**
 * How the file's 03/04 dates read: `null` without such dates; the order a date like 18/12 proves; `unclear` when none
 * does, or they contradict each other, so the person says it.
 */
export function dateOrderOf({ records, columns }: BookingFile): DateOrder | 'unclear' | null {
  let seen = false;
  const proven = new Set<DateOrder>();
  for (const record of records) {
    const m = NUMERIC_DATE.exec(withoutWeekday(record[columns.get('date')!] ?? ''));
    if (!m) continue;
    seen = true;
    if (Number(m[1]) > 12) proven.add('dmy');
    if (Number(m[2]) > 12) proven.add('mdy');
  }
  if (!seen) return null;
  return proven.size === 1 ? [...proven][0]! : 'unclear';
}

export const BOOKING_ROW_PROBLEMS = ['date', 'time', 'partySize', 'name'] as const;
export type BookingRowProblem = (typeof BOOKING_ROW_PROBLEMS)[number];
/** Something that was left out or shortened; the booking is made all the same. */
export type BookingRowNotice = 'phone' | 'email' | 'note';

export interface CheckedRow {
  /** 1-based, without the header. */
  row: number;
  record: string[];
  /** What is sent; null when the row can't be or needn't be. */
  booking: BookingImportRow | null;
  problems: BookingRowProblem[];
  /** Cancelled or a no-show there. */
  ended: boolean;
  notices: BookingRowNotice[];
}

const ENDED = /cancel|no[\s_-]?show|storn|abgesagt|nicht erschienen|declin|abgelehnt/i;

export function checkRows(file: BookingFile, order: DateOrder): CheckedRow[] {
  return file.records.map((record, i) => {
    const cell = (field: Field) => (record[file.columns.get(field) ?? -1] ?? '').trim();
    const row = i + 1;
    if (ENDED.test(cell('status')))
      return { row, record, booking: null, problems: [], ended: true, notices: [] };
    const date = readDate(cell('date'), order);
    const time = readTime(cell('time')) ?? readTime(timePart(cell('date')));
    const size = /^\d{1,4}$/.test(cell('partySize')) ? Number(cell('partySize')) : 0;
    const name = cell('name') || [cell('firstName'), cell('lastName')].filter(Boolean).join(' ');
    const problems: BookingRowProblem[] = [
      ...(date ? [] : (['date'] as const)),
      ...(time ? [] : (['time'] as const)),
      ...(size >= 1 && size <= MAX_PARTY_SIZE ? [] : (['partySize'] as const)),
      ...(name && name.length <= BOOKING_IMPORT_NAME_MAX ? [] : (['name'] as const)),
    ];
    if (!date || !time || problems.length > 0)
      return { row, record, booking: null, problems, ended: false, notices: [] };
    const notices: BookingRowNotice[] = [];
    const email = guestEmail.safeParse(cell('email'));
    if (cell('email') && !email.success) notices.push('email');
    const phone = cell('phone');
    if (phone.length > 40) notices.push('phone');
    const note = cell('note');
    if (note.length > BOOKING_IMPORT_NOTE_MAX) notices.push('note');
    const ref = cell('ref').slice(0, BOOKING_IMPORT_REF_MAX).trim();
    return {
      row,
      record,
      problems,
      ended: false,
      notices,
      booking: {
        row,
        date,
        time,
        partySize: size,
        name,
        ...(ref && { ref }),
        ...(phone && phone.length <= 40 && { phone }),
        ...(email.success && { email: email.data }),
        ...(note && { note: note.slice(0, BOOKING_IMPORT_NOTE_MAX).trim() }),
      },
    };
  });
}

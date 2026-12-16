import { describe, expect, it } from 'vitest';
import {
  type BookingFile,
  bookingTable,
  checkRows,
  dateOrderOf,
  readDate,
  readTime,
} from './import-file';

const fileOf = (...table: string[][]): BookingFile => {
  const read = bookingTable(table);
  if (!read.ok) throw new Error(JSON.stringify(read.problem));
  return read.file;
};

describe('readDate', () => {
  it.each([
    ['2026-12-18', 'dmy', '2026-12-18'],
    ['2026-12-18T19:00', 'dmy', '2026-12-18'],
    ['18.12.2026', 'mdy', '2026-12-18'],
    ['18.12.26', 'mdy', '2026-12-18'],
    ['03/04/2026', 'dmy', '2026-04-03'],
    ['03/04/2026', 'mdy', '2026-03-04'],
    ['12/18/26 7:00 PM', 'mdy', '2026-12-18'],
    ['Fri, 18 Dec 2026', 'dmy', '2026-12-18'],
    ['Fr. 18. Dezember 2026', 'dmy', '2026-12-18'],
    ['Dec 18, 2026', 'dmy', '2026-12-18'],
    ['Friday December 18, 2026', 'dmy', '2026-12-18'],
    ['May 5, 2027', 'dmy', '2027-05-05'],
    ['18/12/2026', 'mdy', null],
    ['31.02.2026', 'dmy', null],
    ['soon', 'dmy', null],
    ['', 'dmy', null],
  ] as const)('%s (%s) → %s', (cell, order, date) => {
    expect(readDate(cell, order)).toBe(date);
  });
});

describe('readTime', () => {
  it.each([
    ['19:00', '19:00'],
    ['9:05', '09:05'],
    ['19:00:00', '19:00'],
    ['19.30 Uhr', '19:30'],
    ['19 Uhr', '19:00'],
    ['7:00 PM', '19:00'],
    ['7pm', '19:00'],
    ['12:15 a.m.', '00:15'],
    ['12:15 PM', '12:15'],
    ['0.8125', '19:30'],
    ['1899-12-31T19:00', '19:00'],
    ['25:00', null],
    ['13:00 PM', null],
    ['19', null],
    ['', null],
  ])('%s → %s', (cell, time) => {
    expect(readTime(cell)).toBe(time);
  });
});

describe('dateOrderOf', () => {
  const dates = (...cells: string[]) =>
    dateOrderOf(
      fileOf(['Date', 'Time', 'Party', 'Name'], ...cells.map((c) => [c, '19:00', '2', 'Ada'])),
    );
  it('asks only when the dates can be read both ways', () => {
    expect(dates('18.12.2026', '2026-12-18')).toBeNull();
    expect(dates('03/04/2026', '18/04/2026')).toBe('dmy');
    expect(dates('03/04/2026', '04/18/2026')).toBe('mdy');
    expect(dates('03/04/2026')).toBe('unclear');
    expect(dates('18/04/2026', '04/18/2026')).toBe('unclear');
  });
});

describe('bookingTable', () => {
  it('says which columns are missing', () => {
    expect(
      bookingTable([
        ['Date', 'Guest'],
        ['2026-12-18', 'Ada'],
      ]),
    ).toEqual({
      ok: false,
      problem: { kind: 'missingColumns', columns: ['time', 'party_size'] },
    });
    expect(bookingTable([['Date']])).toEqual({ ok: false, problem: { kind: 'empty' } });
  });

  it('takes the time from the date column when there is no other', () => {
    const file = fileOf(['Visit Date/Time', 'Covers', 'Guest'], ['12/18/2026 7:00 PM', '2', 'Ada']);
    expect(checkRows(file, 'mdy')[0]!.booking).toMatchObject({ date: '2026-12-18', time: '19:00' });
  });
});

describe('checkRows', () => {
  it('reads German headers and a name in two columns', () => {
    const file = fileOf(
      ['Datum', 'Uhrzeit', 'Personen', 'Vorname', 'Nachname', 'Bestätigungsnummer', 'Telefon'],
      ['18.12.2026', '19:00', '4', 'Ada', 'Lovelace', '123', '030 1234567'],
    );
    expect(checkRows(file, 'dmy')[0]!.booking).toEqual({
      row: 1,
      date: '2026-12-18',
      time: '19:00',
      partySize: 4,
      name: 'Ada Lovelace',
      ref: '123',
      phone: '030 1234567',
    });
  });

  it('names what is wrong, sets ended ones apart, and leaves out a bad email', () => {
    const file = fileOf(
      ['Date', 'Time', 'Party size', 'Name', 'Email', 'Status'],
      ['never', 'late', 'many', '', '', ''],
      ['2026-12-18', '19:00', '2', 'Ada', '', 'Cancelled by guest'],
      ['2026-12-18', '19:00', '2', 'Ben', '', 'No-Show'],
      ['2026-12-18', '19:00', '2', 'Cem', 'not an email', 'Confirmed'],
    );
    const rows = checkRows(file, 'dmy');
    expect(rows[0]!.problems).toEqual(['date', 'time', 'partySize', 'name']);
    expect(rows.map((r) => r.ended)).toEqual([false, true, true, false]);
    expect(rows.map((r) => r.booking !== null)).toEqual([false, false, false, true]);
    expect(rows[3]!.notices).toEqual(['email']);
    expect(rows[3]!.booking).not.toHaveProperty('email');
  });
});

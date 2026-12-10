import { type WeeklyHours } from '@durby/shared';
import { describe, expect, it } from 'vitest';
import { serviceDayBounds, serviceDayOf } from './service-day';

const BERLIN = 'Europe/Berlin';
/** Wall-clock time in Berlin (CET, March 2027). */
const at = (time: string, date: string) => new Date(`${date}T${time}:00+01:00`);
const every = (from: string, to: string): WeeklyHours =>
  Object.fromEntries(
    ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, [{ from, to }]]),
  ) as WeeklyHours;
const hours = (opening: WeeklyHours) => ({
  openingHours: opening,
  closedDates: [],
  serviceHours: 'openingHours' as const,
});
const LATE = hours(every('18:00', '02:00'));
const EARLY = hours(every('11:00', '23:00'));

describe('serviceDayOf', () => {
  it('keeps 00:30 inside a window ending 02:00 on the previous service day', () => {
    const day = serviceDayOf(at('00:30', '2027-03-07'), BERLIN, LATE);
    expect(day.date).toBe('2027-03-06');
    expect(day.windows).toEqual([
      { start: at('18:00', '2027-03-06').getTime(), end: at('02:00', '2027-03-07').getTime() },
    ]);
  });

  it('makes 00:30 the new day when no window runs past midnight', () => {
    const day = serviceDayOf(at('00:30', '2027-03-07'), BERLIN, EARLY);
    expect(day.date).toBe('2027-03-07');
    expect(day.windows[0]!.start).toBe(at('11:00', '2027-03-07').getTime());
  });

  it('starts the new day once the late window has ended, and on a closed evening', () => {
    expect(serviceDayOf(at('02:00', '2027-03-07'), BERLIN, LATE).date).toBe('2027-03-07');
    const closed = { ...LATE, closedDates: ['2027-03-06'] };
    expect(serviceDayOf(at('00:30', '2027-03-07'), BERLIN, closed).date).toBe('2027-03-07');
  });

  it("uses the location's time zone, not the machine's", () => {
    // 00:30 in New York is 06:30 in Berlin: inside New York's late window, past Berlin's.
    const instant = new Date('2027-03-07T00:30:00-05:00');
    expect(serviceDayOf(instant, 'America/New_York', LATE).date).toBe('2027-03-06');
    expect(serviceDayOf(instant, BERLIN, LATE).date).toBe('2027-03-07');
  });
});

describe('serviceDayBounds', () => {
  it('hands the hours after midnight to the late service day, so each booking has one day', () => {
    expect(serviceDayBounds('2027-03-06', BERLIN, LATE)).toEqual({
      start: at('02:00', '2027-03-06'),
      end: at('02:00', '2027-03-07'),
    });
    expect(serviceDayBounds('2027-03-07', BERLIN, LATE).start).toEqual(at('02:00', '2027-03-07'));
  });

  it('is the calendar day without a late window', () => {
    expect(serviceDayBounds('2027-03-06', BERLIN, EARLY)).toEqual({
      start: at('00:00', '2027-03-06'),
      end: at('00:00', '2027-03-07'),
    });
  });
});

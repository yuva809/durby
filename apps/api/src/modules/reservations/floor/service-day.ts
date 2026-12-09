import { addDays, type LocalDate, zonedDayBounds, zonedParts } from '@durby/shared';
import { type EngineSettings, serviceWindows } from '../availability/engine';

type Hours = Pick<EngineSettings, 'openingHours' | 'closedDates' | 'serviceHours'>;
type Interval = { start: number; end: number };

/**
 * The service day an instant belongs to (docs/modules/reservations.md → Derived floor state): a window past midnight
 * belongs to the day it starts, as in the engine. So 00:30 inside yesterday's 18:00–02:00 window is still yesterday's
 * service (a late venue's guests are still in the room); 00:30 with no such window is the new day. Pure: the instant,
 * the location's time zone and its hours are inputs.
 */
export function serviceDayOf(
  instant: Date,
  timeZone: string,
  hours: Hours,
): { date: LocalDate; windows: Interval[] } {
  const calendar = zonedParts(instant, timeZone).date;
  const yesterday = addDays(calendar, -1);
  const late = serviceWindows({ date: yesterday, timeZone, settings: hours });
  const t = instant.getTime();
  if (late.some((w) => w.start <= t && t < w.end)) return { date: yesterday, windows: late };
  return { date: calendar, windows: serviceWindows({ date: calendar, timeZone, settings: hours }) };
}

/**
 * The bookings of a service day: from the end of the day before's late service (if it ran past midnight) to the end of
 * the day's own last window (if later than midnight). Each booking belongs to exactly one service day.
 */
export function serviceDayBounds(
  date: LocalDate,
  timeZone: string,
  hours: Hours,
): { start: Date; end: Date } {
  const bounds = zonedDayBounds(date, timeZone);
  const before = serviceWindows({ date: addDays(date, -1), timeZone, settings: hours });
  const own = serviceWindows({ date, timeZone, settings: hours });
  return {
    start: new Date(Math.max(bounds.start.getTime(), ...before.map((w) => w.end))),
    end: new Date(Math.max(bounds.end.getTime(), ...own.map((w) => w.end))),
  };
}

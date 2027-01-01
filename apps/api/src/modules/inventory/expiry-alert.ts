import { type LocalDate, type LocalTime, zonedBound, zonedParts } from '@durby/shared';

/** How long after its time an alert is still sent (the worker was down). */
const ALERT_HOURS = 12;

/** The day a best-before alert at `now` is about, in the organization's zone, and whether it is due (ADR 0110). */
export function expiryAlertDue(
  now: Date,
  org: { timeZone: string; sendAt: LocalTime },
): { day: LocalDate; due: boolean } {
  const day = zonedParts(now, org.timeZone).date;
  const at = zonedBound(day, org.sendAt, org.timeZone).getTime();
  return { day, due: now.getTime() >= at && now.getTime() < at + ALERT_HOURS * 3_600_000 };
}

/**
 * How many items of a warehouse have expired, and how many expire within `days`: each item once per count. The day
 * itself still counts as good.
 */
export function countExpiring(
  stock: readonly { itemId: string; expiresOn: string }[],
  day: LocalDate,
  until: LocalDate,
): { expired: number; soon: number } {
  const expired = new Set<string>();
  const soon = new Set<string>();
  for (const { itemId, expiresOn } of stock) {
    if (expiresOn < day) expired.add(itemId);
    else if (expiresOn <= until) soon.add(itemId);
  }
  return { expired: expired.size, soon: soon.size };
}

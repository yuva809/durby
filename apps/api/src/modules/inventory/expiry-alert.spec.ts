import { describe, expect, it } from 'vitest';
import { countExpiring, expiryAlertDue } from './expiry-alert';

describe('expiryAlertDue', () => {
  const org = { timeZone: 'Europe/Berlin', sendAt: '08:00' } as const;
  const due = (at: string) => expiryAlertDue(new Date(at), org);

  it('is due from its time in the organization’s zone, summer and winter, for 12 hours', () => {
    expect(due('2027-07-01T05:59:59Z')).toEqual({ day: '2027-07-01', due: false });
    expect(due('2027-07-01T06:00:00Z')).toEqual({ day: '2027-07-01', due: true });
    expect(due('2027-01-15T06:30:00Z').due).toBe(false);
    expect(due('2027-01-15T07:00:00Z').due).toBe(true);
    expect(due('2027-07-01T18:00:00Z').due).toBe(false);
    // Past midnight there it is the next day, not due yet.
    expect(due('2027-07-01T22:30:00Z')).toEqual({ day: '2027-07-02', due: false });
  });
});

describe('countExpiring', () => {
  it('counts an item once per group; its last day is still good', () => {
    const stock = [
      { itemId: 'a', expiresOn: '2027-01-09' },
      { itemId: 'a', expiresOn: '2027-01-01' },
      { itemId: 'a', expiresOn: '2027-01-20' },
      { itemId: 'b', expiresOn: '2027-01-10' },
      { itemId: 'c', expiresOn: '2027-01-24' },
      { itemId: 'd', expiresOn: '2027-01-25' },
    ];
    expect(countExpiring(stock, '2027-01-10', '2027-01-24')).toEqual({ expired: 1, soon: 3 });
  });
});

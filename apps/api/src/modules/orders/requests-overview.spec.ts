import { describe, expect, it } from 'vitest';
import { before, bucketFor, daysIn, daysLeft, quietSince, trendOf } from './requests-overview';

describe('overview of branch orders: days and columns (ADR 0112)', () => {
  it('compares with as many days right before', () => {
    expect(daysIn('2027-01-01', '2027-01-07')).toBe(7);
    expect(before('2027-01-01', '2027-01-07')).toEqual({ from: '2026-12-25', to: '2026-12-31' });
    // Over the day the clocks change.
    expect(daysIn('2027-03-27', '2027-03-29')).toBe(3);
  });

  it('draws days, weeks or months', () => {
    expect(bucketFor('2027-01-01', '2027-01-14')).toBe('day');
    expect(bucketFor('2027-01-01', '2027-01-15')).toBe('week');
    expect(bucketFor('2026-02-01', '2027-01-31')).toBe('month');
  });

  it('counts per week from Monday, cut by the period, without gaps', () => {
    // 23 Nov 2026 is a Monday.
    const days = ['2026-11-25', '2026-11-29', '2026-11-30', '2026-12-14'];
    expect(trendOf(days, '2026-11-25', '2026-12-15')).toEqual({
      bucket: 'week',
      trend: [
        { from: '2026-11-25', to: '2026-11-29', orders: 2 },
        { from: '2026-11-30', to: '2026-12-06', orders: 1 },
        { from: '2026-12-07', to: '2026-12-13', orders: 0 },
        { from: '2026-12-14', to: '2026-12-15', orders: 1 },
      ],
    });
  });

  it('counts per calendar month', () => {
    const { bucket, trend } = trendOf(['2026-12-31', '2027-02-28'], '2026-07-15', '2027-03-02');
    expect(bucket).toBe('month');
    expect(trend[0]).toEqual({ from: '2026-07-15', to: '2026-07-31', orders: 0 });
    expect(trend.at(-4)).toEqual({ from: '2026-12-01', to: '2026-12-31', orders: 1 });
    expect(trend.at(-2)).toEqual({ from: '2027-02-01', to: '2027-02-28', orders: 1 });
    expect(trend.at(-1)).toEqual({ from: '2027-03-01', to: '2027-03-02', orders: 0 });
  });
});

describe('hints: a quiet branch and days left (ADR 0113)', () => {
  // Every four days, once with a holiday in between.
  const days = ['2026-12-01', '2026-12-05', '2026-12-05', '2026-12-09', '2026-12-20', '2026-12-24'];

  it('is quiet after more than the factor times the usual days', () => {
    expect(quietSince(days, '2027-01-01', 2)).toBeNull();
    expect(quietSince(days, '2027-01-02', 2)).toEqual({ daysSince: 9, usualDays: 4 });
    expect(quietSince(days, '2027-01-02', 3)).toBeNull();
  });

  it('needs a habit, and never minds a weekend', () => {
    expect(quietSince([], '2027-01-02', 2)).toBeNull();
    expect(quietSince(days.slice(0, 4), '2027-01-02', 2)).toBeNull();
    const daily = ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31'];
    expect(quietSince(daily, '2027-01-03', 2)).toBeNull();
    expect(quietSince(daily, '2027-01-04', 2)).toEqual({ daysSince: 4, usualDays: 1 });
  });

  it('counts whole days of stock', () => {
    expect(daysLeft('10.000', '28.000', 28)).toBe(10);
    expect(daysLeft('10.000', '30.000', 28)).toBe(9);
    expect(daysLeft('0.000', '30.000', 28)).toBe(0);
    expect(daysLeft('-2.000', '30.000', 28)).toBe(0);
    expect(daysLeft('10.000', '0', 28)).toBeNull();
  });
});

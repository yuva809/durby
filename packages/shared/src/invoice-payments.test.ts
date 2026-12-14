import { describe, expect, it } from 'vitest';
import { owedOf, paymentState } from './invoice-payments';

const issued = {
  kind: 'invoice' as const,
  state: 'issued' as const,
  dueDate: '2026-12-20',
  paidGross: '0.00',
  owed: '119.00',
};

describe('owedOf', () => {
  it('takes credit notes and payments off the gross', () => {
    expect(owedOf('119.00', '0', '0')).toBe('119.00');
    expect(owedOf('119.00', '19.00', '50.00')).toBe('50.00');
  });

  it('never goes below 0, when a paid invoice is credited afterwards', () => {
    expect(owedOf('119.00', '19.00', '119.00')).toBe('0.00');
  });
});

describe('paymentState', () => {
  it('is open until something is paid, partial after', () => {
    expect(paymentState(issued, '2026-12-14')).toBe('open');
    expect(paymentState({ ...issued, paidGross: '50.00', owed: '69.00' }, '2026-12-14')).toBe(
      'partial',
    );
  });

  it('is partial when a credit note and a payment leave something owed', () => {
    expect(paymentState({ ...issued, paidGross: '50.00', owed: '50.00' }, '2026-12-14')).toBe(
      'partial',
    );
  });

  it('is paid when nothing is owed, even after the due date', () => {
    expect(paymentState({ ...issued, paidGross: '119.00', owed: '0.00' }, '2027-01-30')).toBe(
      'paid',
    );
  });

  it('is overdue from the day after the due date, not on it', () => {
    expect(paymentState(issued, '2026-12-20')).toBe('open');
    expect(paymentState(issued, '2026-12-21')).toBe('overdue');
    expect(paymentState({ ...issued, paidGross: '50.00', owed: '69.00' }, '2026-12-21')).toBe(
      'overdue',
    );
  });

  it('has none for drafts, credit notes and cancelled invoices', () => {
    expect(paymentState({ ...issued, state: 'draft' }, '2026-12-14')).toBeNull();
    expect(paymentState({ ...issued, state: 'cancelled' }, '2026-12-14')).toBeNull();
    expect(paymentState({ ...issued, kind: 'credit_note' }, '2026-12-14')).toBeNull();
  });
});

import Decimal from 'decimal.js';

/** Payments on invoices (docs/modules/billing.md → Payments, ADR 0105). */
export const PAYMENT_STATES = ['open', 'partial', 'paid', 'overdue'] as const;
export type PaymentState = (typeof PAYMENT_STATES)[number];

/** What is still owed: gross less credit notes and payments, never below 0. */
export function owedOf(gross: Decimal.Value, credited: Decimal.Value, paid: Decimal.Value): string {
  return Decimal.max(new Decimal(gross).minus(credited).minus(paid), 0).toFixed(2);
}

/**
 * The payment state of an issued invoice that is not cancelled; null for drafts, credit notes and cancelled ones.
 * `today` and `dueDate` are calendar days (YYYY-MM-DD) of the organization.
 */
export function paymentState(
  invoice: {
    kind: 'invoice' | 'credit_note';
    state: 'draft' | 'issued' | 'cancelled';
    dueDate: string | null;
    paidGross: string;
    owed: string;
  },
  today: string,
): PaymentState | null {
  if (invoice.kind !== 'invoice' || invoice.state !== 'issued') return null;
  if (new Decimal(invoice.owed).isZero()) return 'paid';
  if (invoice.dueDate !== null && invoice.dueDate < today) return 'overdue';
  return new Decimal(invoice.paidGross).isZero() ? 'open' : 'partial';
}

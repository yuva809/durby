import Decimal from 'decimal.js';
import type { ClosingTotals } from '@durby/shared';
import type {
  DsfinvkBusinessCase,
  DsfinvkClosing,
  DsfinvkPayment,
  DsfinvkTransaction,
  DsfinvkVatAmount,
} from './fiskaly.types';

/**
 * DSFinV-K VAT ids (Anlage 2; 1–7 fixed): 19 % → 1, 7 % → 2, not taxable (0 %) → 5. VERIFY with the tax advisor.
 */
export function vatDefinitionId(taxRate: string): number {
  const rate = new Decimal(taxRate);
  if (rate.equals(19)) return 1;
  if (rate.equals(7)) return 2;
  if (rate.isZero()) return 5;
  throw new Error(`No DSFinV-K VAT id for ${taxRate} %`);
}

/** One TSE transaction of the till as the closing sees it. */
export interface ClosingRow {
  id: string;
  kind: 'order' | 'receipt' | 'cash_movement';
  txId: string;
  state: 'pending' | 'signed' | 'failed';
  number: number | null;
  timeStart: Date | null;
  timeEnd: Date | null;
  lastError: string | null;
  createdAt: Date;
  receipt: {
    number: string;
    kind: 'sale' | 'cancellation' | 'refund' | 'voucher_sale';
    training: boolean;
    gross: string;
    /** A tip on top (ADR 0093): paid, not revenue; negative on a storno. */
    tip: string;
    /** Paid with multi-purpose vouchers (ADR 0095): not a payment; negative on a storno. */
    voucher: string;
    /** A multi-purpose voucher sold (negative on the storno of its sale): not revenue. */
    voucherSold: string;
    grossPerRate: Record<string, string>;
    payments: { method: 'cash' | 'card'; amount: string }[];
    createdByUserId: string;
  } | null;
  cashMovement: {
    direction: 'in' | 'out';
    amount: string;
    createdByUserId: string;
  } | null;
}

const num = (d: Decimal) => Number(d.toFixed(2));
const sum = (values: Decimal[]) => values.reduce((a, b) => a.plus(b), new Decimal(0));

/** Gross split into net and VAT, rounded half away from zero (as on the receipt). */
function vatAmount(taxRate: string, gross: Decimal): DsfinvkVatAmount {
  const excl = gross
    .dividedBy(new Decimal(taxRate).dividedBy(100).plus(1))
    .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  return {
    vat_definition_export_id: vatDefinitionId(taxRate),
    incl_vat: num(gross),
    excl_vat: num(excl),
    vat: num(gross.minus(excl)),
  };
}

const unix = (d: Date) => Math.floor(d.getTime() / 1000);

/** One amount per VAT id (a tip shares id 5 with 0 % sales). */
function mergeVat(amounts: DsfinvkVatAmount[]): DsfinvkVatAmount[] {
  const byId = new Map<number, DsfinvkVatAmount>();
  for (const a of amounts) {
    const have = byId.get(a.vat_definition_export_id);
    byId.set(
      a.vat_definition_export_id,
      have
        ? {
            vat_definition_export_id: a.vat_definition_export_id,
            incl_vat: num(new Decimal(have.incl_vat).plus(a.incl_vat)),
            excl_vat: num(new Decimal(have.excl_vat).plus(a.excl_vat)),
            vat: num(new Decimal(have.vat).plus(a.vat)),
          }
        : a,
    );
  }
  return [...byId.values()];
}

/**
 * A day's closing as DSFinV-K wants it (ADR 0092) plus what the Z-Bon prints. Training bookings are listed as
 * transactions but not summed; orders are listed without amounts (they are paid on a receipt).
 */
export function buildClosing(input: {
  clientId: string;
  number: number;
  businessDate: string;
  now: Date;
  from: Date | null;
  rows: ClosingRow[];
}): { payload: DsfinvkClosing; totals: ClosingTotals } {
  const perRate = new Map<string, Decimal>();
  let cash = new Decimal(0);
  let card = new Decimal(0);
  let cashIn = new Decimal(0);
  let cashOut = new Decimal(0);
  let stornoGross = new Decimal(0);
  let refundGross = new Decimal(0);
  let tips = new Decimal(0);
  let vouchersSold = new Decimal(0);
  let vouchersRedeemed = new Decimal(0);
  let voucherSaleCount = 0;
  let receiptCount = 0;
  let stornoCount = 0;
  let refundCount = 0;
  let trainingCount = 0;
  const receiptNumbers: string[] = [];

  const transactions = input.rows.map((row, i): DsfinvkTransaction => {
    const exportId = row.receipt?.number ?? row.id;
    const head = {
      storno: false,
      number: row.number ?? i + 1,
      timestamp_start: unix(row.timeStart ?? row.createdAt),
      timestamp_end: unix(row.timeEnd ?? row.timeStart ?? row.createdAt),
      tx_id: row.txId,
      transaction_export_id: exportId,
      closing_client_id: input.clientId,
    };
    const security =
      row.state === 'signed'
        ? { tss_tx_id: row.txId }
        : { error_message: (row.lastError ?? 'TSE ausgefallen').slice(0, 200) };

    if (row.receipt) {
      const r = row.receipt;
      const storno = r.kind === 'cancellation';
      const rates = Object.entries(r.grossPerRate).sort(([a], [b]) => Number(a) - Number(b));
      const tip = new Decimal(r.tip);
      const voucher = new Decimal(r.voucher);
      const sold = new Decimal(r.voucherSold);
      const revenue = rates.map(([rate, gross]) => vatAmount(rate, new Decimal(gross)));
      // Not taxable (VAT id 5; VERIFY with the tax advisor): the tip, a voucher sold, a voucher spent (negative).
      const extras: { type: DsfinvkBusinessCase; text: string; amount: DsfinvkVatAmount }[] = [];
      if (!tip.isZero())
        extras.push({ type: 'TrinkgeldAN', text: 'Trinkgeld', amount: vatAmount('0', tip) });
      if (!sold.isZero())
        extras.push({
          type: 'MehrzweckgutscheinKauf',
          text: 'Mehrzweckgutschein',
          amount: vatAmount('0', sold),
        });
      if (!voucher.isZero())
        extras.push({
          type: 'MehrzweckgutscheinEinloesung',
          text: 'Gutschein eingelöst',
          amount: vatAmount('0', voucher.negated()),
        });
      const amounts = mergeVat([...revenue, ...extras.map((e) => e.amount)]);
      const rateGross = sum(rates.map(([, g]) => new Decimal(g)));
      const byMethod = new Map<'cash' | 'card', Decimal>();
      for (const p of r.payments)
        byMethod.set(p.method, (byMethod.get(p.method) ?? new Decimal(0)).plus(p.amount));
      const payments: DsfinvkPayment[] = [...byMethod].map(([method, amount]) => ({
        type: method === 'cash' ? 'Bar' : 'Unbar',
        currency_code: 'EUR',
        amount: num(amount),
      }));
      if (r.training) {
        trainingCount += 1;
      } else {
        receiptNumbers.push(r.number);
        if (storno) {
          stornoCount += 1;
          stornoGross = stornoGross.plus(rateGross);
        } else if (r.kind === 'refund') {
          refundCount += 1;
          refundGross = refundGross.plus(r.gross);
        } else if (r.kind === 'voucher_sale') voucherSaleCount += 1;
        else receiptCount += 1;
        tips = tips.plus(tip);
        vouchersSold = vouchersSold.plus(sold);
        vouchersRedeemed = vouchersRedeemed.plus(voucher);
        for (const [rate, gross] of rates)
          perRate.set(rate, (perRate.get(rate) ?? new Decimal(0)).plus(gross));
        cash = cash.plus(byMethod.get('cash') ?? 0);
        card = card.plus(byMethod.get('card') ?? 0);
      }
      return {
        head: {
          ...head,
          type: r.training ? 'AVTraining' : storno ? 'AVBelegstorno' : 'Beleg',
          storno,
          user: { user_export_id: r.createdByUserId },
        },
        data: {
          full_amount_incl_vat: num(rateGross.plus(tip).plus(sold).minus(voucher)),
          payment_types: payments,
          amounts_per_vat_id: amounts,
          lines: [
            ...revenue.map((a, n) => ({
              business_case: { type: 'Umsatz' as const, amounts_per_vat_id: [a] },
              storno,
              text: `Umsatz ${rates[n]![0]} %`,
              lineitem_export_id: String(n + 1),
            })),
            ...extras.map((e, n) => ({
              business_case: { type: e.type, amounts_per_vat_id: [e.amount] },
              storno,
              text: e.text,
              lineitem_export_id: String(revenue.length + n + 1),
            })),
          ],
        },
        security,
      };
    }
    if (row.cashMovement) {
      const m = row.cashMovement;
      const amount = new Decimal(m.amount).times(m.direction === 'in' ? 1 : -1);
      if (m.direction === 'in') cashIn = cashIn.plus(m.amount);
      else cashOut = cashOut.plus(m.amount);
      const vat = vatAmount('0', amount);
      return {
        head: { ...head, type: 'AVTransfer', user: { user_export_id: m.createdByUserId } },
        data: {
          full_amount_incl_vat: num(amount),
          payment_types: [{ type: 'Bar', currency_code: 'EUR', amount: num(amount) }],
          amounts_per_vat_id: [vat],
          lines: [
            {
              business_case: {
                type: m.direction === 'in' ? 'Einzahlung' : 'Auszahlung',
                amounts_per_vat_id: [vat],
              },
              storno: false,
              text: m.direction === 'in' ? 'Einlage' : 'Entnahme',
              lineitem_export_id: '1',
            },
          ],
        },
        security,
      };
    }
    return {
      head: { ...head, type: 'AVBestellung' },
      data: { full_amount_incl_vat: 0, payment_types: [], amounts_per_vat_id: [], lines: [] },
      security,
    };
  });

  const rates = [...perRate].sort(([a], [b]) => Number(a) - Number(b));
  const gross = sum(rates.map(([, g]) => g));
  const businessCases: { type: DsfinvkBusinessCase; amounts_per_vat_id: DsfinvkVatAmount[] }[] = [];
  if (rates.length > 0)
    businessCases.push({
      type: 'Umsatz',
      amounts_per_vat_id: rates.map(([rate, g]) => vatAmount(rate, g)),
    });
  if (!tips.isZero())
    businessCases.push({ type: 'TrinkgeldAN', amounts_per_vat_id: [vatAmount('0', tips)] });
  if (!vouchersSold.isZero())
    businessCases.push({
      type: 'MehrzweckgutscheinKauf',
      amounts_per_vat_id: [vatAmount('0', vouchersSold)],
    });
  if (!vouchersRedeemed.isZero())
    businessCases.push({
      type: 'MehrzweckgutscheinEinloesung',
      amounts_per_vat_id: [vatAmount('0', vouchersRedeemed.negated())],
    });
  if (!cashIn.isZero())
    businessCases.push({ type: 'Einzahlung', amounts_per_vat_id: [vatAmount('0', cashIn)] });
  if (!cashOut.isZero())
    businessCases.push({
      type: 'Auszahlung',
      amounts_per_vat_id: [vatAmount('0', cashOut.negated())],
    });
  const cashTotal = cash.plus(cashIn).minus(cashOut);

  const payload: DsfinvkClosing = {
    client_id: input.clientId,
    cash_point_closing_export_id: input.number,
    head: {
      business_date: input.businessDate,
      first_transaction_export_id: transactions[0]!.head.transaction_export_id,
      last_transaction_export_id: transactions[transactions.length - 1]!.head.transaction_export_id,
      export_creation_date: unix(input.now),
    },
    cash_statement: {
      business_cases: businessCases,
      payment: {
        full_amount: num(
          gross.plus(tips).plus(vouchersSold).minus(vouchersRedeemed).plus(cashIn).minus(cashOut),
        ),
        cash_amount: num(cashTotal),
        cash_amounts_by_currency: [{ currency_code: 'EUR', amount: num(cashTotal) }],
        payment_types: [
          { type: 'Bar', currency_code: 'EUR', amount: num(cashTotal) },
          { type: 'Unbar', currency_code: 'EUR', amount: num(card) },
        ],
      },
    },
    transactions,
  };
  const totals: ClosingTotals = {
    gross: gross.toFixed(2),
    byTaxRate: rates.map(([taxRate, g]) => ({ taxRate, gross: g.toFixed(2) })),
    cash: cash.toFixed(2),
    card: card.toFixed(2),
    cashIn: cashIn.toFixed(2),
    cashOut: cashOut.toFixed(2),
    stornoGross: stornoGross.toFixed(2),
    refundGross: refundGross.toFixed(2),
    tips: tips.toFixed(2),
    vouchersSold: vouchersSold.toFixed(2),
    vouchersRedeemed: vouchersRedeemed.toFixed(2),
    voucherSaleCount,
    receiptCount,
    stornoCount,
    refundCount,
    trainingCount,
    firstReceipt: receiptNumbers[0] ?? null,
    lastReceipt: receiptNumbers[receiptNumbers.length - 1] ?? null,
    from: input.from?.toISOString() ?? null,
    to: input.now.toISOString(),
  };
  return { payload, totals };
}

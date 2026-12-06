'use client';

import type { Closing } from '@durby/shared';
import { useT } from '../../app/labels-provider';
import { useMoney } from './money';

/**
 * The Z-Bon on the 80 mm roll (ADR 0092): a day's closing of one till with its totals per VAT rate and payment type,
 * cash in/out, stornos, the receipt range and the TSE serials. Layout to be reviewed by a tax advisor.
 */
export function ClosingReceipt({ closing }: { closing: Closing }) {
  const t = useT();
  const money = useMoney();
  const s = closing.totals;
  const time = (iso: string) =>
    new Date(iso).toLocaleString(undefined, {
      dateStyle: 'short',
      timeStyle: 'short',
      timeZone: closing.timeZone,
    });
  const row = (label: string, value: string, testId?: string) => (
    <div className="flex justify-between gap-2" data-testid={testId}>
      <span>{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  );
  return (
    <div
      className="mx-auto w-[72mm] font-mono text-[11px] leading-snug text-foreground"
      data-testid="closing-receipt"
    >
      <div className="text-center">
        <p className="text-sm font-bold">{closing.operatorName}</p>
        <p>{closing.locationName}</p>
        {closing.operatorAddress && <p>{closing.operatorAddress}</p>}
        <p className="mt-1 text-sm font-bold">
          {t('fiscal.closing.title', { number: closing.number })}
        </p>
        <p>{closing.businessDate}</p>
      </div>
      <hr className="my-2 border-dashed border-foreground" />
      {s.from && row(t('fiscal.closing.from'), time(s.from))}
      {row(t('fiscal.closing.to'), time(s.to))}
      {row(
        t('fiscal.closing.receipts'),
        s.firstReceipt ? `${s.firstReceipt} – ${s.lastReceipt}` : '–',
      )}
      <hr className="my-2 border-dashed border-foreground" />
      {s.byTaxRate.map((r) =>
        row(t('fiscal.closing.rate', { rate: Number(r.taxRate) }), money(r.gross)),
      )}
      <div className="flex justify-between text-sm font-bold" data-testid="closing-gross">
        <span>{t('fiscal.receipt.total')}</span>
        <span className="tabular-nums">{money(s.gross)}</span>
      </div>
      <hr className="my-2 border-dashed border-foreground" />
      {row(t('fiscal.receipt.method.cash'), money(s.cash))}
      {row(t('fiscal.receipt.method.card'), money(s.card))}
      {row(t('fiscal.cash.in'), money(s.cashIn))}
      {row(t('fiscal.cash.out'), money(s.cashOut))}
      {row(t('fiscal.closing.tips'), money(s.tips))}
      {row(
        t('fiscal.closing.vouchersSold', { count: s.voucherSaleCount }),
        money(s.vouchersSold),
        'closing-vouchers-sold',
      )}
      {row(t('fiscal.closing.vouchersRedeemed'), money(s.vouchersRedeemed))}
      <hr className="my-2 border-dashed border-foreground" />
      {row(t('fiscal.closing.saleCount'), String(s.receiptCount))}
      {row(t('fiscal.closing.storno', { count: s.stornoCount }), money(s.stornoGross))}
      {row(t('fiscal.closing.refunds', { count: s.refundCount }), money(s.refundGross))}
      {row(t('fiscal.closing.trainingCount'), String(s.trainingCount))}
      <hr className="my-2 border-dashed border-foreground" />
      <div className="break-all">
        <p>
          {t('fiscal.receipt.tseSerial')}: {closing.tssSerial ?? '–'}
        </p>
        <p>
          {t('fiscal.receipt.clientSerial')}: {closing.clientSerial}
        </p>
      </div>
    </div>
  );
}

'use client';

import type { Receipt } from '@durby/shared';
import { Fragment, useEffect, useState } from 'react';
import { useT } from '../../app/labels-provider';
import { qrDataUrl } from '../../lib/pos/qr';
import { useMoney } from './money';

/**
 * The receipt on the 80 mm roll (docs/modules/fiscal.md, ADR 0090) with the §6 KassenSichV fields: operator name and
 * address, date with start and end time, items, totals and VAT per rate, payments, transaction number, TSE and till
 * serials, signature counter and value, and the QR code fiskaly provides. While the TSE has not signed, it says so
 * ("TSE ausgefallen") instead of the TSE block. Layout to be reviewed by a tax advisor before live use.
 */
export function FiscalReceipt({
  receipt,
  qrUrl,
}: {
  receipt: Receipt;
  /** The QR code made beforehand (printing): printed at once instead of after it was drawn. */
  qrUrl?: string | null;
}) {
  const t = useT();
  const money = useMoney();
  const [drawn, setQr] = useState<string | null>(null);
  const qr = qrUrl ?? drawn;
  const tse = receipt.tse;
  useEffect(() => {
    let current = true;
    if (tse?.qrCodeData && qrUrl === undefined)
      void qrDataUrl(tse.qrCodeData).then((url) => current && setQr(url));
    return () => {
      current = false;
    };
  }, [tse?.qrCodeData, qrUrl]);
  // In the restaurant's time zone, wherever the till's browser is set.
  const time = (iso: string) =>
    new Date(iso).toLocaleString(undefined, {
      dateStyle: 'short',
      timeStyle: 'medium',
      timeZone: receipt.timeZone,
    });

  return (
    <div
      className="mx-auto w-[72mm] font-mono text-[11px] leading-snug text-foreground"
      data-testid="fiscal-receipt"
    >
      <div className="text-center">
        <p className="text-sm font-bold">{receipt.operatorName}</p>
        <p>{receipt.locationName}</p>
        {receipt.operatorAddress && <p>{receipt.operatorAddress}</p>}
      </div>
      <hr className="my-2 border-dashed border-foreground" />
      {receipt.training && (
        <p className="text-center text-sm font-bold" data-testid="fiscal-receipt-training">
          {t('fiscal.receipt.training')}
        </p>
      )}
      {receipt.cancels && (
        <div className="text-center" data-testid="fiscal-receipt-storno">
          <p className="text-sm font-bold">
            {t('fiscal.receipt.storno', { number: receipt.cancels })}
          </p>
          {receipt.reason && <p>{receipt.reason}</p>}
        </div>
      )}
      {receipt.refunds && (
        <div className="text-center" data-testid="fiscal-receipt-refund">
          <p className="text-sm font-bold">
            {t('fiscal.receipt.refund', { number: receipt.refunds })}
          </p>
          {receipt.reason && <p>{receipt.reason}</p>}
        </div>
      )}
      <p>
        {t('fiscal.receipt.number')}: {receipt.number}
      </p>
      {receipt.guestCheckNumber && (
        <p data-testid="fiscal-receipt-check">
          {t('fiscal.receipt.check')}: {receipt.guestCheckNumber}
        </p>
      )}
      {receipt.voucherSale && (
        <div className="mt-2 text-center" data-testid="fiscal-receipt-voucher-sale">
          <p className="text-sm font-bold">{t('fiscal.receipt.voucherSale')}</p>
          <p>{t('fiscal.receipt.voucherCode')}</p>
          <p className="text-base font-bold tracking-widest">{receipt.voucherSale.code}</p>
          <p>
            {t('fiscal.receipt.voucherValidUntil')}:{' '}
            {/* The day before it runs out, in the restaurant's time zone. */}
            {new Date(new Date(receipt.voucherSale.expiresAt).getTime() - 1).toLocaleDateString(
              undefined,
              { dateStyle: 'short', timeZone: receipt.timeZone },
            )}
          </p>
          <p>{t('fiscal.receipt.voucherSaleNote')}</p>
        </div>
      )}
      <hr className="my-2 border-dashed border-foreground" />
      {receipt.items.map((item, i) => (
        <Fragment key={i}>
          <div className="flex justify-between gap-2">
            <span>
              {item.quantity} × {item.name}
            </span>
            <span className="tabular-nums">{money(item.total)}</span>
          </div>
          {/* Under its item, as on the guest check: without it the items don't add up to the total. */}
          {Number(item.discount) !== 0 && (
            <div className="flex justify-between gap-2 pl-4" data-testid="fiscal-receipt-discount">
              <span>{t('fiscal.receipt.discount')}</span>
              <span className="tabular-nums">{money(item.discount)}</span>
            </div>
          )}
        </Fragment>
      ))}
      <hr className="my-2 border-dashed border-foreground" />
      <div className="flex justify-between text-sm font-bold">
        <span>{t('fiscal.receipt.total')}</span>
        <span className="tabular-nums">{money(receipt.gross)}</span>
      </div>
      {receipt.byTaxRate.map((r) => (
        <div
          key={r.taxRate}
          className="flex justify-between gap-2"
          data-testid="fiscal-receipt-vat"
        >
          <span className="whitespace-nowrap">
            {t('fiscal.receipt.vat', { rate: Number(r.taxRate) })}
          </span>
          <span className="tabular-nums">
            {t('fiscal.receipt.vatAmounts', {
              net: money(r.net),
              tax: money(r.tax),
              gross: money(r.gross),
            })}
          </span>
        </div>
      ))}
      {Number(receipt.tip) !== 0 && (
        <div className="flex justify-between" data-testid="fiscal-receipt-tip">
          <span>{t('fiscal.receipt.tip')}</span>
          <span className="tabular-nums">{money(receipt.tip)}</span>
        </div>
      )}
      {receipt.vouchers.map((v, i) => (
        <div key={i} data-testid="fiscal-receipt-voucher">
          <div className="flex justify-between gap-2">
            <span>{t('fiscal.receipt.voucherUsed', { code: v.code })}</span>
            <span className="tabular-nums">{money(`${-Number(v.amount)}`)}</span>
          </div>
          <p>{t('fiscal.receipt.voucherLeft', { balance: money(v.balanceAfter) })}</p>
        </div>
      ))}
      <hr className="my-2 border-dashed border-foreground" />
      {receipt.payments.map((p, i) => (
        <div key={i} className="flex justify-between">
          <span>{t(`fiscal.receipt.method.${p.method}`)}</span>
          <span className="tabular-nums">{money(p.amount)}</span>
        </div>
      ))}
      {receipt.cashGiven !== null && receipt.change !== null && (
        <div data-testid="fiscal-receipt-change">
          <div className="flex justify-between">
            <span>{t('fiscal.receipt.given')}</span>
            <span className="tabular-nums">{money(receipt.cashGiven)}</span>
          </div>
          <div className="flex justify-between">
            <span>{t('fiscal.receipt.change')}</span>
            <span className="tabular-nums">{money(receipt.change)}</span>
          </div>
        </div>
      )}
      {(tse || receipt.tseFailed) && <hr className="my-2 border-dashed border-foreground" />}
      {tse ? (
        <div className="break-all" data-testid="fiscal-receipt-tse">
          <p>
            {t('fiscal.receipt.start')}: {time(tse.timeStart)}
          </p>
          <p>
            {t('fiscal.receipt.end')}: {time(tse.timeEnd)}
          </p>
          <p>
            {t('fiscal.receipt.transaction')}: {tse.transactionNumber}
          </p>
          <p>
            {t('fiscal.receipt.counter')}: {tse.signatureCounter}
          </p>
          <p>
            {t('fiscal.receipt.tseSerial')}: {tse.tssSerial}
          </p>
          <p>
            {t('fiscal.receipt.clientSerial')}: {tse.clientSerial}
          </p>
          {tse.signatureAlgorithm && (
            <p>
              {t('fiscal.receipt.algorithm')}: {tse.signatureAlgorithm}
            </p>
          )}
          <p>
            {t('fiscal.receipt.signature')}: {tse.signatureValue}
          </p>
          {qr && (
            // A data URL made here from fiskaly's QR data.
            // eslint-disable-next-line @next/next/no-img-element
            <img src={qr} alt={t('fiscal.receipt.qr')} className="mx-auto mt-2 size-32" />
          )}
        </div>
      ) : (
        // Neither on a plain bill: the location has no TSE (ADR 0096).
        receipt.tseFailed && (
          <p className="text-center font-bold" data-testid="fiscal-receipt-tse-failed">
            {t('fiscal.receipt.tseFailed')}
          </p>
        )
      )}
      <p className="mt-2 text-center">{time(receipt.createdAt)}</p>
    </div>
  );
}

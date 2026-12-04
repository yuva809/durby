import { randomInt } from 'node:crypto';
import { HttpStatus } from '@nestjs/common';
import Decimal from 'decimal.js';
import { ApiError } from '../../platform/http';
import type { TenantTransactionClient } from '../../platform/tenancy';

/** Multi-purpose vouchers (Mehrzweckgutscheine, ADR 0095): codes, balances, spending and giving back. */

export const voucherErrors = {
  notFound: () =>
    new ApiError(HttpStatus.NOT_FOUND, 'fiscal.voucher_not_found', 'Voucher not found.'),
  expired: (code: string) =>
    new ApiError(
      HttpStatus.UNPROCESSABLE_ENTITY,
      'fiscal.voucher_expired',
      'This voucher has expired.',
      { code },
    ),
  insufficient: (code: string, balance: string) =>
    new ApiError(
      HttpStatus.UNPROCESSABLE_ENTITY,
      'fiscal.voucher_insufficient',
      'Not enough left on this voucher.',
      { code, balance },
    ),
  used: () =>
    new ApiError(
      HttpStatus.CONFLICT,
      'fiscal.voucher_used',
      'This voucher has been spent (partly); its sale cannot be cancelled.',
    ),
};

/** No 0/O, 1/I/L: the code is read off paper and typed in. */
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export function newVoucherCode(): string {
  const part = () => Array.from({ length: 4 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
  return `GS-${part()}-${part()}`;
}

/** The code as stored, from what was typed: any case, with or without dashes and spaces. */
export function normalizeVoucherCode(input: string): string {
  const plain = input.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return /^GS[A-Z0-9]{8}$/.test(plain)
    ? `GS-${plain.slice(2, 6)}-${plain.slice(6)}`
    : input.trim().toUpperCase();
}

/** A voucher runs until the end of the third year after the year it was sold (§§195, 199 BGB), in UTC. */
export function voucherExpiry(soldAt: Date): Date {
  return new Date(Date.UTC(soldAt.getUTCFullYear() + 4, 0, 1));
}

export async function voucherBalance(tx: TenantTransactionClient, voucherId: string) {
  const sum = await tx.posVoucherEntry.aggregate({
    where: { voucherId },
    _sum: { amount: true },
  });
  return new Decimal(sum._sum.amount?.toFixed(2) ?? 0);
}

/** Serialises every balance change of one voucher for the rest of the transaction. */
export async function voucherLock(tx: TenantTransactionClient, voucherId: string) {
  const key = `pos.voucher:${voucherId}`;
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))::text`;
}

export interface VoucherUse {
  voucherId: string;
  code: string;
  amount: Decimal;
}

/**
 * Checks the vouchers a check is paid with, holding each voucher's lock until the transaction ends so two checkouts
 * can't spend the same balance. Each code once; expired or too little left is refused.
 */
export async function prepareVoucherUses(
  tx: TenantTransactionClient,
  tenantId: string,
  uses: readonly { code: string; amount: string }[],
  now: Date,
): Promise<VoucherUse[]> {
  const byCode = new Map<string, Decimal>();
  for (const u of uses) {
    const code = normalizeVoucherCode(u.code);
    byCode.set(code, (byCode.get(code) ?? new Decimal(0)).plus(u.amount));
  }
  const prepared: VoucherUse[] = [];
  // Sorted, so two checkouts with the same vouchers lock them in the same order.
  for (const [code, amount] of [...byCode].sort(([a], [b]) => a.localeCompare(b))) {
    const voucher = await tx.posVoucher.findUnique({
      where: { tenantId_code: { tenantId, code } },
      select: { id: true, expiresAt: true },
    });
    if (!voucher) throw voucherErrors.notFound();
    await voucherLock(tx, voucher.id);
    if (voucher.expiresAt <= now) throw voucherErrors.expired(code);
    const balance = await voucherBalance(tx, voucher.id);
    if (balance.lt(amount)) throw voucherErrors.insufficient(code, balance.toFixed(2));
    prepared.push({ voucherId: voucher.id, code, amount });
  }
  return prepared;
}

/** Books what a receipt spends (`sign` −1) or gives back (`sign` +1) on each voucher. */
export async function bookVoucherUses(
  tx: TenantTransactionClient,
  tenantId: string,
  receiptId: string,
  uses: readonly VoucherUse[],
  sign: 1 | -1,
) {
  if (uses.length === 0) return;
  await tx.posVoucherEntry.createMany({
    data: uses.map((u) => ({
      tenantId,
      voucherId: u.voucherId,
      receiptId,
      amount: u.amount.times(sign).toFixed(2),
    })),
  });
}

/** What a sale spent on vouchers, to give back on its storno (locks each voucher). */
export async function spentOn(tx: TenantTransactionClient, receiptId: string) {
  const entries = await tx.posVoucherEntry.findMany({
    where: { receiptId },
    select: { voucherId: true, amount: true, voucher: { select: { code: true } } },
    orderBy: { id: 'asc' },
  });
  const uses: VoucherUse[] = [];
  for (const e of entries) {
    await voucherLock(tx, e.voucherId);
    uses.push({
      voucherId: e.voucherId,
      code: e.voucher.code,
      amount: new Decimal(e.amount.toFixed(2)).negated(),
    });
  }
  return uses;
}

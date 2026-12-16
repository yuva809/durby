import { randomUUID } from 'node:crypto';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import type {
  Closing,
  ClosingTotals,
  EventPayload,
  ExportRequest,
  FiscalExport,
} from '@durby/shared';
import { auditActor, AuditService, snapshot } from '../../platform/audit';
import { SettingsService } from '../../platform/config/settings';
import { ApiError } from '../../platform/http';
import { OnEvent, type OutboxEvent, OutboxService } from '../../platform/outbox';
import { AccessService } from '../../platform/rbac';
import {
  TENANT_PRISMA,
  TenantContext,
  type TenantPrismaClient,
  type TenantTransactionClient,
} from '../../platform/tenancy';
import { buildClosing, type ClosingRow } from './dsfinvk';
import { retryDelayMs } from './fiscal.handlers';
import { fiscalErrors, FiscalSetupService } from './fiscal-setup.service';
import { FISKALY } from './fiscal.tokens';
import { type DsfinvkClosing, type FiskalyApi, FiskalyError } from './fiskaly.types';

export const closingErrors = {
  unsigned: () =>
    new ApiError(
      HttpStatus.CONFLICT,
      'fiscal.closing_unsigned',
      'Some transactions are not signed by the TSE yet; close the day once they are.',
    ),
  empty: () =>
    new ApiError(
      HttpStatus.CONFLICT,
      'fiscal.closing_empty',
      'Nothing was booked since the last closing.',
    ),
  notFound: () =>
    new ApiError(HttpStatus.NOT_FOUND, 'fiscal.closing_not_found', 'Closing not found.'),
  exportNotFound: () =>
    new ApiError(HttpStatus.NOT_FOUND, 'fiscal.export_not_found', 'Export not found.'),
  exportNotReady: () =>
    new ApiError(HttpStatus.CONFLICT, 'fiscal.export_not_ready', 'The export is not ready yet.'),
};

/** The software as DSFinV-K's cash register names it (ADR 0092). */
const CASH_REGISTER = { brand: 'Durby', model: 'Durby POS', software: { brand: 'Durby' } };

/**
 * Daily closings and DSFinV-K exports (ADR 0092): a closing takes every TSE transaction of the location's till after
 * the previous one, saves the Z-Bon totals and the DSFinV-K payload, and uploads it to fiskaly (retried while fiskaly
 * is down). Exports are made by fiskaly from the uploaded closings and downloaded through Durby.
 */
@Injectable()
export class ClosingService {
  private readonly logger = new Logger(ClosingService.name);

  constructor(
    @Inject(TENANT_PRISMA) private readonly db: TenantPrismaClient,
    @Inject(FISKALY) private readonly fiskaly: FiskalyApi | null,
    private readonly tenantContext: TenantContext,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly settings: SettingsService,
    private readonly setup: FiscalSetupService,
  ) {}

  async close(locationId: string): Promise<Closing> {
    const { tenantId, userId } = this.tenantContext.require();
    await this.access.assert('pos.bills.print', { locationId });
    const id = await this.db.$transaction(async (tx) => {
      const unit = await tx.fiscalUnit.findFirst({ where: { locationId, state: 'ready' } });
      if (!unit) throw fiscalErrors.notReady();
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${unit.id}))::text`;
      const previous = await tx.fiscalClosing.findFirst({
        where: { unitId: unit.id },
        orderBy: { number: 'desc' },
        select: { number: true, lastTransactionId: true, createdAt: true },
      });
      const rows = await tx.fiscalTransaction.findMany({
        where: {
          unitId: unit.id,
          ...(previous?.lastTransactionId ? { id: { gt: previous.lastTransactionId } } : {}),
        },
        orderBy: { id: 'asc' },
        include: {
          receipt: {
            select: {
              number: true,
              kind: true,
              training: true,
              gross: true,
              tip: true,
              voucher: true,
              grossPerRate: true,
              createdByUserId: true,
              cancels: { select: { kind: true } },
              payments: { select: { method: true, amount: true }, orderBy: { id: 'asc' } },
            },
          },
          cashMovement: { select: { direction: true, amount: true, createdByUserId: true } },
        },
      });
      if (rows.length === 0) throw closingErrors.empty();
      if (rows.some((r) => r.state === 'pending')) throw closingErrors.unsigned();
      const now = new Date();
      const timeZone = await this.settings.get('timezone', { locationId }, tx);
      const businessDate = new Intl.DateTimeFormat('en-CA', { timeZone }).format(now);
      const number = (previous?.number ?? 0) + 1;
      const { payload, totals } = buildClosing({
        clientId: unit.clientId,
        number,
        businessDate,
        now,
        from: previous?.createdAt ?? null,
        rows: rows.map((r): ClosingRow => ({
          id: r.id,
          kind: r.kind,
          txId: r.txId,
          state: r.state,
          number: r.number,
          timeStart: r.timeStart,
          timeEnd: r.timeEnd,
          lastError: r.lastError,
          createdAt: r.createdAt,
          receipt: r.receipt && {
            number: r.receipt.number,
            kind: r.receipt.kind,
            training: r.receipt.training,
            gross: r.receipt.gross.toFixed(2),
            tip: r.receipt.tip.toFixed(2),
            voucher: r.receipt.voucher.toFixed(2),
            // A voucher sold, or taken back by the storno of its sale (ADR 0095).
            voucherSold:
              r.receipt.kind === 'voucher_sale' || r.receipt.cancels?.kind === 'voucher_sale'
                ? r.receipt.gross.toFixed(2)
                : '0.00',
            grossPerRate: r.receipt.grossPerRate as Record<string, string>,
            payments: r.receipt.payments.map((p) => ({
              method: p.method,
              amount: p.amount.toFixed(2),
            })),
            createdByUserId: r.receipt.createdByUserId,
          },
          cashMovement: r.cashMovement && {
            direction: r.cashMovement.direction,
            amount: r.cashMovement.amount.toFixed(2),
            createdByUserId: r.cashMovement.createdByUserId,
          },
        })),
      });
      const closing = await tx.fiscalClosing.create({
        data: {
          tenantId,
          unitId: unit.id,
          number,
          businessDate: new Date(`${businessDate}T00:00:00.000Z`),
          lastTransactionId: rows[rows.length - 1]!.id,
          totals,
          payload: JSON.parse(JSON.stringify(payload)) as object,
          createdByUserId: userId,
        },
      });
      await this.audit.record(tx, {
        action: 'fiscal.closing.created',
        actor: auditActor.user(userId),
        entityId: closing.id,
        after: snapshot('fiscal_closing', {
          id: closing.id,
          locationId,
          number,
          businessDate,
          gross: totals.gross,
          receiptCount: totals.receiptCount,
        }),
      });
      // The upload in the background too, in case the try below does not happen.
      await this.outbox.add(tx, {
        type: 'fiscal.closing.upload',
        payload: { closingId: closing.id },
      });
      return closing.id;
    });
    await this.db.$transaction((tx) => this.uploadAndMaybeRetry(tx, id));
    return this.get(id);
  }

  async list(locationId: string): Promise<Closing[]> {
    await this.access.assert('pos.bills.print', { locationId });
    const rows = await this.db.fiscalClosing.findMany({
      where: { unit: { locationId } },
      orderBy: { number: 'desc' },
      take: 50,
      select: { id: true },
    });
    return Promise.all(rows.map((r) => this.read(r.id)));
  }

  async get(id: string): Promise<Closing> {
    const row = await this.db.fiscalClosing.findUnique({
      where: { id },
      select: { unit: { select: { locationId: true } } },
    });
    if (!row) throw closingErrors.notFound();
    await this.access.assert('pos.bills.print', { locationId: row.unit.locationId });
    return this.read(id);
  }

  private async read(id: string): Promise<Closing> {
    const c = await this.db.fiscalClosing.findUniqueOrThrow({
      where: { id },
      include: {
        unit: { select: { locationId: true, tssSerial: true, clientSerial: true } },
        organization: { select: { name: true } },
      },
    });
    const location = await this.db.location.findUniqueOrThrow({
      where: { id: c.unit.locationId },
      select: { name: true, address: true },
    });
    return {
      id: c.id,
      locationId: c.unit.locationId,
      number: c.number,
      businessDate: c.businessDate.toISOString().slice(0, 10),
      state: c.state,
      lastError: c.lastError,
      // Closings from before steps 4 and 5 (ADR 0093, 0095) have no refund, tip or voucher totals.
      totals: {
        refundGross: '0.00',
        tips: '0.00',
        refundCount: 0,
        vouchersSold: '0.00',
        vouchersRedeemed: '0.00',
        voucherSaleCount: 0,
        ...(c.totals as Partial<ClosingTotals>),
      } as ClosingTotals,
      operatorName: c.organization.name,
      locationName: location.name,
      operatorAddress: location.address,
      tssSerial: c.unit.tssSerial,
      clientSerial: c.unit.clientSerial,
      timeZone: await this.settings.get('timezone', { locationId: c.unit.locationId }),
      createdAt: c.createdAt.toISOString(),
    };
  }

  @OnEvent('fiscal.closing.upload', { handler: 'fiscal.uploadClosing' })
  async onUpload(event: OutboxEvent, tx: TenantTransactionClient): Promise<void> {
    const { closingId } = event.payload as EventPayload<'fiscal.closing.upload'>;
    await this.uploadAndMaybeRetry(tx, closingId);
  }

  /** Uploads to fiskaly DSFinV-K (registering the till first); network errors queue another try. */
  async uploadAndMaybeRetry(tx: TenantTransactionClient, closingId: string): Promise<void> {
    const closing = await tx.fiscalClosing.findUniqueOrThrow({
      where: { id: closingId },
      include: { unit: true },
    });
    if (closing.state !== 'pending' || !this.fiskaly) return;
    const ready = await this.setup.readyUnit(tx, closing.unit.locationId);
    if (!ready) return;
    try {
      if (!closing.unit.cashRegisterAt) {
        await this.fiskaly.upsertCashRegister(ready.as, closing.unit.clientId, {
          cash_register_type: { type: 'MASTER', tss_id: closing.unit.tssId },
          ...CASH_REGISTER,
          base_currency_code: 'EUR',
        });
        await tx.fiscalUnit.update({
          where: { id: closing.unit.id },
          data: { cashRegisterAt: new Date() },
        });
      }
      await this.fiskaly.insertCashPointClosing(
        ready.as,
        closing.id,
        closing.payload as unknown as DsfinvkClosing,
      );
      await tx.fiscalClosing.update({
        where: { id: closing.id },
        data: { state: 'uploaded', uploadedAt: new Date(), lastError: null },
      });
    } catch (error) {
      const fiskalyError = error instanceof FiskalyError ? error : null;
      const retryable = !fiskalyError || fiskalyError.retryable;
      this.logger.warn(
        { closingId, status: fiskalyError?.status, code: fiskalyError?.code },
        'closing upload did not finish',
      );
      const updated = await tx.fiscalClosing.update({
        where: { id: closing.id },
        data: {
          attempts: { increment: 1 },
          lastError: (fiskalyError?.message ?? 'Unexpected error').slice(0, 300),
          ...(retryable ? {} : { state: 'failed' }),
        },
      });
      if (retryable) {
        await this.outbox.add(
          tx,
          { type: 'fiscal.closing.upload', payload: { closingId } },
          { availableAt: new Date(Date.now() + retryDelayMs(updated.attempts)) },
        );
      }
    }
  }

  /** Asks fiskaly for a DSFinV-K export of the location's closings between two business dates. */
  async requestExport(body: ExportRequest): Promise<FiscalExport> {
    const { tenantId, userId } = this.tenantContext.require();
    await this.access.assert('platform.settings.manage', { locationId: body.locationId });
    if (!this.fiskaly) throw fiscalErrors.notConfigured();
    const fiskaly = this.fiskaly;
    const id = randomUUID();
    await this.db.$transaction(async (tx) => {
      const ready = await this.setup.readyUnit(tx, body.locationId);
      if (!ready) throw fiscalErrors.notReady();
      let failure: string | null = null;
      try {
        await fiskaly.triggerExport(ready.as, id, {
          business_date_start: body.from,
          business_date_end: body.to,
        });
      } catch (error) {
        failure = (error instanceof FiskalyError ? error.message : 'Unexpected error').slice(
          0,
          300,
        );
      }
      await tx.fiscalExport.create({
        data: {
          id,
          tenantId,
          unitId: ready.unit.id,
          dateFrom: new Date(`${body.from}T00:00:00.000Z`),
          dateTo: new Date(`${body.to}T00:00:00.000Z`),
          state: failure ? 'failed' : 'pending',
          lastError: failure,
          requestedByUserId: userId,
        },
      });
      await this.audit.record(tx, {
        action: 'fiscal.export.requested',
        actor: auditActor.user(userId),
        entityId: id,
        after: snapshot('fiscal_export', {
          id,
          locationId: body.locationId,
          from: body.from,
          to: body.to,
        }),
      });
    });
    return (await this.exports(body.locationId)).find((e) => e.id === id)!;
  }

  /** The location's exports, newest first; pending ones are asked at fiskaly whether they are ready. */
  async exports(locationId: string): Promise<FiscalExport[]> {
    await this.access.assert('platform.settings.manage', { locationId });
    return this.db.$transaction(async (tx) => {
      const rows = await tx.fiscalExport.findMany({
        where: { unit: { locationId } },
        orderBy: { createdAt: 'desc' },
        take: 20,
      });
      const ready =
        this.fiskaly && rows.some((r) => r.state === 'pending')
          ? await this.setup.readyUnit(tx, locationId)
          : null;
      for (const row of rows) {
        if (row.state !== 'pending' || !ready || !this.fiskaly) continue;
        try {
          const e = await this.fiskaly.getExport(ready.as, row.id);
          const state =
            e.state === 'COMPLETED'
              ? ('ready' as const)
              : ['PENDING', 'WORKING'].includes(e.state)
                ? null
                : ('failed' as const);
          if (state) {
            row.state = state;
            row.lastError = state === 'failed' ? (e.error?.message ?? e.state).slice(0, 300) : null;
            await tx.fiscalExport.update({
              where: { id: row.id },
              data: { state, lastError: row.lastError },
            });
          }
        } catch (error) {
          this.logger.warn(
            { exportId: row.id, error: (error as Error).name },
            'export state unknown',
          );
        }
      }
      return rows.map((r) => ({
        id: r.id,
        locationId,
        from: r.dateFrom.toISOString().slice(0, 10),
        to: r.dateTo.toISOString().slice(0, 10),
        state: r.state,
        lastError: r.lastError,
        createdAt: r.createdAt.toISOString(),
      }));
    });
  }

  /** The export file (tar) from fiskaly, once it is ready. */
  async download(id: string): Promise<{ data: Buffer; name: string }> {
    const row = await this.db.fiscalExport.findUnique({
      where: { id },
      include: { unit: { select: { locationId: true } } },
    });
    if (!row) throw closingErrors.exportNotFound();
    await this.access.assert('platform.settings.manage', { locationId: row.unit.locationId });
    if (row.state !== 'ready' || !this.fiskaly) throw closingErrors.exportNotReady();
    const fiskaly = this.fiskaly;
    const data = await this.db.$transaction(async (tx) => {
      const ready = await this.setup.readyUnit(tx, row.unit.locationId);
      if (!ready) throw fiscalErrors.notReady();
      return fiskaly.downloadExport(ready.as, id);
    });
    const day = (d: Date) => d.toISOString().slice(0, 10);
    return { data, name: `dsfinvk-${day(row.dateFrom)}-${day(row.dateTo)}.tar` };
  }
}

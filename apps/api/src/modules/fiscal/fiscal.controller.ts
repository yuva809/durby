import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import {
  type CancelReceiptRequest,
  cancelReceiptRequestSchema,
  type CashMovement,
  type CashMovementRequest,
  cashMovementRequestSchema,
  type CheckoutRequest,
  checkoutRequestSchema,
  type FiscalTransactionIssue,
  type Receipt,
  type ReceiptSummary,
} from '@durby/shared';
import { z } from 'zod';
import { RequireFeature } from '../../platform/config/entitlements';
import { ZodBody, ZodQuery } from '../../platform/http';
import { Idempotent, IdempotencyExempt } from '../../platform/idempotency';
import { RequirePermission } from '../../platform/rbac';
import { CheckoutService, checkoutErrors } from './checkout.service';
import { FiscalSetupService, type FiscalUnitView } from './fiscal-setup.service';
import { TillService, tillErrors } from './till.service';

const enableSchema = z.strictObject({ locationId: z.uuid() });
const receiptListQuerySchema = z.strictObject({ locationId: z.uuid() });

const receiptId = () =>
  new ParseUUIDPipe({ exceptionFactory: () => checkoutErrors.receiptNotFound() });

/**
 * /api/v1/fiscal (docs/modules/fiscal.md, ADR 0090, 0091): each location's TSE. Switching one on runs the fiskaly
 * setup; calling it again continues a setup that stopped, so it is safe to repeat without an idempotency key.
 */
@RequireFeature('pos')
@Controller('fiscal')
export class FiscalController {
  constructor(
    private readonly setup: FiscalSetupService,
    private readonly checkouts: CheckoutService,
    private readonly till: TillService,
  ) {}

  @RequirePermission('platform.settings.read')
  @Get('units')
  async units(): Promise<{ data: FiscalUnitView[] }> {
    return { data: await this.setup.list() };
  }

  @RequirePermission('platform.settings.manage')
  @IdempotencyExempt('enabling again continues the same setup; nothing is created twice')
  @Post('units')
  @HttpCode(200)
  enable(@Body(new ZodBody(enableSchema)) body: { locationId: string }): Promise<FiscalUnitView> {
    return this.setup.enable(body.locationId);
  }

  /** Pays a guest check: a receipt with its payments, signed by the location's TSE (ADR 0090). */
  @RequirePermission('pos.bills.print')
  @Idempotent()
  @Post('checkout')
  checkout(@Body(new ZodBody(checkoutRequestSchema)) body: CheckoutRequest): Promise<Receipt> {
    return this.checkouts.checkout(body);
  }

  /** A location's latest receipts (ADR 0091). */
  @RequirePermission('pos.bills.print')
  @Get('receipts')
  async receipts(
    @Query(new ZodQuery(receiptListQuerySchema)) query: { locationId: string },
  ): Promise<{ data: ReceiptSummary[] }> {
    return { data: await this.checkouts.list(query.locationId) };
  }

  @RequirePermission('pos.bills.print')
  @Get('receipts/:id')
  receipt(@Param('id', receiptId()) id: string): Promise<Receipt> {
    return this.checkouts.get(id);
  }

  /** Storno of a whole receipt (ADR 0091). */
  @RequirePermission('pos.bills.cancel')
  @Idempotent()
  @Post('receipts/:id/cancel')
  cancel(
    @Param('id', receiptId()) id: string,
    @Body(new ZodBody(cancelReceiptRequestSchema)) body: CancelReceiptRequest,
  ): Promise<Receipt> {
    return this.checkouts.cancel(id, body);
  }

  /** Cash put into or taken out of the till (ADR 0091). */
  @RequirePermission('pos.bills.print')
  @Idempotent()
  @Post('cash-movements')
  moveCash(
    @Body(new ZodBody(cashMovementRequestSchema)) body: CashMovementRequest,
  ): Promise<CashMovement> {
    return this.till.moveCash(body);
  }

  /** TSE transactions fiskaly has not signed yet (ADR 0091). */
  @RequirePermission('platform.settings.manage')
  @Get('transactions')
  async transactions(): Promise<{ data: FiscalTransactionIssue[] }> {
    return { data: await this.till.issues() };
  }

  @RequirePermission('platform.settings.manage')
  @IdempotencyExempt('signing again sends the same transaction; fiskaly answers the same')
  @Post('transactions/:id/retry')
  @HttpCode(200)
  retry(
    @Param('id', new ParseUUIDPipe({ exceptionFactory: () => tillErrors.transactionNotFound() }))
    id: string,
  ): Promise<{ state: 'pending' | 'signed' | 'failed' }> {
    return this.till.retry(id);
  }
}

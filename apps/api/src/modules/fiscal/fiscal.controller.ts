import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
  StreamableFile,
} from '@nestjs/common';
import type { Response } from 'express';
import {
  type CancelReceiptRequest,
  cancelReceiptRequestSchema,
  type CashMovement,
  type CashMovementRequest,
  cashMovementRequestSchema,
  type CheckoutRequest,
  checkoutRequestSchema,
  type Closing,
  type ClosingRequest,
  closingRequestSchema,
  type ExportRequest,
  exportRequestSchema,
  type FiscalExport,
  type FiscalTransactionIssue,
  type Receipt,
  type EmailReceiptRequest,
  emailReceiptRequestSchema,
  type EmailReceiptResponse,
  type ReceiptLink,
  type SellVoucherRequest,
  sellVoucherRequestSchema,
  type Voucher,
  type ReceiptSummary,
  type RefundReceiptRequest,
  refundReceiptRequestSchema,
} from '@durby/shared';
import { z } from 'zod';
import { RequireFeature } from '../../platform/config/entitlements';
import { ZodBody, ZodQuery } from '../../platform/http';
import { Idempotent, IdempotencyExempt } from '../../platform/idempotency';
import { RequirePermission } from '../../platform/rbac';
import { CheckoutService, checkoutErrors } from './checkout.service';
import { ClosingService, closingErrors } from './closing.service';
import { FiscalSetupService, type FiscalUnitView } from './fiscal-setup.service';
import { ReceiptLinkService } from './receipt-link.service';
import { VoucherService } from './voucher.service';
import { RefundService } from './refund.service';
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
    private readonly closings: ClosingService,
    private readonly refunds: RefundService,
    private readonly links: ReceiptLinkService,
    private readonly vouchers: VoucherService,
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
  @Idempotent({ completion: 'transaction' })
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
  @Idempotent({ completion: 'transaction' })
  @Post('receipts/:id/cancel')
  cancel(
    @Param('id', receiptId()) id: string,
    @Body(new ZodBody(cancelReceiptRequestSchema)) body: CancelReceiptRequest,
  ): Promise<Receipt> {
    return this.checkouts.cancel(id, body);
  }

  /** Partial refund of a sale (ADR 0093). */
  @RequirePermission('pos.bills.cancel')
  @Idempotent({ completion: 'transaction' })
  @Post('receipts/:id/refund')
  refund(
    @Param('id', receiptId()) id: string,
    @Body(new ZodBody(refundReceiptRequestSchema)) body: RefundReceiptRequest,
  ): Promise<Receipt> {
    return this.refunds.refund(id, body);
  }

  /** A digital receipt link for the guest (ADR 0093); a new link each time. */
  @RequirePermission('pos.bills.print')
  @IdempotencyExempt('each call makes a new link to the same receipt; nothing else changes')
  @Post('receipts/:id/link')
  @Header('Cache-Control', 'no-store')
  link(@Param('id', receiptId()) id: string): Promise<ReceiptLink> {
    return this.links.create(id);
  }

  /** Sell a multi-purpose voucher (ADR 0095): its receipt carries the code. */
  @RequirePermission('pos.bills.print')
  @Idempotent({ completion: 'transaction' })
  @Post('vouchers')
  sellVoucher(
    @Body(new ZodBody(sellVoucherRequestSchema)) body: SellVoucherRequest,
  ): Promise<Receipt> {
    return this.vouchers.sell(body);
  }

  /** A voucher by its code: balance and expiry (ADR 0095). */
  @RequirePermission('pos.bills.print')
  @Get('vouchers/:code')
  @Header('Cache-Control', 'no-store')
  voucher(@Param('code') code: string): Promise<Voucher> {
    return this.vouchers.lookUp(code);
  }

  /** The digital receipt by email (ADR 0093); the address is not stored. */
  @RequirePermission('pos.bills.print')
  @IdempotencyExempt('each call sends one mail with a new link; no data changes but the link')
  @Post('receipts/:id/email')
  @Header('Cache-Control', 'no-store')
  email(
    @Param('id', receiptId()) id: string,
    @Body(new ZodBody(emailReceiptRequestSchema)) body: EmailReceiptRequest,
  ): Promise<EmailReceiptResponse> {
    return this.links.email(id, body);
  }

  /** Cash put into or taken out of the till (ADR 0091). */
  @RequirePermission('pos.bills.print')
  @Idempotent({ completion: 'transaction' })
  @Post('cash-movements')
  moveCash(
    @Body(new ZodBody(cashMovementRequestSchema)) body: CashMovementRequest,
  ): Promise<CashMovement> {
    return this.till.moveCash(body);
  }

  /** Closes the day of a location's till (Kassenabschluss, ADR 0092) and answers its Z-Bon. */
  @RequirePermission('pos.bills.print')
  @Idempotent()
  @Post('closings')
  close(@Body(new ZodBody(closingRequestSchema)) body: ClosingRequest): Promise<Closing> {
    return this.closings.close(body.locationId);
  }

  @RequirePermission('pos.bills.print')
  @Get('closings')
  async closingList(
    @Query(new ZodQuery(receiptListQuerySchema)) query: { locationId: string },
  ): Promise<{ data: Closing[] }> {
    return { data: await this.closings.list(query.locationId) };
  }

  @RequirePermission('pos.bills.print')
  @Get('closings/:id')
  closing(
    @Param('id', new ParseUUIDPipe({ exceptionFactory: () => closingErrors.notFound() }))
    id: string,
  ): Promise<Closing> {
    return this.closings.get(id);
  }

  /** A DSFinV-K export for the tax office, made by fiskaly (ADR 0092). */
  @RequirePermission('platform.settings.manage')
  @Idempotent()
  @Post('exports')
  requestExport(
    @Body(new ZodBody(exportRequestSchema)) body: ExportRequest,
  ): Promise<FiscalExport> {
    return this.closings.requestExport(body);
  }

  @RequirePermission('platform.settings.manage')
  @Get('exports')
  async exportList(
    @Query(new ZodQuery(receiptListQuerySchema)) query: { locationId: string },
  ): Promise<{ data: FiscalExport[] }> {
    return { data: await this.closings.exports(query.locationId) };
  }

  @RequirePermission('platform.settings.manage')
  @Get('exports/:id/file')
  async exportFile(
    @Param('id', new ParseUUIDPipe({ exceptionFactory: () => closingErrors.exportNotFound() }))
    id: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const file = await this.closings.download(id);
    res.setHeader('Content-Disposition', `attachment; filename="${file.name}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return new StreamableFile(file.data, { type: 'application/x-tar', length: file.data.length });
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

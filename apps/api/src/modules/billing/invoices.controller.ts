import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
  StreamableFile,
} from '@nestjs/common';
import {
  type CreateCreditNoteRequest,
  createCreditNoteRequestSchema,
  type Invoice,
  type InvoiceListResponse,
  type ListInvoicesQuery,
  listInvoicesQuerySchema,
  type RecordPaymentRequest,
  recordPaymentRequestSchema,
  type ReversePaymentRequest,
  reversePaymentRequestSchema,
  type SaveInvoiceRequest,
  saveInvoiceRequestSchema,
  type SendInvoiceRequest,
  sendInvoiceRequestSchema,
} from '@durby/shared';
import type { Response } from 'express';
import { RequireFeature } from '../../platform/config/entitlements';
import { ZodBody, ZodQuery } from '../../platform/http';
import { Idempotent } from '../../platform/idempotency';
import { RequirePermission } from '../../platform/rbac';
import { billingErrors } from './billing-errors';
import { InvoicesService } from './invoices.service';

const Id = () =>
  Param('id', new ParseUUIDPipe({ exceptionFactory: billingErrors.invoiceNotFound }));

/** /api/v1/billing/invoices (docs/modules/billing.md → Invoices, ADR 0102). */
@RequireFeature('billing')
@Controller('billing/invoices')
export class InvoicesController {
  constructor(private readonly invoices: InvoicesService) {}

  @RequirePermission('billing.invoices.read')
  @Get()
  list(
    @Query(new ZodQuery(listInvoicesQuerySchema)) query: ListInvoicesQuery,
  ): Promise<InvoiceListResponse> {
    return this.invoices.list(query);
  }

  @RequirePermission('billing.invoices.read')
  @Get(':id')
  get(@Id() id: string): Promise<Invoice> {
    return this.invoices.get(id);
  }

  @RequirePermission('billing.invoices.read')
  @Get(':id/pdf')
  async pdf(@Id() id: string, @Res({ passthrough: true }) res: Response): Promise<StreamableFile> {
    const { name, data } = await this.invoices.pdf(id);
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return new StreamableFile(data, { type: 'application/pdf', length: data.length });
  }

  /** The XRechnung (docs/modules/billing.md → E-invoices). */
  @RequirePermission('billing.invoices.read')
  @Get(':id/xml')
  async xml(@Id() id: string, @Res({ passthrough: true }) res: Response): Promise<StreamableFile> {
    const { name, data } = await this.invoices.xml(id);
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return new StreamableFile(data, { type: 'application/xml', length: data.length });
  }

  @RequirePermission('billing.invoices.create')
  @Idempotent({ completion: 'transaction' })
  @Post()
  create(@Body(new ZodBody(saveInvoiceRequestSchema)) body: SaveInvoiceRequest): Promise<Invoice> {
    return this.invoices.create(body);
  }

  @RequirePermission('billing.invoices.edit')
  @Idempotent()
  @Patch(':id')
  update(
    @Id() id: string,
    @Body(new ZodBody(saveInvoiceRequestSchema)) body: SaveInvoiceRequest,
  ): Promise<Invoice> {
    return this.invoices.update(id, body);
  }

  /** Drafts only. */
  @RequirePermission('billing.invoices.edit')
  @Idempotent()
  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@Id() id: string): Promise<void> {
    return this.invoices.remove(id);
  }

  @RequirePermission('billing.invoices.edit')
  @Idempotent({ completion: 'transaction' })
  @Post(':id/issue')
  @HttpCode(HttpStatus.OK)
  issue(@Id() id: string): Promise<Invoice> {
    return this.invoices.issue(id);
  }

  /** The Delete box: a credit note takes an invoice back. */
  @RequirePermission('billing.invoices.delete')
  @Idempotent({ completion: 'transaction' })
  @Post(':id/credit-notes')
  credit(
    @Id() id: string,
    @Body(new ZodBody(createCreditNoteRequestSchema)) body: CreateCreditNoteRequest,
  ): Promise<Invoice> {
    return this.invoices.credit(id, body);
  }

  @RequirePermission('billing.invoices.edit')
  @Idempotent({ completion: 'transaction' })
  @Post(':id/send')
  @HttpCode(HttpStatus.OK)
  send(
    @Id() id: string,
    @Body(new ZodBody(sendInvoiceRequestSchema)) body: SendInvoiceRequest,
  ): Promise<Invoice> {
    return this.invoices.send(id, body.email);
  }

  @RequirePermission('billing.invoices.edit')
  @Idempotent({ completion: 'transaction' })
  @Post(':id/payments')
  @HttpCode(HttpStatus.OK)
  recordPayment(
    @Id() id: string,
    @Body(new ZodBody(recordPaymentRequestSchema)) body: RecordPaymentRequest,
  ): Promise<Invoice> {
    return this.invoices.recordPayment(id, body);
  }

  @RequirePermission('billing.invoices.edit')
  @Idempotent({ completion: 'transaction' })
  @Post(':id/payments/:paymentId/reverse')
  @HttpCode(HttpStatus.OK)
  reversePayment(
    @Id() id: string,
    @Param('paymentId', new ParseUUIDPipe({ exceptionFactory: billingErrors.paymentNotFound }))
    paymentId: string,
    @Body(new ZodBody(reversePaymentRequestSchema)) body: ReversePaymentRequest,
  ): Promise<Invoice> {
    return this.invoices.reversePayment(id, paymentId, body);
  }
}

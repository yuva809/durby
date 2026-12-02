import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { type CheckoutRequest, checkoutRequestSchema, type Receipt } from '@durby/shared';
import { z } from 'zod';
import { RequireFeature } from '../../platform/config/entitlements';
import { ZodBody } from '../../platform/http';
import { Idempotent, IdempotencyExempt } from '../../platform/idempotency';
import { RequirePermission } from '../../platform/rbac';
import { CheckoutService, checkoutErrors } from './checkout.service';
import { FiscalSetupService, type FiscalUnitView } from './fiscal-setup.service';

const enableSchema = z.strictObject({ locationId: z.uuid() });

/**
 * /api/v1/fiscal (docs/modules/fiscal.md, ADR 0090): each location's TSE. Switching one on runs the fiskaly setup;
 * calling it again continues a setup that stopped, so it is safe to repeat without an idempotency key.
 */
@RequireFeature('pos')
@Controller('fiscal')
export class FiscalController {
  constructor(
    private readonly setup: FiscalSetupService,
    private readonly checkouts: CheckoutService,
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

  @RequirePermission('pos.bills.print')
  @Get('receipts/:id')
  receipt(
    @Param('id', new ParseUUIDPipe({ exceptionFactory: () => checkoutErrors.receiptNotFound() }))
    id: string,
  ): Promise<Receipt> {
    return this.checkouts.get(id);
  }
}

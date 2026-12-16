import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import {
  type BillingCustomer,
  type BillingCustomerListResponse,
  type CreateBillingCustomerRequest,
  createBillingCustomerRequestSchema,
  type ListBillingCustomersQuery,
  listBillingCustomersQuerySchema,
  type UpdateBillingCustomerRequest,
  updateBillingCustomerRequestSchema,
} from '@durby/shared';
import { RequireFeature } from '../../platform/config/entitlements';
import { ZodBody, ZodQuery } from '../../platform/http';
import { Idempotent } from '../../platform/idempotency';
import { RequirePermission } from '../../platform/rbac';
import { billingErrors } from './billing-errors';
import { BillingCustomersService } from './customers.service';

/** /api/v1/billing (docs/modules/billing.md, ADR 0101). */
@RequireFeature('billing')
@Controller('billing')
export class BillingController {
  constructor(private readonly customers: BillingCustomersService) {}

  @RequirePermission('billing.customers.read')
  @Get('customers')
  async list(
    @Query(new ZodQuery(listBillingCustomersQuerySchema)) query: ListBillingCustomersQuery,
  ): Promise<BillingCustomerListResponse> {
    return { data: await this.customers.list(query) };
  }

  @RequirePermission('billing.customers.create')
  @Idempotent({ completion: 'transaction' })
  @Post('customers')
  create(
    @Body(new ZodBody(createBillingCustomerRequestSchema)) body: CreateBillingCustomerRequest,
  ): Promise<BillingCustomer> {
    return this.customers.create(body);
  }

  @RequirePermission('billing.customers.edit')
  @Idempotent()
  @Patch('customers/:id')
  update(
    @Param('id', new ParseUUIDPipe({ exceptionFactory: billingErrors.customerNotFound }))
    id: string,
    @Body(new ZodBody(updateBillingCustomerRequestSchema)) body: UpdateBillingCustomerRequest,
  ): Promise<BillingCustomer> {
    return this.customers.update(id, body);
  }
}

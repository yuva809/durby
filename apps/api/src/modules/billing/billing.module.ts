import { Module } from '@nestjs/common';
import { BillingController } from './billing.controller';
import { BillingCustomersService } from './customers.service';

/** Billing (docs/modules/billing.md, ADR 0101): invoices to other businesses; so far, its customers. */
@Module({ controllers: [BillingController], providers: [BillingCustomersService] })
export class BillingModule {}

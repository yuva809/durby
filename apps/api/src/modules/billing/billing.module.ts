import { Module } from '@nestjs/common';
import { OrganizationModule } from '../../platform/organization';
import { BillingController } from './billing.controller';
import { BillingCustomersService } from './customers.service';
import { InvoiceMailHandler } from './invoice-mail.handler';
import { InvoicesController } from './invoices.controller';
import { InvoicesService } from './invoices.service';

/** Billing (docs/modules/billing.md, ADR 0101, 0102): invoices to other businesses and their customers. */
@Module({
  imports: [OrganizationModule],
  controllers: [BillingController, InvoicesController],
  providers: [BillingCustomersService, InvoicesService, InvoiceMailHandler],
})
export class BillingModule {}

import { Controller, Get, Query } from '@nestjs/common';
import {
  type TicketPrinting,
  type TicketPrintingQuery,
  ticketPrintingQuerySchema,
} from '@durby/shared';
import { RequireFeature } from '../../platform/config/entitlements';
import { ZodQuery } from '../../platform/http';
import { RequirePermission } from '../../platform/rbac';
import { TicketPrintingService } from './ticket-printing.service';

/**
 * Printing kitchen and bar tickets from the ordering device (ADR 0104, docs/modules/pos.md → Offline orders). The
 * guard checks the key for some location; the service checks it at the requested one.
 */
@RequireFeature('pos')
@Controller('pos')
export class TicketPrintingController {
  constructor(private readonly ticketPrinting: TicketPrintingService) {}

  @RequirePermission('pos.orders.take')
  @Get('ticket-printing')
  get(
    @Query(new ZodQuery(ticketPrintingQuerySchema)) query: TicketPrintingQuery,
  ): Promise<TicketPrinting> {
    return this.ticketPrinting.at(query.locationId);
  }
}

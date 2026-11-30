import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import {
  type ListStockCountsQuery,
  listStockCountsQuerySchema,
  type PutStockCountLineRequest,
  putStockCountLineRequestSchema,
  type StartStockCountRequest,
  startStockCountRequestSchema,
  type StockCount,
  type StockCountSummary,
} from '@durby/shared';
import { RequireFeature } from '../../platform/config/entitlements';
import { ZodBody, ZodQuery } from '../../platform/http';
import { Idempotent } from '../../platform/idempotency';
import { RequirePermission } from '../../platform/rbac';
import { StockCountsService } from './counts.service';
import { inventoryErrors } from './inventory-errors';

const countId = new ParseUUIDPipe({ exceptionFactory: () => inventoryErrors.stockCountNotFound() });
const itemId = new ParseUUIDPipe({
  exceptionFactory: () => inventoryErrors.stockCountLineNotFound(),
});

/**
 * /api/v1/inventory/counts (docs/modules/inventory.md → Stock counts). Every route needs inventory.stock.adjust; the
 * service checks it at the count's warehouse. Starting, submitting, approving and cancelling append or decide, so
 * their idempotency key completes in the business transaction; a line's count is set-state.
 */
@RequireFeature('inventory')
@RequirePermission('inventory.stock.adjust')
@Controller('inventory/counts')
export class StockCountsController {
  constructor(private readonly counts: StockCountsService) {}

  @Get()
  async list(
    @Query(new ZodQuery(listStockCountsQuerySchema)) query: ListStockCountsQuery,
  ): Promise<{ data: StockCountSummary[] }> {
    return { data: await this.counts.list(query) };
  }

  @Get(':id')
  get(@Param('id', countId) id: string): Promise<StockCount> {
    return this.counts.get(id);
  }

  @Idempotent({ completion: 'transaction' })
  @Post()
  start(
    @Body(new ZodBody(startStockCountRequestSchema)) body: StartStockCountRequest,
  ): Promise<StockCount> {
    return this.counts.start(body);
  }

  @Idempotent()
  @Put(':id/lines/:itemId')
  putLine(
    @Param('id', countId) id: string,
    @Param('itemId', itemId) item: string,
    @Body(new ZodBody(putStockCountLineRequestSchema)) body: PutStockCountLineRequest,
  ): Promise<StockCount> {
    return this.counts.putLine(id, item, body);
  }

  @Idempotent({ completion: 'transaction' })
  @Post(':id/submit')
  submit(@Param('id', countId) id: string): Promise<StockCount> {
    return this.counts.submit(id);
  }

  @Idempotent({ completion: 'transaction' })
  @Post(':id/approve')
  approve(@Param('id', countId) id: string): Promise<StockCount> {
    return this.counts.approve(id);
  }

  @Idempotent({ completion: 'transaction' })
  @Post(':id/cancel')
  cancel(@Param('id', countId) id: string): Promise<StockCount> {
    return this.counts.cancel(id);
  }
}

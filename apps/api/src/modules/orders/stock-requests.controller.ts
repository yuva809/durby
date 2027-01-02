import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import {
  type ApproveStockRequest,
  approveStockRequestSchema,
  type AssignDriver,
  assignDriverSchema,
  type CreateStockRequest,
  createStockRequestSchema,
  type ListStockRequestsQuery,
  listStockRequestsQuerySchema,
  type PackStockRequest,
  packStockRequestSchema,
  type ReceiveStockRequest,
  receiveStockRequestSchema,
  type RequestsHintsResponse,
  type RequestsOverviewQuery,
  requestsOverviewQuerySchema,
  type RequestsOverviewResponse,
  type RequestAvailability,
  type RequestDriver,
  type RequestDestination,
  type RequestWarehouse,
  type StockRequest,
  type StockRequestNote,
  stockRequestNoteSchema,
  type StockRequestSummary,
} from '@durby/shared';
import { Authenticated } from '../../platform/auth';
import { RequireFeature } from '../../platform/config/entitlements';
import { ZodBody, ZodQuery } from '../../platform/http';
import { Idempotent } from '../../platform/idempotency';
import { RequirePermission } from '../../platform/rbac';
import { ordersErrors } from './orders-errors';
import { RequestsOverviewService } from './requests-overview.service';
import { StockRequestsService } from './stock-requests.service';

const requestId = new ParseUUIDPipe({ exceptionFactory: () => ordersErrors.requestNotFound() });
const warehouseId = new ParseUUIDPipe({ exceptionFactory: () => ordersErrors.warehouseNotFound() });

/**
 * /api/v1/stock-requests (docs/modules/orders.md → Branch requests, ADR 0045). Who may do what depends on the request
 * (its branch, its source warehouse, its driver): the route names the key, the service checks it at the right location
 * (reading is in StockRequestReadsController below); every step completes its idempotency key in the business
 * transaction (rule 8).
 */
@RequireFeature('orders')
@Controller('stock-requests')
export class StockRequestsController {
  constructor(
    private readonly requests: StockRequestsService,
    private readonly figures: RequestsOverviewService,
  ) {}

  /** Who orders what, how fast and how complete (ADR 0112). */
  @RequirePermission('orders.requests.approve')
  @Get('overview')
  overview(
    @Query(new ZodQuery(requestsOverviewQuerySchema)) query: RequestsOverviewQuery,
  ): Promise<RequestsOverviewResponse> {
    return this.figures.overview(query);
  }

  /** What needs a look now (ADR 0113). */
  @RequirePermission('orders.requests.approve')
  @Get('hints')
  hints(): Promise<RequestsHintsResponse> {
    return this.figures.hints();
  }

  @RequirePermission('orders.requests.create')
  @Get('warehouses')
  async warehouses(): Promise<{ data: RequestWarehouse[] }> {
    return { data: await this.requests.warehouses() };
  }

  /** The branches the caller may request for, with their warehouse or none yet (ADR 0053). */
  @RequirePermission('orders.requests.create')
  @Get('destinations')
  async destinations(): Promise<{ data: RequestDestination[] }> {
    return { data: await this.requests.destinations() };
  }

  @RequirePermission('orders.requests.create')
  @Get('availability/:warehouseId')
  async availability(
    @Param('warehouseId', warehouseId) id: string,
  ): Promise<{ data: RequestAvailability[] }> {
    return { data: await this.requests.availability(id) };
  }

  @RequirePermission('orders.delivery.assign')
  @Get('drivers/:warehouseId')
  async drivers(@Param('warehouseId', warehouseId) id: string): Promise<{ data: RequestDriver[] }> {
    return { data: await this.requests.drivers(id) };
  }

  @RequirePermission('orders.requests.create')
  @Idempotent({ completion: 'transaction' })
  @Post()
  create(
    @Body(new ZodBody(createStockRequestSchema)) body: CreateStockRequest,
  ): Promise<StockRequest> {
    return this.requests.create(body);
  }

  @RequirePermission('orders.requests.create')
  @Idempotent({ completion: 'transaction' })
  @Post(':id/cancel')
  cancel(
    @Param('id', requestId) id: string,
    @Body(new ZodBody(stockRequestNoteSchema)) body: StockRequestNote,
  ): Promise<StockRequest> {
    return this.requests.cancel(id, body);
  }

  @RequirePermission('orders.requests.approve')
  @Idempotent({ completion: 'transaction' })
  @Post(':id/approve')
  approve(
    @Param('id', requestId) id: string,
    @Body(new ZodBody(approveStockRequestSchema)) body: ApproveStockRequest,
  ): Promise<StockRequest> {
    return this.requests.approve(id, body);
  }

  @RequirePermission('orders.requests.approve')
  @Idempotent({ completion: 'transaction' })
  @Post(':id/reject')
  reject(
    @Param('id', requestId) id: string,
    @Body(new ZodBody(stockRequestNoteSchema)) body: StockRequestNote,
  ): Promise<StockRequest> {
    return this.requests.reject(id, body);
  }

  @RequirePermission('orders.picking.use')
  @Idempotent({ completion: 'transaction' })
  @Post(':id/start-picking')
  startPicking(@Param('id', requestId) id: string): Promise<StockRequest> {
    return this.requests.startPicking(id);
  }

  @RequirePermission('orders.picking.use')
  @Idempotent({ completion: 'transaction' })
  @Post(':id/pack')
  pack(
    @Param('id', requestId) id: string,
    @Body(new ZodBody(packStockRequestSchema)) body: PackStockRequest,
  ): Promise<StockRequest> {
    return this.requests.pack(id, body);
  }

  @RequirePermission('orders.delivery.assign')
  @Idempotent({ completion: 'transaction' })
  @Post(':id/driver')
  assignDriver(
    @Param('id', requestId) id: string,
    @Body(new ZodBody(assignDriverSchema)) body: AssignDriver,
  ): Promise<StockRequest> {
    return this.requests.assignDriver(id, body.driverUserId);
  }

  /** The assigned driver, or whoever assigns drivers at the source (the service checks). */
  @RequirePermission('orders.delivery.use')
  @Idempotent({ completion: 'transaction' })
  @Post(':id/pick-up')
  pickUp(@Param('id', requestId) id: string): Promise<StockRequest> {
    return this.requests.pickUp(id);
  }

  @RequirePermission('orders.delivery.use')
  @Idempotent({ completion: 'transaction' })
  @Post(':id/deliver')
  deliver(
    @Param('id', requestId) id: string,
    @Body(new ZodBody(stockRequestNoteSchema)) body: StockRequestNote,
  ): Promise<StockRequest> {
    return this.requests.deliver(id, body);
  }

  @RequirePermission('orders.requests.receive')
  @Idempotent({ completion: 'transaction' })
  @Post(':id/receive')
  receive(
    @Param('id', requestId) id: string,
    @Body(new ZodBody(receiveStockRequestSchema)) body: ReceiveStockRequest,
  ): Promise<StockRequest> {
    return this.requests.receive(id, body);
  }
}

/**
 * The reads (ADR 0045): @Authenticated(), because who sees a request depends on the request (its branch, its source
 * warehouse, approvers, its driver) and the service filters. @RequireFeature works only with @RequirePermission (ADR
 * 0009, refused at boot otherwise), so these live outside the class-level marker above and the service checks the
 * `orders` feature itself. Registered after StockRequestsController, so `:id` never shadows its fixed paths.
 */
@Controller('stock-requests')
export class StockRequestReadsController {
  constructor(private readonly requests: StockRequestsService) {}

  /** What the caller can see: their branch's, their warehouse's, all for approvers, `mine=true` for a driver. */
  @Authenticated()
  @Get()
  async list(
    @Query(new ZodQuery(listStockRequestsQuerySchema)) query: ListStockRequestsQuery,
  ): Promise<{ data: StockRequestSummary[] }> {
    return { data: await this.requests.list(query) };
  }

  @Authenticated()
  @Get(':id')
  get(@Param('id', requestId) id: string): Promise<StockRequest> {
    return this.requests.get(id);
  }
}

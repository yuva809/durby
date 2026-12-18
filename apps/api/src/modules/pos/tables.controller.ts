import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  createDiningTableRequestSchema,
  type CreateDiningTableRequest,
  type DiningTable,
  type DiningTableListResponse,
  listDiningTablesQuerySchema,
  type ListDiningTablesQuery,
  updateDiningTableRequestSchema,
  type UpdateDiningTableRequest,
} from '@durby/shared';
import { RequireFeature } from '../../platform/config/entitlements';
import { ZodBody, ZodQuery } from '../../platform/http';
import { Idempotent } from '../../platform/idempotency';
import { RequirePermission } from '../../platform/rbac';
import { posErrors } from './pos-errors';
import { TablesService } from './tables.service';

/**
 * /api/v1/pos/tables (docs/modules/pos.md → Step 1). The guard checks the key for some location;
 * the service checks it at the table's location. Creates complete their idempotency key in the
 * business transaction (rule 8).
 */
@RequireFeature('pos')
@Controller('pos/tables')
export class TablesController {
  constructor(private readonly tables: TablesService) {}

  @RequirePermission('pos.tables.read')
  @Get()
  async list(
    @Query(new ZodQuery(listDiningTablesQuerySchema)) query: ListDiningTablesQuery,
  ): Promise<DiningTableListResponse> {
    return { data: await this.tables.list(query) };
  }

  @RequirePermission('pos.tables.create')
  @Idempotent({ completion: 'transaction' })
  @Post()
  create(
    @Body(new ZodBody(createDiningTableRequestSchema)) body: CreateDiningTableRequest,
  ): Promise<DiningTable> {
    return this.tables.create(body);
  }

  @RequirePermission('pos.tables.edit')
  @Idempotent()
  @Patch(':id')
  update(
    @Param('id', new ParseUUIDPipe({ exceptionFactory: posErrors.tableNotFound })) id: string,
    @Body(new ZodBody(updateDiningTableRequestSchema)) body: UpdateDiningTableRequest,
  ): Promise<DiningTable> {
    return this.tables.update(id, body);
  }

  /** A new QR menu token; a replay returns the same one (ADR 0026). */
  @RequirePermission('pos.tables.edit')
  @Idempotent()
  @Post(':id/menu-token')
  rotateMenuToken(
    @Param('id', new ParseUUIDPipe({ exceptionFactory: posErrors.tableNotFound })) id: string,
  ): Promise<DiningTable> {
    return this.tables.rotateMenuToken(id);
  }

  /** The table is clean again (docs/modules/pos.md → Table states); cleaning a clean table changes nothing. */
  @RequirePermission('pos.orders.take')
  @Idempotent()
  @Post(':id/cleaned')
  @HttpCode(HttpStatus.NO_CONTENT)
  cleaned(
    @Param('id', new ParseUUIDPipe({ exceptionFactory: posErrors.tableNotFound })) id: string,
  ): Promise<void> {
    return this.tables.cleaned(id);
  }
}

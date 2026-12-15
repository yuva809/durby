import { Body, Controller, Get, HttpCode, HttpStatus, Post, Query } from '@nestjs/common';
import {
  type AvailabilityQuery,
  availabilityQuerySchema,
  type AvailabilityResponse,
  type SetAvailabilityRequest,
  setAvailabilityRequestSchema,
  type SetAvailabilityResponse,
} from '@durby/shared';
import { RequireFeature } from '../../platform/config/entitlements';
import { ZodBody, ZodQuery } from '../../platform/http';
import { Idempotent } from '../../platform/idempotency';
import { RequirePermission } from '../../platform/rbac';
import { AvailabilityService } from './availability.service';

/** /api/v1/catalog/availability (docs/modules/catalog.md → Sold out, ADR 0097). */
@RequireFeature('catalog')
@Controller('catalog/availability')
export class AvailabilityController {
  constructor(private readonly availability: AvailabilityService) {}

  @RequirePermission('catalog.availability.edit')
  @Get()
  async list(
    @Query(new ZodQuery(availabilityQuerySchema)) query: AvailabilityQuery,
  ): Promise<AvailabilityResponse> {
    return { data: await this.availability.list(query.locationId) };
  }

  /** Appends a mark: the result is stored with the key in the transaction (rule 8). */
  @RequirePermission('catalog.availability.edit')
  @Idempotent({ completion: 'transaction' })
  @Post()
  @HttpCode(HttpStatus.OK)
  set(
    @Body(new ZodBody(setAvailabilityRequestSchema)) body: SetAvailabilityRequest,
  ): Promise<SetAvailabilityResponse> {
    return this.availability.set(body);
  }
}

import { Controller, Get, Query } from '@nestjs/common';
import {
  type LivePlansQuery,
  livePlansQuerySchema,
  type LivePlansResponse,
  type ReservationsFloorQuery,
  reservationsFloorQuerySchema,
  type ReservationsFloorResponse,
} from '@durby/shared';
import { RequireFeature } from '../../platform/config/entitlements';
import { ZodQuery } from '../../platform/http';
import { RequirePermission } from '../../platform/rbac';
import { FloorService } from './floor.service';

/** The host floor (docs/modules/reservations.md → Derived floor state). The service checks the key at the location. */
@RequireFeature('reservations')
@Controller('reservations')
export class FloorController {
  constructor(private readonly floor: FloorService) {}

  @RequirePermission('reservations.bookings.read')
  @Get('floor')
  async get(
    @Query(new ZodQuery(reservationsFloorQuerySchema)) query: ReservationsFloorQuery,
  ): Promise<ReservationsFloorResponse> {
    return this.floor.floor(query);
  }

  /** The published floor plans for the host map: layout only, never orders (Host map). */
  @RequirePermission('reservations.bookings.read')
  @Get('floor/plans')
  async plans(
    @Query(new ZodQuery(livePlansQuerySchema)) query: LivePlansQuery,
  ): Promise<LivePlansResponse> {
    return this.floor.plans(query);
  }
}

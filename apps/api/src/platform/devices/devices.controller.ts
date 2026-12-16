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
} from '@nestjs/common';
import {
  type DeviceListResponse,
  type UpdateDeviceRequest,
  updateDeviceRequestSchema,
} from '@durby/shared';
import { AuthContext, DeviceRegistry } from '../auth';
import { ZodBody } from '../http';
import { Idempotent } from '../markers';
import { RequirePermission } from '../rbac';

/** /api/v1/devices (docs/platform/auth.md → Devices, ADR 0100). */
@Controller('devices')
export class DevicesController {
  constructor(
    private readonly devices: DeviceRegistry,
    private readonly auth: AuthContext,
  ) {}

  @RequirePermission('platform.devices.read')
  @Get()
  async list(): Promise<DeviceListResponse> {
    return { data: await this.devices.list(this.auth.require()) };
  }

  @RequirePermission('platform.devices.edit')
  @Idempotent()
  @Patch(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  rename(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodBody(updateDeviceRequestSchema)) body: UpdateDeviceRequest,
  ): Promise<void> {
    return this.devices.rename(id, body.name);
  }

  @RequirePermission('platform.devices.edit')
  @Idempotent()
  @Post(':id/sign-out')
  @HttpCode(HttpStatus.NO_CONTENT)
  signOut(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.devices.signOut(id);
  }
}

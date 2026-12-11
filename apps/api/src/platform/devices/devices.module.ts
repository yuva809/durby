import { Module } from '@nestjs/common';
import { DevicesController } from './devices.controller';

/** Settings → Devices (ADR 0100). The registry itself is part of platform/auth: it lives off sign-ins. */
@Module({ controllers: [DevicesController] })
export class DevicesModule {}

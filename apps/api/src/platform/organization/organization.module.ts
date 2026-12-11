import { Module } from '@nestjs/common';
import { BusinessProfileService } from './business-profile.service';
import { LocationsController } from './locations.controller';
import { LocationsService } from './locations.service';
import { OrganizationController } from './organization.controller';
import { OrganizationService } from './organization.service';

/**
 * The organization's profile and structure (docs/platform/web-shell.md → Organization profile,
 * Locations). Depends on tenancy, rbac, audit and idempotency.
 */
@Module({
  controllers: [LocationsController, OrganizationController],
  providers: [BusinessProfileService, LocationsService, OrganizationService],
  exports: [BusinessProfileService, OrganizationService],
})
export class OrganizationModule {}

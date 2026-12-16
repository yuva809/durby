import { Body, Controller, Get, Patch } from '@nestjs/common';
import {
  type BusinessProfile,
  type Organization,
  type UpdateBusinessProfileRequest,
  updateBusinessProfileRequestSchema,
  type UpdateOrganizationRequest,
  updateOrganizationRequestSchema,
} from '@durby/shared';
import { ZodBody } from '../http';
import { Idempotent } from '../markers';
import { RequirePermission } from '../rbac';
import { BusinessProfileService } from './business-profile.service';
import { OrganizationService } from './organization.service';

/** /api/v1/organization: the token's own organization (docs/platform/web-shell.md → Organization profile). */
@Controller('organization')
export class OrganizationController {
  constructor(
    private readonly organizations: OrganizationService,
    private readonly businessProfiles: BusinessProfileService,
  ) {}

  /** Naturally idempotent: the same name again writes nothing. */
  @RequirePermission('platform.org.manage')
  @Idempotent()
  @Patch()
  update(
    @Body(new ZodBody(updateOrganizationRequestSchema)) body: UpdateOrganizationRequest,
  ): Promise<Organization> {
    return this.organizations.rename(body.name);
  }

  /** What invoices say about the organization (ADR 0101). */
  @RequirePermission('platform.businessProfile.read')
  @Get('business-profile')
  businessProfile(): Promise<BusinessProfile> {
    return this.businessProfiles.get();
  }

  @RequirePermission('platform.businessProfile.edit')
  @Idempotent()
  @Patch('business-profile')
  updateBusinessProfile(
    @Body(new ZodBody(updateBusinessProfileRequestSchema)) body: UpdateBusinessProfileRequest,
  ): Promise<BusinessProfile> {
    return this.businessProfiles.update(body);
  }
}

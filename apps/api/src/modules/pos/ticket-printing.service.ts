import { Inject, Injectable } from '@nestjs/common';
import type { SettingKey, SettingValue, TicketPrinting } from '@durby/shared';
import { type ResolvedSettings, SettingsService } from '../../platform/config/settings';
import { AccessService } from '../../platform/rbac';
import { TENANT_PRISMA, type TenantPrismaClient } from '../../platform/tenancy';
import { posErrors } from './pos-errors';
import { PrintersService } from './printers.service';

/**
 * What a device that takes orders needs to print kitchen and bar tickets itself (ADR 0104): the setting
 * `pos.ticketsFromOrderingDevice`, the processing switches, the ticket text and the location's printers that are on and
 * serve a station. For those who take orders there (`pos.orders.take` at that location); a location they can't take
 * orders at doesn't exist for them.
 */
@Injectable()
export class TicketPrintingService {
  constructor(
    @Inject(TENANT_PRISMA) private readonly db: TenantPrismaClient,
    private readonly access: AccessService,
    private readonly settings: SettingsService,
    private readonly printers: PrintersService,
  ) {}

  async at(locationId: string): Promise<TicketPrinting> {
    if (!(await this.access.can('pos.orders.take', { locationId }))) {
      throw posErrors.locationNotFound();
    }
    return this.db.$transaction(async (tx) => {
      const location = await tx.location.findUnique({
        where: { id: locationId },
        select: { id: true },
      });
      if (!location) throw posErrors.locationNotFound();
      const resolved = await this.settings.all({ locationId }, tx);
      const printers = await this.printers.listIn(tx, locationId);
      return {
        mode: setting(resolved, 'pos.ticketsFromOrderingDevice'),
        processing: {
          kitchen: setting(resolved, 'pos.kitchenProcessing'),
          bar: setting(resolved, 'pos.barProcessing'),
        },
        ticketText: setting(resolved, 'pos.ticketText'),
        printers: printers.filter((p) => p.enabled && p.stations.length > 0),
      };
    });
  }
}

/** A resolved value; every registered key resolves (code default at the latest). */
function setting<K extends SettingKey>(resolved: ResolvedSettings, key: K): SettingValue<K> {
  return resolved.get(key)?.value as SettingValue<K>;
}

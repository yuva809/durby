import { floorPlanLayoutSchema, type LivePlan } from '@durby/shared';
import type { TenantTransactionClient } from '../../platform/tenancy';

/**
 * The published plan of each of a location's areas, in area order (ADR 0073). Layout only: table ids, boxes and
 * pieces, never orders. No permission check: pos's floor route and its read port (PosFloorReader) check their own key.
 */
export async function readLivePlans(
  tx: TenantTransactionClient,
  locationId: string,
): Promise<LivePlan[]> {
  const areas = await tx.diningArea.findMany({
    where: { locationId },
    select: { id: true, name: true },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }, { id: 'asc' }],
  });
  const plans: LivePlan[] = [];
  for (const area of areas) {
    const found = await tx.posFloorPlanPublication.findFirst({
      where: { areaId: area.id },
      select: { version: { select: { version: true, layout: true } } },
      orderBy: { seq: 'desc' },
    });
    if (found) {
      plans.push({
        areaId: area.id,
        areaName: area.name,
        version: found.version.version,
        // Stored layouts were validated when written; parsing again keeps the type honest.
        layout: floorPlanLayoutSchema.parse(found.version.layout),
      });
    }
  }
  return plans;
}

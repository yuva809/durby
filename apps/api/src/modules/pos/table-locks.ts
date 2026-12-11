import type { TenantTransactionClient } from '../../platform/tenancy';

/**
 * Locks tables in service against archiving until the caller's transaction ends (`FOR KEY SHARE`, docs/modules/pos.md →
 * D1 publish race): publishing takes `FOR UPDATE` on the tables it archives, so either this waits for the publish and
 * then no longer finds an archived table, or the publish waits for this and sees what the caller wrote. False when a
 * table is unknown or archived. Ids in order, so two callers never lock in opposite orders.
 */
export async function holdTablesInService(
  tx: TenantTransactionClient,
  tableIds: readonly string[],
): Promise<boolean> {
  const ids = [...new Set(tableIds)].sort();
  if (ids.length === 0) return true;
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM dining_tables
     WHERE id = ANY(${ids}::uuid[]) AND archived_at IS NULL
     ORDER BY id
       FOR KEY SHARE`;
  return rows.length === ids.length;
}

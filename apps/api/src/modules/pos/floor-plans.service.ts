import { Inject, Injectable } from '@nestjs/common';
import {
  type AreaFloorPlanResponse,
  BOOKING_FIELDS,
  type BookingField,
  FLOOR_PLAN_HISTORY,
  type FloorPlanLayout,
  floorPlanLayoutSchema,
  type FloorPlanVersion,
  type LivePlan,
  type PublishCheckResponse,
  type PublishFloorPlanRequest,
  type PublishFloorPlanResponse,
  type SaveFloorPlanRequest,
  type TableField,
  type TableInUseReason,
  type TableShape,
  seatsOfSides,
} from '@durby/shared';
import { Clock } from '../../platform/auth';
import { auditActor, AuditService, snapshot } from '../../platform/audit';
import { IdempotencyService } from '../../platform/idempotency';
import { AccessService, MemberNames } from '../../platform/rbac';
import {
  asTenantDb,
  TENANT_PRISMA,
  TenantContext,
  type TenantDb,
  type TenantPrismaClient,
  type TenantTransactionClient,
} from '../../platform/tenancy';
import { readLivePlans } from './live-plans';
import { isUniqueViolation, posErrors } from './pos-errors';
import { type TableBookingFields, type TableHookContext, TableHooks } from './table-hooks';
import { type PlanTableChange, TablesService } from './tables.service';

interface Area {
  id: string;
  locationId: string;
  name: string;
}

interface VersionRow {
  id: string;
  version: number;
  restoredFrom: number | null;
  layout: unknown;
}

const AREA_SELECT = { id: true, locationId: true, name: true } as const;
const VERSION_SELECT = { id: true, version: true, restoredFrom: true, layout: true } as const;

/**
 * Floor plans of areas (docs/modules/pos.md → Step 8, ADR 0073). Versions and publications are append-only; the newest
 * publication of an area is live. Writes lock the area's row, so they run one after the other per area. An area at a
 * location where the caller can't read tables doesn't exist for them (404).
 */
@Injectable()
export class FloorPlansService {
  constructor(
    @Inject(TENANT_PRISMA) private readonly db: TenantPrismaClient,
    private readonly tenantContext: TenantContext,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
    private readonly members: MemberNames,
    private readonly tables: TablesService,
    private readonly hooks: TableHooks,
    private readonly clock: Clock,
  ) {}

  async area(areaId: string): Promise<AreaFloorPlanResponse> {
    const area = await this.readable(areaId);
    return this.db.$transaction(
      async (tx) => {
        const rows = await tx.posFloorPlanVersion.findMany({
          where: { areaId },
          select: { ...VERSION_SELECT, createdAt: true, createdByUserId: true },
          orderBy: { version: 'desc' },
          take: FLOOR_PLAN_HISTORY,
        });
        const names = await this.members.forUsers(
          asTenantDb(tx),
          rows.map((r) => r.createdByUserId),
        );
        return {
          area,
          latest: rows[0] ? versionResponse(rows[0]) : null,
          live: await this.live(tx, areaId),
          history: rows.map((row) => {
            const layout = layoutOf(row);
            return {
              version: row.version,
              restoredFrom: row.restoredFrom,
              tables: layout.tables.length,
              pieces: layout.pieces.length,
              createdAt: row.createdAt.toISOString(),
              createdBy: names.get(row.createdByUserId) ?? null,
            };
          }),
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  async version(areaId: string, version: number): Promise<FloorPlanVersion> {
    await this.readable(areaId);
    return versionResponse(await this.require(asTenantDb(this.db), areaId, version));
  }

  /** The live plans of a location, for the floor (`pos.orders.read` there; else the location doesn't exist). */
  async livePlans(locationId: string): Promise<LivePlan[]> {
    const location = await this.db.location.findUnique({
      where: { id: locationId },
      select: { id: true },
    });
    if (!location || !(await this.access.can('pos.orders.read', { locationId }))) {
      throw posErrors.locationNotFound();
    }
    return this.db.$transaction((tx) => readLivePlans(tx, locationId), {
      isolationLevel: 'RepeatableRead',
    });
  }

  async save(areaId: string, body: SaveFloorPlanRequest): Promise<FloorPlanVersion> {
    const area = await this.editable(areaId);
    return this.db.$transaction(async (tx) => {
      await this.lock(tx, area);
      await this.assertNewest(tx, areaId, body.baseVersion);
      await assertTables(tx, area, body.layout);
      const row = await this.write(tx, area, body.layout, 'pos.floor_plan.saved');
      const response = versionResponse(row);
      await this.idempotency.completeInTransaction(tx, response);
      return response;
    });
  }

  /** A new version that copies `version` as it was, also when its tables have left the area since. */
  async restore(areaId: string, version: number, baseVersion: number): Promise<FloorPlanVersion> {
    const area = await this.editable(areaId);
    return this.db.$transaction(async (tx) => {
      await this.lock(tx, area);
      await this.assertNewest(tx, areaId, baseVersion);
      const source = await this.require(asTenantDb(tx), areaId, version);
      const row = await this.write(
        tx,
        area,
        layoutOf(source),
        'pos.floor_plan.restored',
        source.version,
      );
      const response = versionResponse(row);
      await this.idempotency.completeInTransaction(tx, response);
      return response;
    });
  }

  /** What publishing `version` would do, for the publish dialog (docs/modules/pos.md → D1). Reads only. */
  async publishCheck(areaId: string, version: number): Promise<PublishCheckResponse> {
    const area = await this.editable(areaId);
    return this.db.$transaction(async (tx) => {
      const row = await this.require(asTenantDb(tx), areaId, version);
      const found = await this.analyse(tx, area, layoutOf(row));
      return {
        version: row.version,
        created: found.layout.tables.flatMap((t) =>
          t.create ? [{ key: t.key, name: t.create.name }] : [],
        ),
        changes: found.changes.map(({ tableId, name, fields }) => ({ tableId, name, fields })),
        offPlan: found.offPlan,
        combinations: found.combinations,
        renames: found.renames,
      };
    });
  }

  /**
   * Makes a version live (docs/modules/pos.md → D1). In one transaction: archives the chosen tables that are off the
   * plan, applies the tables' changes and new tables, lets other modules' hooks apply theirs (booking rules,
   * combinations), writes a version naming the new tables without the applied changes, and makes it live. Nothing
   * happens when the version is live already and there is nothing to archive.
   */
  async publish(areaId: string, body: PublishFloorPlanRequest): Promise<PublishFloorPlanResponse> {
    const area = await this.editable(areaId);
    const { userId, tenantId } = this.tenantContext.require();
    const actor = auditActor.user(userId);
    const archive = [...new Set(body.archive ?? [])];
    const use = new Map((body.resolutions ?? []).map((r) => [`${r.tableId}:${r.field}`, r.use]));
    try {
      return await this.db.$transaction(async (tx) => {
        await this.lock(tx, area);
        let row = await this.require(asTenantDb(tx), areaId, body.version);
        const layout = layoutOf(row);
        // Before reading them: a booking or order holding one of these waits for us, or we wait for it.
        await lockTables(tx, [
          ...archive,
          ...layout.tables.flatMap((t) => (t.tableId && t.update ? [t.tableId] : [])),
        ]);
        const found = await this.analyse(tx, area, layout);

        const offPlan = new Map(found.offPlan.map((o) => [o.tableId, o]));
        if (archive.some((id) => !offPlan.has(id))) throw posErrors.floorPlanArchiveInvalid();
        const inUse = archive.flatMap((id) => {
          const table = offPlan.get(id)!;
          return table.blockers.map((reason) => ({ tableId: id, name: table.name, reason }));
        });
        if (inUse.length > 0) throw posErrors.tableInUse(inUse);
        const unresolved = found.changes.flatMap((c) =>
          c.fields
            .filter((f) => f.conflict && !use.has(`${c.tableId}:${f.field}`))
            .map((f) => ({ tableId: c.tableId, field: f.field })),
        );
        if (unresolved.length > 0) throw posErrors.floorPlanConflict(unresolved);

        // The changes to make: a conflict kept at its current value is left out.
        const applied = found.changes.map((c) => {
          const values = new Map<TableField, string | number | null>();
          for (const f of c.fields) {
            if (!(f.conflict && use.get(`${c.tableId}:${f.field}`) === 'current')) {
              values.set(f.field, f.to);
            }
          }
          return { ...c, values };
        });
        const after = (tableId: string) => {
          const table = found.current.get(tableId)!;
          const values = applied.find((c) => c.tableId === tableId)?.values;
          return {
            seats: (values?.get('seats') as number | undefined) ?? table.seats,
            shape: (values?.get('shape') as TableShape | undefined) ?? table.shape,
          };
        };
        const mismatched = layout.tables.flatMap((t) => {
          if (!t.seatSides) return [];
          const look = t.create ?? after(t.tableId!);
          const fits = look.shape !== 'round' && seatsOfSides(t.seatSides) === look.seats;
          return fits ? [] : [t.tableId ?? t.key];
        });
        if (mismatched.length > 0) throw posErrors.floorPlanSeatsMismatch(mismatched);

        const tableChanges: PlanTableChange[] = [
          ...archive.map((id) => ({ id, archived: true as const })),
          ...applied.flatMap(({ tableId, values }) => {
            const change: PlanTableChange = { id: tableId };
            if (values.has('name')) change.name = values.get('name') as string;
            if (values.has('seats')) change.seats = values.get('seats') as number;
            if (values.has('shape')) change.shape = values.get('shape') as TableShape;
            return Object.keys(change).length > 1 ? [change] : [];
          }),
        ];
        await this.tables.applyPlanChanges(tx, tableChanges, actor);

        const created: PublishFloorPlanResponse['created'] = [];
        const ids = new Map<string, string>();
        const fresh = layout.tables.filter((t) => t.create !== null);
        if (fresh.length > 0) {
          await this.access.assert('pos.tables.create', { locationId: area.locationId });
          for (const { key, create } of fresh) {
            const { name, seats, shape } = create!;
            const table = await this.tables.insert(
              tx,
              { locationId: area.locationId, areaId, name, seats, shape },
              actor,
            );
            ids.set(key, table.id);
            created.push({ id: table.id, name: table.name });
          }
        }

        const rules = [
          ...applied.flatMap(({ tableId, values }) => {
            const fields = bookingValues(values);
            return fields ? [{ tableId, seats: after(tableId).seats, fields }] : [];
          }),
          ...fresh.flatMap(({ key, create }) => {
            const fields = bookingValues(
              new Map(
                BOOKING_FIELDS.flatMap((f) => (create![f] === undefined ? [] : [[f, create![f]!]])),
              ),
            );
            return fields ? [{ tableId: ids.get(key)!, seats: create!.seats, fields }] : [];
          }),
        ];
        const combinationsArchived: string[] = [];
        for (const hook of this.hooks.all()) {
          const done = await hook.apply(found.context, { rules, archived: archive, actor });
          combinationsArchived.push(...done.combinationsArchived);
        }

        if (fresh.length > 0 || layout.tables.some((t) => t.update)) {
          row = await this.write(
            tx,
            area,
            {
              ...layout,
              // Applied now: the version keeps no `update`, and names its new tables.
              tables: layout.tables.map((table) => {
                const t = { ...table };
                delete t.update;
                return t.create ? { ...t, tableId: ids.get(t.key)!, create: null } : t;
              }),
            },
            'pos.floor_plan.saved',
          );
        }
        if ((await this.live(tx, areaId))?.version !== row.version) {
          await tx.posFloorPlanPublication.create({
            data: {
              tenantId,
              locationId: area.locationId,
              areaId,
              versionId: row.id,
              createdByUserId: userId,
            },
          });
          await this.audit.record(tx, {
            action: 'pos.floor_plan.published',
            actor,
            entityId: row.id,
            after: planSnapshot(area, row),
          });
        }
        const response = {
          ...versionResponse(row),
          created,
          archived: archive,
          combinationsArchived,
        };
        await this.idempotency.completeInTransaction(tx, response);
        return response;
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw posErrors.tableNameTaken();
      throw error;
    }
  }

  /**
   * What publishing this layout touches: the area's tables now, the changes field by field (with conflicts), the
   * tables off the plan and why they can't be archived, combinations and rename warnings from other modules' hooks.
   */
  private async analyse(tx: TenantTransactionClient, area: Area, layout: FloorPlanLayout) {
    const context: TableHookContext = { tx, locationId: area.locationId, now: this.clock.now() };
    const tables = await tx.diningTable.findMany({
      where: { areaId: area.id, archivedAt: null },
      select: { id: true, name: true, seats: true, shape: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }, { id: 'asc' }],
    });
    const current = new Map(tables.map((t) => [t.id, t]));
    const onPlan = new Set(layout.tables.flatMap((t) => (t.tableId ? [t.tableId] : [])));
    const updated = layout.tables.flatMap((t) =>
      t.tableId && t.update ? [{ tableId: t.tableId, update: t.update }] : [],
    );
    if (updated.some((u) => !current.has(u.tableId))) throw posErrors.floorPlanTableInvalid();

    const withBooking = updated
      .filter((u) => BOOKING_FIELDS.some((f) => f in u.update.to))
      .map((u) => u.tableId);
    const rules = new Map<string, TableBookingFields>();
    for (const hook of this.hooks.all()) {
      for (const [id, rule] of await hook.rules(context, withBooking)) rules.set(id, rule);
    }
    const changes = updated
      .map(({ tableId, update }) => {
        const table = current.get(tableId)!;
        const rule = rules.get(tableId) ?? DEFAULT_BOOKING;
        const fields = (Object.keys(update.to) as TableField[]).flatMap((field) => {
          const now: string | number | null = isBooking(field) ? rule[field] : table[field];
          const to = update.to[field] ?? null;
          const from = update.from[field] ?? null;
          // Already so (changed the same way elsewhere): nothing to do.
          if (now === to) return [];
          return [{ field, from, to, current: now, conflict: now !== from }];
        });
        return { tableId, name: table.name, fields };
      })
      .filter((c) => c.fields.length > 0);

    const offTables = tables.filter((t) => !onPlan.has(t.id));
    const offIds = offTables.map((t) => t.id);
    const renamed = changes.filter((c) => c.fields.some((f) => f.field === 'name'));
    const open = new Set(
      (
        await tx.posOrder.findMany({
          where: { tableId: { in: [...offIds, ...renamed.map((c) => c.tableId)] }, status: 'open' },
          select: { tableId: true },
        })
      ).map((o) => o.tableId),
    );
    const checks = [];
    for (const hook of this.hooks.all()) {
      checks.push(
        await hook.check(context, { offPlan: offIds, renamed: renamed.map((c) => c.tableId) }),
      );
    }
    const booked = new Set(checks.flatMap((c) => c.blockers.map((b) => b.tableId)));
    const bookedToday = new Set(checks.flatMap((c) => c.renameWarnings.map((w) => w.tableId)));
    const live = await this.live(tx, area.id);
    const wasOnPlan = new Set(live?.layout.tables.flatMap((t) => (t.tableId ? [t.tableId] : [])));

    return {
      context,
      layout,
      current,
      changes,
      offPlan: offTables.map((t) => ({
        tableId: t.id,
        name: t.name,
        wasOnPlan: wasOnPlan.has(t.id),
        blockers: [
          ...(open.has(t.id) ? ['open_order' as const] : []),
          ...(booked.has(t.id) ? ['booking' as const] : []),
        ] satisfies TableInUseReason[],
      })),
      combinations: checks.flatMap((c) => c.combinations),
      renames: renamed.map((c) => ({
        tableId: c.tableId,
        from: c.name,
        to: String(c.fields.find((f) => f.field === 'name')!.to),
        reasons: [
          ...(open.has(c.tableId) ? ['open_order' as const] : []),
          ...(bookedToday.has(c.tableId) ? ['booking_today' as const] : []),
        ],
      })),
    };
  }

  private async write(
    tx: TenantTransactionClient,
    area: Area,
    layout: FloorPlanLayout,
    action: 'pos.floor_plan.saved' | 'pos.floor_plan.restored',
    restoredFrom: number | null = null,
  ): Promise<VersionRow> {
    const { tenantId, userId } = this.tenantContext.require();
    const row = await tx.posFloorPlanVersion.create({
      data: {
        tenantId,
        locationId: area.locationId,
        areaId: area.id,
        version: (await newest(tx, area.id)) + 1,
        restoredFrom,
        layout,
        createdByUserId: userId,
      },
      select: VERSION_SELECT,
    });
    await this.audit.record(tx, {
      action,
      actor: auditActor.user(userId),
      entityId: row.id,
      after: planSnapshot(area, row),
    });
    return row;
  }

  /** The newest publication by insertion order (ids and times aren't strictly ordered). */
  private async live(
    tx: TenantTransactionClient,
    areaId: string,
  ): Promise<FloorPlanVersion | null> {
    const found = await tx.posFloorPlanPublication.findFirst({
      where: { areaId },
      select: { version: { select: VERSION_SELECT } },
      orderBy: { seq: 'desc' },
    });
    return found ? versionResponse(found.version) : null;
  }

  private async require(db: TenantDb, areaId: string, version: number): Promise<VersionRow> {
    const row = await db.posFloorPlanVersion.findFirst({
      where: { areaId, version },
      select: VERSION_SELECT,
    });
    if (!row) throw posErrors.floorPlanNotFound();
    return row;
  }

  private async assertNewest(tx: TenantTransactionClient, areaId: string, baseVersion: number) {
    if ((await newest(tx, areaId)) !== baseVersion) throw posErrors.floorPlanChanged();
  }

  /** Keeps other writes on this plan, and the area's deletion, waiting. */
  private async lock(tx: TenantTransactionClient, area: Area): Promise<void> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM dining_areas WHERE id = ${area.id}::uuid FOR UPDATE`;
    if (rows.length === 0) throw posErrors.areaNotFound();
  }

  private async readable(areaId: string): Promise<Area> {
    const area = await this.db.diningArea.findUnique({
      where: { id: areaId },
      select: AREA_SELECT,
    });
    if (!area || !(await this.access.can('pos.tables.read', { locationId: area.locationId }))) {
      throw posErrors.areaNotFound();
    }
    return area;
  }

  private async editable(areaId: string): Promise<Area> {
    const area = await this.readable(areaId);
    await this.access.assert('pos.tables.edit', { locationId: area.locationId });
    return area;
  }
}

async function newest(tx: TenantTransactionClient, areaId: string): Promise<number> {
  const row = await tx.posFloorPlanVersion.findFirst({
    where: { areaId },
    select: { version: true },
    orderBy: { version: 'desc' },
  });
  return row?.version ?? 0;
}

/** Every existing table of the layout is in the area and in service. */
async function assertTables(
  tx: TenantTransactionClient,
  area: Area,
  layout: FloorPlanLayout,
): Promise<void> {
  const ids = layout.tables.flatMap((t) => (t.tableId ? [t.tableId] : []));
  const found = await tx.diningTable.count({
    where: { id: { in: ids }, areaId: area.id, archivedAt: null },
  });
  if (found !== ids.length) throw posErrors.floorPlanTableInvalid();
}

/** Stored layouts were validated when written; parsing again keeps the type honest. */
const layoutOf = (row: Pick<VersionRow, 'layout'>): FloorPlanLayout =>
  floorPlanLayoutSchema.parse(row.layout);

const versionResponse = (row: VersionRow): FloorPlanVersion => ({
  version: row.version,
  layout: layoutOf(row),
});

function planSnapshot(area: Area, row: VersionRow) {
  const layout = layoutOf(row);
  return snapshot('floor_plan', {
    id: row.id,
    locationId: area.locationId,
    areaId: area.id,
    version: row.version,
    restoredFrom: row.restoredFrom,
    tableCount: layout.tables.length,
    pieceCount: layout.pieces.length,
  });
}

const DEFAULT_BOOKING: TableBookingFields = { bookingMode: 'all', minParty: 1, maxParty: null };

const isBooking = (field: TableField): field is BookingField =>
  (BOOKING_FIELDS as readonly string[]).includes(field);

/** The booking fields among a table's changes, or null without any. */
function bookingValues(
  values: ReadonlyMap<TableField, string | number | null>,
): Partial<TableBookingFields> | null {
  const fields: Partial<TableBookingFields> = {};
  for (const field of BOOKING_FIELDS) {
    if (values.has(field)) Object.assign(fields, { [field]: values.get(field) });
  }
  return Object.keys(fields).length > 0 ? fields : null;
}

/** Locks tables against bookings and orders until commit (`FOR UPDATE`, in id order: no deadlocks between two). */
async function lockTables(tx: TenantTransactionClient, tableIds: readonly string[]): Promise<void> {
  const ids = [...new Set(tableIds)].sort();
  if (ids.length === 0) return;
  await tx.$queryRaw`
    SELECT id FROM dining_tables WHERE id = ANY(${ids}::uuid[]) ORDER BY id FOR UPDATE`;
}

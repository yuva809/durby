import { randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type {
  AuditActor,
  CreateDiningTableRequest,
  DiningTable,
  ListDiningTablesQuery,
  TableShape,
  UpdateDiningTableRequest,
} from '@durby/shared';
import { auditActor, AuditService, snapshot } from '../../platform/audit';
import { IdempotencyService } from '../../platform/idempotency';
import { AccessService } from '../../platform/rbac';
import {
  TENANT_PRISMA,
  TenantContext,
  type TenantPrismaClient,
  type TenantTransactionClient,
} from '../../platform/tenancy';
import { isUniqueViolation, posErrors } from './pos-errors';

const TABLE_SELECT = {
  id: true,
  locationId: true,
  name: true,
  seats: true,
  areaId: true,
  area: true,
  shape: true,
  color: true,
  sortOrder: true,
  floorX: true,
  floorY: true,
  archivedAt: true,
  menuToken: true,
} as const;

/** A table's changes from a published floor plan. */
export interface PlanTableChange {
  id: string;
  name?: string;
  seats?: number;
  shape?: TableShape;
  archived?: true;
}

type TableRow = Omit<DiningTable, 'archivedAt' | 'menuCode'> & {
  archivedAt: Date | null;
  menuToken: string;
};

/**
 * Dining tables per location (docs/modules/pos.md → Step 1). Both keys are location-scoped and
 * checked at the table's location: a table where the caller can't read tables doesn't exist for
 * them (404); one they can read but not manage is 403.
 */
@Injectable()
export class TablesService {
  constructor(
    @Inject(TENANT_PRISMA) private readonly db: TenantPrismaClient,
    private readonly tenantContext: TenantContext,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
  ) {}

  async list(query: ListDiningTablesQuery): Promise<DiningTable[]> {
    const scope = await this.access.locationIdsFor('pos.tables.read');
    let locations: string[] | 'all' = scope;
    if (query.locationId) {
      locations = scope === 'all' || scope.includes(query.locationId) ? [query.locationId] : [];
    }
    if (locations !== 'all' && locations.length === 0) return [];
    const rows = await this.db.diningTable.findMany({
      where: {
        ...(locations === 'all' ? {} : { locationId: { in: locations } }),
        ...(query.includeArchived ? {} : { archivedAt: null }),
      },
      select: TABLE_SELECT,
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }, { id: 'asc' }],
    });
    return rows.map(tableResponse);
  }

  /** `actor`: the signed-in user, or a system actor for bootstrap commands (seed-dev). */
  async create(body: CreateDiningTableRequest, actor?: AuditActor): Promise<DiningTable> {
    const { userId } = this.tenantContext.require();
    const location = await this.db.location.findUnique({
      where: { id: body.locationId },
      select: { id: true },
    });
    if (!location) throw posErrors.locationNotFound();
    await this.access.assert('pos.tables.create', { locationId: body.locationId });
    return this.unique(() =>
      this.db.$transaction(async (tx) => {
        const response = await this.insert(tx, body, actor ?? auditActor.user(userId));
        await this.idempotency.completeInTransaction(tx, response);
        return response;
      }),
    );
  }

  /** In the caller's transaction, after its checks (also publishing a floor plan, ADR 0073). */
  async insert(
    tx: TenantTransactionClient,
    body: CreateDiningTableRequest,
    actor: AuditActor,
  ): Promise<DiningTable> {
    const { tenantId } = this.tenantContext.require();
    const area = body.areaId ? await areaAt(tx, body.areaId, body.locationId) : null;
    const existing = await tx.diningTable.count({
      where: { tenantId, locationId: body.locationId },
    });
    const row = await tx.diningTable.create({
      data: {
        tenantId,
        locationId: body.locationId,
        name: body.name,
        seats: body.seats,
        areaId: area?.id ?? null,
        area: area?.name ?? null,
        shape: body.shape ?? 'square',
        color: body.color ?? 'neutral',
        sortOrder: body.sortOrder ?? 0,
        floorX: body.floorX ?? 100 + (existing % 6) * 160,
        floorY: body.floorY ?? 120 + (Math.floor(existing / 6) % 5) * 170,
      },
      select: TABLE_SELECT,
    });
    await this.audit.record(tx, {
      action: 'pos.dining_table.created',
      actor,
      entityId: row.id,
      after: tableSnapshot(row),
    });
    return tableResponse(row);
  }

  async update(id: string, body: UpdateDiningTableRequest): Promise<DiningTable> {
    const { userId } = this.tenantContext.require();
    const found = await this.db.diningTable.findUnique({
      where: { id },
      select: { locationId: true },
    });
    if (!found || !(await this.access.can('pos.tables.read', { locationId: found.locationId }))) {
      throw posErrors.tableNotFound();
    }
    await this.access.assert('pos.tables.edit', { locationId: found.locationId });
    return this.unique(() =>
      this.db.$transaction(async (tx) => {
        const current = await tx.diningTable.findUnique({ where: { id }, select: TABLE_SELECT });
        if (!current) throw posErrors.tableNotFound();
        const area =
          body.areaId === undefined
            ? { id: current.areaId, name: current.area }
            : body.areaId === null
              ? { id: null, name: null }
              : await areaAt(tx, body.areaId, current.locationId);
        const data = {
          name: body.name ?? current.name,
          seats: body.seats ?? current.seats,
          areaId: area.id,
          area: area.name,
          shape: body.shape ?? current.shape,
          color: body.color ?? current.color,
          sortOrder: body.sortOrder ?? current.sortOrder,
          floorX: body.floorX ?? current.floorX,
          floorY: body.floorY ?? current.floorY,
          archivedAt: archivedAt(current.archivedAt, body.archived),
        };
        const before = tableSnapshot(current);
        if (JSON.stringify(before) === JSON.stringify(tableSnapshot({ ...current, ...data }))) {
          return tableResponse(current);
        }
        const row = await tx.diningTable.update({ where: { id }, data, select: TABLE_SELECT });
        await this.audit.record(tx, {
          action: 'pos.dining_table.updated',
          actor: auditActor.user(userId),
          entityId: id,
          before,
          after: tableSnapshot(row),
        });
        return tableResponse(row);
      }),
    );
  }

  /**
   * Publishing a floor plan (docs/modules/pos.md → D1): archives first (their names are free then), renames through
   * temporary names (so swapped names never clash on the active-name index), then each table's final fields, audited
   * once per table. In the caller's transaction, after it locked these tables and checked its own keys.
   */
  async applyPlanChanges(
    tx: TenantTransactionClient,
    changes: readonly PlanTableChange[],
    actor: AuditActor,
  ): Promise<void> {
    if (changes.length === 0) return;
    const rows = await tx.diningTable.findMany({
      where: { id: { in: changes.map((c) => c.id) } },
      select: TABLE_SELECT,
    });
    const before = new Map(rows.map((r) => [r.id, r]));
    const write = async (change: PlanTableChange) => {
      const current = before.get(change.id);
      if (!current) throw posErrors.tableNotFound();
      const row = await tx.diningTable.update({
        where: { id: change.id },
        data: {
          name: change.name ?? current.name,
          seats: change.seats ?? current.seats,
          shape: change.shape ?? current.shape,
          archivedAt: change.archived ? (current.archivedAt ?? new Date()) : current.archivedAt,
        },
        select: TABLE_SELECT,
      });
      await this.audit.record(tx, {
        action: 'pos.dining_table.updated',
        actor,
        entityId: change.id,
        before: tableSnapshot(current),
        after: tableSnapshot(row),
      });
    };
    for (const change of changes.filter((c) => c.archived)) await write(change);
    const rest = changes.filter((c) => !c.archived);
    const renamed = rest.filter((c) => c.name !== undefined && c.name !== before.get(c.id)?.name);
    for (const { id } of renamed) {
      // Unique and never typed by anyone: `~` and the id.
      await tx.diningTable.update({ where: { id }, data: { name: `~${id}` } });
    }
    for (const change of rest) await write(change);
  }

  /**
   * A new QR menu token (docs/modules/pos.md → QR menu, ADR 0026): the table's old QR stops
   * working. Audited without the token (not in the snapshot allow-list).
   */
  async rotateMenuToken(id: string): Promise<DiningTable> {
    const { userId } = this.tenantContext.require();
    const found = await this.db.diningTable.findUnique({
      where: { id },
      select: { locationId: true },
    });
    if (!found || !(await this.access.can('pos.tables.read', { locationId: found.locationId }))) {
      throw posErrors.tableNotFound();
    }
    await this.access.assert('pos.tables.edit', { locationId: found.locationId });
    return this.db.$transaction(async (tx) => {
      const row = await tx.diningTable.update({
        where: { id },
        data: { menuToken: newMenuToken() },
        select: TABLE_SELECT,
      });
      await this.audit.record(tx, {
        action: 'pos.dining_table.menu_token_rotated',
        actor: auditActor.user(userId),
        entityId: id,
        after: tableSnapshot(row),
      });
      return tableResponse(row);
    });
  }

  private async unique<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      if (isUniqueViolation(error)) throw posErrors.tableNameTaken();
      throw error;
    }
  }
}

/** The area, if it exists here and is at `locationId` (a table's area is at its location). */
async function areaAt(tx: TenantTransactionClient, areaId: string, locationId: string) {
  const area = await tx.diningArea.findUnique({
    where: { id: areaId },
    select: { id: true, name: true, locationId: true },
  });
  if (!area || area.locationId !== locationId) throw posErrors.areaNotFound();
  return area;
}

/** `archived`: true archives (keeping the first archive time), false restores, absent keeps. */
function archivedAt(current: Date | null, archived: boolean | undefined): Date | null {
  if (archived === undefined) return current;
  if (!archived) return null;
  return current ?? new Date();
}

/** 24 URL-safe characters (18 random bytes), like the database default pos_new_menu_token(). */
function newMenuToken(): string {
  return randomBytes(18).toString('base64url');
}

function tableResponse({ menuToken, ...row }: TableRow): DiningTable {
  return { ...row, archivedAt: row.archivedAt?.toISOString() ?? null, menuCode: menuToken };
}

function tableSnapshot(row: TableRow) {
  return snapshot('dining_table', row);
}

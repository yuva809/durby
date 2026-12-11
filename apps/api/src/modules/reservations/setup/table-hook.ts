import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { AuditActor, SettingKey, SettingValue } from '@durby/shared';
import { AuditService } from '../../../platform/audit';
import { EntitlementService } from '../../../platform/config/entitlements';
import { SettingsService } from '../../../platform/config/settings';
import { AccessService } from '../../../platform/rbac';
import { TenantContext } from '../../../platform/tenancy';
import {
  type TableBookingFields,
  type TableHook,
  type TableHookCheck,
  type TableHookContext,
  TableHooks,
} from '../../pos';
import { BLOCKING_STATUSES } from '../bookings/bookings.service';
import { serviceDayBounds, serviceDayOf } from '../floor/service-day';
import { reservationErrors } from '../reservations-errors';
import { COMBINATION_SELECT, combinationSnapshot } from './combinations.service';
import { DEFAULT_RULE, ruleSnapshot, sameRule } from './table-rules.service';

/**
 * What reservations does when a floor plan is published (docs/modules/pos.md → D1, ADR 0073 decision 12): booking
 * rules set in the plan, bookings that keep a table from being archived, and combinations archived with their tables.
 * Registered on pos's `TableHooks` at start; everything runs in pos's publish transaction.
 */
@Injectable()
export class ReservationsTableHook implements TableHook, OnModuleInit {
  constructor(
    private readonly hooks: TableHooks,
    private readonly tenantContext: TenantContext,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly entitlements: EntitlementService,
    private readonly settings: SettingsService,
  ) {}

  onModuleInit(): void {
    this.hooks.register(this);
  }

  async rules(
    { tx }: TableHookContext,
    tableIds: readonly string[],
  ): Promise<Map<string, TableBookingFields>> {
    if (tableIds.length === 0) return new Map();
    const rows = await tx.reservationTableRule.findMany({
      where: { tableId: { in: [...tableIds] } },
      select: { tableId: true, bookingMode: true, minParty: true, maxParty: true },
    });
    const found = new Map(rows.map(({ tableId, ...rule }) => [tableId, rule]));
    return new Map(tableIds.map((id) => [id, found.get(id) ?? DEFAULT_RULE]));
  }

  async check(
    { tx, locationId, now }: TableHookContext,
    { offPlan, renamed }: { offPlan: readonly string[]; renamed: readonly string[] },
  ): Promise<TableHookCheck> {
    const blocking = { in: [...BLOCKING_STATUSES] };
    // A booking that hasn't ended yet keeps its table (also one seated right now).
    const upcoming =
      offPlan.length === 0
        ? []
        : await tx.reservationTable.findMany({
            where: {
              tableId: { in: [...offPlan] },
              reservation: { status: blocking, endsAt: { gt: now } },
            },
            select: { tableId: true },
            distinct: ['tableId'],
          });
    const combinations =
      offPlan.length === 0
        ? []
        : await tx.reservationCombination.findMany({
            where: {
              locationId,
              archivedAt: null,
              tables: { some: { tableId: { in: [...offPlan] } } },
            },
            select: { id: true, name: true, tables: { select: { tableId: true } } },
            orderBy: [{ name: 'asc' }, { id: 'asc' }],
          });
    let today: { tableId: string }[] = [];
    if (renamed.length > 0) {
      const resolved = await this.settings.all({ locationId }, tx);
      const setting = <K extends SettingKey>(key: K) => resolved.get(key)?.value as SettingValue<K>;
      const hours = {
        openingHours: setting('openingHours'),
        closedDates: setting('closedDates'),
        serviceHours: setting('reservations.serviceHours'),
      };
      const timeZone = setting('timezone');
      const day = serviceDayBounds(serviceDayOf(now, timeZone, hours).date, timeZone, hours);
      today = await tx.reservationTable.findMany({
        where: {
          tableId: { in: [...renamed] },
          reservation: {
            status: blocking,
            startsAt: { lt: day.end },
            endsAt: { gt: now },
          },
        },
        select: { tableId: true },
        distinct: ['tableId'],
      });
    }
    return {
      blockers: upcoming.map((r) => ({ tableId: r.tableId, reason: 'booking' })),
      combinations: combinations.map((c) => ({
        id: c.id,
        name: c.name,
        tableIds: c.tables.map((t) => t.tableId).sort(),
      })),
      renameWarnings: today.map((r) => ({ tableId: r.tableId, reason: 'booking_today' })),
    };
  }

  async apply(
    { tx, locationId, now }: TableHookContext,
    changes: {
      rules: { tableId: string; seats: number; fields: Partial<TableBookingFields> }[];
      archived: readonly string[];
      actor: AuditActor;
    },
  ): Promise<{ combinationsArchived: string[] }> {
    const { tenantId } = this.tenantContext.require();
    if (changes.rules.length > 0) {
      await this.entitlements.assertEnabled('reservations');
      await this.access.assert('reservations.setup.edit', { locationId });
      const current = await this.rules(
        { tx, locationId, now },
        changes.rules.map((r) => r.tableId),
      );
      for (const { tableId, seats, fields } of changes.rules) {
        const before = current.get(tableId) ?? DEFAULT_RULE;
        const next = { ...before, ...fields };
        if (next.minParty > (next.maxParty ?? seats)) {
          throw reservationErrors.partyRangeInvalid({
            minParty: next.minParty,
            maxParty: next.maxParty ?? seats,
          });
        }
        if (sameRule(before, next)) continue;
        const stored = await tx.reservationTableRule.findUnique({
          where: { tenantId_tableId: { tenantId, tableId } },
          select: { tableId: true },
        });
        await tx.reservationTableRule.upsert({
          where: { tenantId_tableId: { tenantId, tableId } },
          create: { tenantId, tableId, locationId, ...next },
          update: next,
        });
        await this.audit.record(tx, {
          action: 'reservations.table_rule.updated',
          actor: changes.actor,
          entityId: tableId,
          ...(stored && { before: ruleSnapshot(tableId, before) }),
          after: ruleSnapshot(tableId, next),
        });
      }
    }

    if (changes.archived.length === 0) return { combinationsArchived: [] };
    // No live combination may point at an archived table: archived with it, in the same transaction.
    const rows = await tx.reservationCombination.findMany({
      where: {
        locationId,
        archivedAt: null,
        tables: { some: { tableId: { in: [...changes.archived] } } },
      },
      select: COMBINATION_SELECT,
      orderBy: { id: 'asc' },
    });
    for (const row of rows) {
      const updated = await tx.reservationCombination.update({
        where: { id: row.id },
        data: { archivedAt: now },
        select: COMBINATION_SELECT,
      });
      await this.audit.record(tx, {
        action: 'reservations.combination.updated',
        actor: changes.actor,
        entityId: row.id,
        before: combinationSnapshot(row),
        after: combinationSnapshot(updated),
      });
    }
    return { combinationsArchived: rows.map((r) => r.id) };
  }
}

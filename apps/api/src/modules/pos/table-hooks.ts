import { Injectable } from '@nestjs/common';
import type { AuditActor, TableBookingMode } from '@durby/shared';
import type { TenantTransactionClient } from '../../platform/tenancy';

/** A table's booking rule fields (reservations), as pos sees them in a plan. */
export interface TableBookingFields {
  bookingMode: TableBookingMode;
  minParty: number;
  /** null: the seats. */
  maxParty: number | null;
}

export interface TableHookContext {
  tx: TenantTransactionClient;
  locationId: string;
  now: Date;
}

export interface TableHookCheck {
  /** Tables that can't be archived now: a booking that hasn't ended. */
  blockers: { tableId: string; reason: 'booking' }[];
  /** Live combinations that include one of the tables not on the plan. */
  combinations: { id: string; name: string; tableIds: string[] }[];
  /** Renamed tables with a booking on today's service day. */
  renameWarnings: { tableId: string; reason: 'booking_today' }[];
}

/**
 * What another module does when a floor plan is published (docs/modules/pos.md → D1, ADR 0073 decision 12). Every
 * call runs in pos's publish transaction (`ctx.tx`), after pos has locked the tables it changes or archives.
 */
export interface TableHook {
  /** The current booking fields of these tables (defaults for a table without a rule). */
  rules(
    ctx: TableHookContext,
    tableIds: readonly string[],
  ): Promise<Map<string, TableBookingFields>>;
  check(
    ctx: TableHookContext,
    tables: { offPlan: readonly string[]; renamed: readonly string[] },
  ): Promise<TableHookCheck>;
  /**
   * Writes the booking fields (`seats`: each table's seats after the publish, for the covers' check) and archives the
   * combinations that include an archived table. Checks its own permission and feature for the rules.
   */
  apply(
    ctx: TableHookContext,
    changes: {
      rules: { tableId: string; seats: number; fields: Partial<TableBookingFields> }[];
      archived: readonly string[];
      actor: AuditActor;
    },
  ): Promise<{ combinationsArchived: string[] }>;
}

/**
 * pos's port for other modules' table hooks: they register at start, pos imports none of them (ADR 0073 decision 12,
 * module boundaries rule 4).
 */
@Injectable()
export class TableHooks {
  private readonly hooks: TableHook[] = [];

  register(hook: TableHook): void {
    if (!this.hooks.includes(hook)) this.hooks.push(hook);
  }

  all(): readonly TableHook[] {
    return this.hooks;
  }
}

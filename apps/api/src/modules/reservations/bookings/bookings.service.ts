import { randomUUID } from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import {
  asCountryCode,
  type CreateReservationRequest,
  MAX_BOOKING_MINUTES,
  normalisePhone,
  type Reservation,
  type ReservationDetail,
  type ReservationGuestInput,
  type ReservationsListQuery,
  turnTimeFor,
  type UpdateReservationRequest,
  zonedParts,
} from '@durby/shared';
import { auditActor, AuditService, snapshot } from '../../../platform/audit';
import { Clock } from '../../../platform/auth';
import { type ResolvedSettings, SettingsService } from '../../../platform/config/settings';
import { ApiError } from '../../../platform/http';
import { IdempotencyService } from '../../../platform/idempotency';
import { NumberingService } from '../../../platform/numbering';
import { OutboxService } from '../../../platform/outbox';
import { AccessService } from '../../../platform/rbac';
import {
  asTenantDb,
  TENANT_PRISMA,
  TenantContext,
  type TenantPrismaClient,
  type TenantTransactionClient,
} from '../../../platform/tenancy';
import { evaluateBooking, type RuleBreach } from '../availability/engine';
import { AvailabilityLoader } from '../availability/loader';
import { serviceDayBounds } from '../floor/service-day';
import { PosFloorReader } from '../../pos';
import { reservationErrors } from '../reservations-errors';
import { shortLockWaits } from './busy';
import { readableLocation } from '../setup/table-rules.service';
import { correctGuest, type GuestDetails, resolveGuest } from './guests';

const CREATE = 'reservations.bookings.create';
const EDIT = 'reservations.bookings.edit';
const READ = 'reservations.bookings.read';
/** How far back a booking may start (Q4): parties already here are walk-ins. */
const PAST_GRACE_MS = 15 * 60_000;
/** Blocking statuses hold their tables (exclusion constraint, covers). */
export const BLOCKING_STATUSES = ['pending', 'booked', 'arrived', 'seated'] as const;
const EDITABLE = ['pending', 'booked', 'arrived', 'seated'] as const;

const RESERVATION_SELECT = {
  id: true,
  number: true,
  locationId: true,
  status: true,
  source: true,
  channel: true,
  partySize: true,
  startsAt: true,
  endsAt: true,
  guestNote: true,
  staffNote: true,
  createdAt: true,
  guest: {
    select: { id: true, name: true, email: true, phone: true, locale: true, anonymisedAt: true },
  },
  tables: { select: { tableId: true }, orderBy: { tableId: 'asc' } },
  // The latest change: what an undo would revert.
  // Ids are UUID v7: newest id = newest change.
  changes: {
    select: {
      id: true,
      fromStatus: true,
      toStatus: true,
      undoesId: true,
      actorKind: true,
      sourceOrderId: true,
      createdAt: true,
    },
    orderBy: { id: 'desc' },
    take: 1,
  },
} as const;

export type BookingProblem = Exclude<ReturnType<typeof evaluateBooking>, { ok: true }>['problem'];

/** One booking to make (`BookingsService.book`). */
export interface NewBooking {
  locationId: string;
  start: Date;
  /** Default: start + the party's turn time. */
  end?: Date | undefined;
  partySize: number;
  /** Default: the engine's table choice. */
  tableIds?: string[] | undefined;
  guest: ReservationGuestInput;
  guestNote: string | null;
  staffNote: string | null;
  force?: boolean | undefined;
  now: Date;
  /** Imported bookings (ADR 0109). */
  channel?: string;
  externalRef?: string | null;
  reminderSentAt?: Date | null;
  /** What to answer when another booking takes the table first; default `table_unavailable`. */
  onTaken?: () => ApiError;
}

export type ReservationRow = {
  id: string;
  number: string;
  locationId: string;
  status: Reservation['status'];
  source: Reservation['source'];
  channel: string | null;
  partySize: number;
  startsAt: Date;
  endsAt: Date;
  guestNote: string | null;
  staffNote: string | null;
  createdAt: Date;
  guest: Omit<Reservation['guest'], 'anonymisedAt'> & { anonymisedAt: Date | null };
  tables: { tableId: string }[];
  changes: {
    id: string;
    fromStatus: Reservation['status'] | null;
    toStatus: Reservation['status'];
    undoesId: string | null;
    actorKind: string;
    sourceOrderId: string | null;
    createdAt: Date;
  }[];
};

/**
 * Staff bookings (docs/modules/reservations.md → R1.6 bookings API): create, list, get, move. Every
 * write runs the engine's checks for exactly that booking in its own transaction (the loader reads
 * through `tx`), then the exclusion constraint settles races (23P01 → table_unavailable).
 */
@Injectable()
export class BookingsService {
  constructor(
    @Inject(TENANT_PRISMA) private readonly db: TenantPrismaClient,
    private readonly tenantContext: TenantContext,
    private readonly access: AccessService,
    private readonly settings: SettingsService,
    private readonly loader: AvailabilityLoader,
    private readonly numbering: NumberingService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly idempotency: IdempotencyService,
    private readonly clock: Clock,
    private readonly pos: PosFloorReader,
  ) {}

  /** The response bodies of `rows`, with the tables pos archived since (one query, in `tx`). */
  async respond(
    tx: TenantTransactionClient,
    rows: readonly ReservationRow[],
  ): Promise<Reservation[]> {
    const ids = new Set(
      rows
        .filter((r) => (BLOCKING_STATUSES as readonly string[]).includes(r.status))
        .flatMap((r) => r.tables.map((t) => t.tableId)),
    );
    const tables = ids.size > 0 ? await this.pos.tables([...ids], tx) : [];
    const archived = new Set(tables.filter((t) => t.archivedAt !== null).map((t) => t.id));
    return rows.map((r) => toResponse(r, archived));
  }

  /** One response body, as above. */
  async respondOne(tx: TenantTransactionClient, row: ReservationRow): Promise<Reservation> {
    return (await this.respond(tx, [row]))[0]!;
  }

  async create(body: CreateReservationRequest): Promise<Reservation> {
    const now = this.clock.now();
    const start = new Date(body.startsAt);

    return this.db.$transaction(async (tx) => {
      await shortLockWaits(tx);
      await readableLocation(tx, this.access, body.locationId);
      await this.access.assert(CREATE, { locationId: body.locationId });
      if (start.getTime() < now.getTime() - PAST_GRACE_MS) throw reservationErrors.startsInPast();
      const made = await this.book(tx, {
        locationId: body.locationId,
        start,
        end: body.endsAt ? new Date(body.endsAt) : undefined,
        partySize: body.partySize,
        tableIds: body.tableIds,
        guest: body.guest,
        guestNote: body.guestNote ?? null,
        staffNote: body.staffNote ?? null,
        force: body.force,
        now,
      });
      if (!made.ok) throw problemError(made.problem);
      const { row } = made;
      const response = await this.respondOne(tx, row);
      await this.idempotency.completeInTransaction(tx, response);
      return response;
    });
  }

  /**
   * Makes one booking in the caller's transaction, after their access checks: the engine's checks, guest, tables,
   * number, history, audit and event. `ok: false` wrote nothing. Used by the staff form and the import (ADR 0109).
   */
  async book(
    tx: TenantTransactionClient,
    body: NewBooking,
  ): Promise<{ ok: true; row: ReservationRow } | { ok: false; problem: BookingProblem }> {
    const { tenantId, userId } = this.tenantContext.require();
    const { start } = body;
    const { input, settings } = await this.load(
      tx,
      body.locationId,
      start,
      body.partySize,
      body.now,
    );
    const end =
      body.end ??
      new Date(start.getTime() + turnTimeFor(body.partySize, input.settings.turnTimes) * 60_000);
    const verdict = evaluateBooking(input, { start, end, tableIds: body.tableIds });
    if (!verdict.ok) return { ok: false, problem: verdict.problem };
    const overridden = breachesAllowed(verdict.breaches, body.force);

    const guest = guestDetails(body.guest, settings);
    const guestId = await resolveGuest(tx, tenantId, {
      ...guest,
      locale: guest.locale ?? (settings.get('locale')?.value as string),
    });
    const { id } = await tx.reservation.create({
      data: {
        tenantId,
        locationId: body.locationId,
        number: temporaryNumber(),
        guestId,
        partySize: body.partySize,
        startsAt: start,
        endsAt: end,
        status: 'booked',
        source: 'staff',
        channel: body.channel ?? null,
        externalRef: body.externalRef ?? null,
        reminderSentAt: body.reminderSentAt ?? null,
        guestNote: body.guestNote,
        staffNote: body.staffNote,
        createdByUserId: userId,
      },
      select: { id: true },
    });
    await insertTables(
      tx,
      tenantId,
      id,
      body.locationId,
      verdict.tableIds,
      start,
      end,
      body.onTaken,
    );
    // Only once the tables are ours: concurrent losers (23P01) never queue on the counter lock,
    // which stays held until commit (ADR 0012: as late as possible).
    await assignNumber(tx, this.numbering, id);
    await tx.reservationStatusChange.create({
      data: {
        tenantId,
        reservationId: id,
        fromStatus: null,
        toStatus: 'booked',
        actorUserId: userId,
        actorKind: 'user',
      },
    });
    const row = await read(tx, id);
    await this.audit.record(tx, {
      action: 'reservations.reservation.created',
      actor: auditActor.user(userId),
      entityId: id,
      after: reservationSnapshot(row),
    });
    await this.recordOverride(tx, userId, row, overridden);
    await this.outbox.add(tx, {
      type: 'reservations.reservation.created',
      payload: payloadOf(row),
    });
    return { ok: true, row };
  }

  async update(id: string, body: UpdateReservationRequest): Promise<Reservation> {
    const { tenantId, userId } = this.tenantContext.require();
    const now = this.clock.now();

    return this.db.$transaction(async (tx) => {
      await shortLockWaits(tx);
      const found = await this.manageable(id, tx);
      // One writer per booking at a time: no lost updates between two hosts.
      await tx.$executeRaw`SELECT 1 FROM reservations WHERE id = ${id}::uuid FOR UPDATE`;
      const current = await read(tx, id);
      if (!(EDITABLE as readonly string[]).includes(current.status)) {
        throw reservationErrors.invalidTransition({ from: current.status });
      }
      const start = body.startsAt ? new Date(body.startsAt) : current.startsAt;
      const length = current.endsAt.getTime() - current.startsAt.getTime();
      // Moving keeps the length unless an end is given.
      const end = body.endsAt ? new Date(body.endsAt) : new Date(start.getTime() + length);
      const partySize = body.partySize ?? current.partySize;
      const currentTables = current.tables.map((t) => t.tableId);
      const tableIds = body.tableIds ? [...body.tableIds].sort() : currentTables;
      if (
        end.getTime() <= start.getTime() ||
        end.getTime() - start.getTime() > MAX_BOOKING_MINUTES * 60_000
      ) {
        throw new ApiError(HttpStatus.BAD_REQUEST, 'validation.failed', 'Invalid booking length.', {
          issues: [{ path: ['endsAt'], code: 'custom', message: 'endsAt must be after startsAt' }],
        });
      }
      const moved = start.getTime() !== current.startsAt.getTime();
      if (moved && start.getTime() < now.getTime() - PAST_GRACE_MS) {
        throw reservationErrors.startsInPast();
      }
      const timingChanged = moved || end.getTime() !== current.endsAt.getTime();
      const tablesChanged = tableIds.join() !== currentTables.join();
      const partyChanged = partySize !== current.partySize;

      let overridden: RuleBreach[] = [];
      let settings: ResolvedSettings | undefined;
      if (timingChanged || tablesChanged || partyChanged) {
        const loaded = await this.load(tx, found.locationId, start, partySize, now, id, end);
        const { input } = loaded;
        settings = loaded.settings;
        const verdict = evaluateBooking(input, {
          start,
          end,
          tableIds,
          walkIn: current.source === 'walk_in',
        });
        if (!verdict.ok) throw problemError(verdict.problem);
        // Rules apply to where and when the booking goes, not to a note or a guest edit.
        overridden = breachesAllowed(verdict.breaches, body.force);
      }

      let guestId = current.guest.id;
      if (body.guest) {
        settings ??= await this.settings.all({ locationId: found.locationId }, tx);
        guestId = await correctGuest(
          tx,
          tenantId,
          current.guest,
          guestDetails(body.guest, settings),
        );
      }

      const data = {
        // A moved booking gets its reminder for the new time (R2.5).
        ...(moved && { startsAt: start, reminderSentAt: null }),
        ...(end.getTime() !== current.endsAt.getTime() && { endsAt: end }),
        ...(partyChanged && { partySize }),
        ...(guestId !== current.guest.id && { guestId }),
        ...(body.guestNote !== undefined &&
          body.guestNote !== current.guestNote && { guestNote: body.guestNote }),
        ...(body.staffNote !== undefined &&
          body.staffNote !== current.staffNote && { staffNote: body.staffNote }),
      };
      if (Object.keys(data).length > 0) {
        // The sync trigger moves the table rows' period: an overlap fails here (23P01).
        await exclusive(() => tx.reservation.update({ where: { id }, data }));
      }
      if (tablesChanged) {
        await tx.reservationTable.deleteMany({ where: { reservationId: id } });
        await insertTables(tx, tenantId, id, found.locationId, tableIds, start, end);
      }
      const next = await read(tx, id);
      const before = reservationSnapshot(current);
      const after = reservationSnapshot(next);
      if (JSON.stringify(before) === JSON.stringify(after)) return this.respondOne(tx, next);
      await this.audit.record(tx, {
        action: 'reservations.reservation.updated',
        actor: auditActor.user(userId),
        entityId: id,
        before,
        after,
      });
      await this.recordOverride(tx, userId, next, overridden);
      await this.outbox.add(tx, {
        type: 'reservations.reservation.updated',
        payload: payloadOf(next),
      });
      return this.respondOne(tx, next);
    });
  }

  /** One transaction: the access check, the booking, its history and its tables' service state. */
  async get(id: string): Promise<ReservationDetail> {
    return this.db.$transaction(async (tx) => {
      await this.readable(id, tx);
      const row = await tx.reservation.findUnique({ where: { id }, select: RESERVATION_SELECT });
      if (!row) throw reservationErrors.reservationNotFound();
      const changes = await tx.reservationStatusChange.findMany({
        where: { reservationId: id },
        select: {
          id: true,
          fromStatus: true,
          toStatus: true,
          undoesId: true,
          actorKind: true,
          sourceOrderId: true,
          createdAt: true,
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      return {
        ...(await this.respondOne(tx, row)),
        history: changes.map((c) => ({
          id: c.id,
          fromStatus: c.fromStatus,
          toStatus: c.toStatus,
          undoesId: c.undoesId,
          actorKind: c.actorKind as 'user' | 'guest' | 'system',
          sourceOrderId: c.sourceOrderId,
          createdAt: c.createdAt.toISOString(),
        })),
      };
    });
  }

  /** One transaction, like get. */
  async list(query: ReservationsListQuery): Promise<Reservation[]> {
    return this.db.$transaction(async (tx) => {
      await readableLocation(tx, this.access, query.locationId);
      let from: Date;
      let to: Date;
      if (query.date) {
        // A service day (Host map): the hours after midnight belong to a late service that runs past it.
        const scope = { locationId: query.locationId };
        const timeZone = await this.settings.get('timezone', scope, tx);
        const hours = {
          openingHours: await this.settings.get('openingHours', scope, tx),
          closedDates: await this.settings.get('closedDates', scope, tx),
          serviceHours: await this.settings.get('reservations.serviceHours', scope, tx),
        };
        ({ start: from, end: to } = serviceDayBounds(query.date, timeZone, hours));
      } else {
        from = new Date(query.from!);
        to = new Date(query.to!);
      }
      const rows = await tx.reservation.findMany({
        where: {
          locationId: query.locationId,
          startsAt: { gte: from, lt: to },
          ...(query.status && { status: query.status }),
        },
        select: RESERVATION_SELECT,
        orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
      });
      return this.respond(tx, rows);
    });
  }

  /** The engine's input for the local date of `start`, read in `tx`. */
  async load(
    tx: TenantTransactionClient,
    locationId: string,
    start: Date,
    partySize: number,
    now: Date,
    excludeReservationId?: string,
    end?: Date,
  ) {
    // Resolved once for the local date and the engine (the location is known to exist).
    const resolved = await this.settings.all({ locationId }, tx);
    const timeZone = resolved.get('timezone')?.value as string;
    const loaded = await this.loader.inputIn(
      tx,
      {
        locationId,
        date: zonedParts(start, timeZone).date,
        partySize,
        channel: 'staff',
        now,
        ...(excludeReservationId && { excludeReservationId }),
        until: end ?? new Date(start.getTime() + MAX_BOOKING_MINUTES * 60_000),
      },
      resolved,
    );
    return { input: { ...loaded.input, partySize }, settings: loaded.settings };
  }

  private async recordOverride(
    tx: TenantTransactionClient,
    userId: string,
    row: ReservationRow,
    overridden: RuleBreach[],
  ): Promise<void> {
    if (overridden.length === 0) return;
    await this.audit.record(tx, {
      action: 'reservations.reservation.rules_overridden',
      actor: auditActor.user(userId),
      entityId: row.id,
      after: snapshot('reservation', { ...reservationFields(row), overriddenRules: overridden }),
    });
  }

  /** The booking, if the caller reads bookings at its location (else 404). Writes pass their `tx`. */
  async readable(id: string, tx?: TenantTransactionClient) {
    const found = await asTenantDb(tx ?? this.db).reservation.findUnique({
      where: { id },
      select: { locationId: true },
    });
    if (!found || !(await this.access.can(READ, { locationId: found.locationId }))) {
      throw reservationErrors.reservationNotFound();
    }
    return found;
  }

  /** …and manages them there (else 403). */
  async manageable(id: string, tx?: TenantTransactionClient) {
    const found = await this.readable(id, tx);
    await this.access.assert(EDIT, { locationId: found.locationId });
    return found;
  }
}

/**
 * A placeholder until the tables are claimed (unique, never shown: replaced in the same
 * transaction). `~` + 31 hex digits fits the 32-character number CHECK.
 */
export const temporaryNumber = () => `~${randomUUID().replace(/-/g, '').slice(0, 31)}`;

/** The booking's real number from its series, after the table rows are in. */
export async function assignNumber(
  tx: TenantTransactionClient,
  numbering: NumberingService,
  id: string,
): Promise<void> {
  const { number } = await numbering.next('reservations.booking', tx);
  await tx.reservation.update({ where: { id }, data: { number } });
}

/** The breaches `force` overrides; without it the first one refuses (pacing before hours). */
function breachesAllowed(breaches: RuleBreach[], force: boolean | undefined): RuleBreach[] {
  if (breaches.length === 0) return [];
  if (!force) {
    throw breaches.includes('pacing')
      ? reservationErrors.pacingExceeded()
      : reservationErrors.outsideServiceHours();
  }
  return breaches;
}

export function problemError(problem: BookingProblem, nextStartsAt?: string) {
  switch (problem) {
    case 'table_not_found':
      return reservationErrors.tableNotFound();
    case 'table_walk_in_only':
      return reservationErrors.tableWalkInOnly();
    case 'party_size_out_of_range':
      return reservationErrors.partySizeOutOfRange();
    case 'table_occupied':
      return reservationErrors.tableOccupied();
    case 'table_unavailable':
      return reservationErrors.tableUnavailable(nextStartsAt ? { nextStartsAt } : undefined);
  }
}

/** The guest as typed, with the phone in E.164 for the location's country (422 when invalid). */
export function guestDetails(
  guest: ReservationGuestInput,
  settings: ReadonlyMap<string, { value: unknown }>,
): Partial<GuestDetails> {
  let phone: string | undefined;
  if (guest.phone !== undefined) {
    const country = asCountryCode(settings.get('country')?.value as string);
    const normalised = normalisePhone(guest.phone, country);
    if (!normalised.ok) throw reservationErrors.phoneInvalid('guest.phone');
    phone = normalised.e164;
  }
  return {
    ...(guest.name !== undefined && { name: guest.name }),
    ...(guest.email !== undefined && { email: guest.email }),
    ...(phone !== undefined && { phone }),
    ...(guest.locale !== undefined && { locale: guest.locale }),
  };
}

/** The table rows; `period` and `blocking` match the reservation (its trigger checks). */
export async function insertTables(
  tx: TenantTransactionClient,
  tenantId: string,
  reservationId: string,
  locationId: string,
  tableIds: readonly string[],
  start: Date,
  end: Date,
  onTaken?: () => ApiError,
): Promise<void> {
  for (const tableId of tableIds) {
    await exclusive(
      () => tx.$executeRaw`
        INSERT INTO reservation_tables (tenant_id, reservation_id, location_id, table_id, period, blocking)
        SELECT ${tenantId}::uuid, ${reservationId}::uuid, ${locationId}::uuid, ${tableId}::uuid,
               tstzrange(${start}, ${end}, '[)'), status IN ('pending', 'booked', 'arrived', 'seated')
          FROM reservations WHERE id = ${reservationId}::uuid`,
      onTaken,
    );
  }
}

/** Runs `fn`; the exclusion constraint's violation (another booking won the race) → 409. */
export async function exclusive<T>(
  fn: () => Promise<T>,
  taken: () => ApiError = reservationErrors.tableUnavailable,
): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (isExclusionViolation(error)) throw taken();
    throw error;
  }
}

function isExclusionViolation(error: unknown): boolean {
  const text = `${String(error)} ${JSON.stringify((error as { meta?: unknown } | null)?.meta ?? null)}`;
  return text.includes('23P01') || text.includes('reservation_tables_no_overlap');
}

export async function read(tx: TenantTransactionClient, id: string): Promise<ReservationRow> {
  const row = await tx.reservation.findUnique({ where: { id }, select: RESERVATION_SELECT });
  if (!row) throw reservationErrors.reservationNotFound();
  return row;
}

function reservationFields(row: ReservationRow) {
  return {
    id: row.id,
    number: row.number,
    locationId: row.locationId,
    partySize: row.partySize,
    startsAt: row.startsAt,
    endsAt: row.endsAt,
    status: row.status,
    source: row.source,
    // Only on imported bookings.
    ...(row.channel && { channel: row.channel }),
    tableIds: row.tables.map((t) => t.tableId),
  };
}

export const reservationSnapshot = (row: ReservationRow) =>
  snapshot('reservation', reservationFields(row));

export const payloadOf = (row: ReservationRow) => ({
  reservationId: row.id,
  locationId: row.locationId,
  status: row.status,
  startsAt: row.startsAt.toISOString(),
});

/** `archived`: table ids pos has archived (only a blocking booking's count as not in service). */
export function toResponse(row: ReservationRow, archived: ReadonlySet<string>): Reservation {
  const last = row.changes[0]!;
  const blocking = (BLOCKING_STATUSES as readonly string[]).includes(row.status);
  return {
    id: row.id,
    number: row.number,
    locationId: row.locationId,
    status: row.status,
    source: row.source,
    channel: row.channel as Reservation['channel'],
    partySize: row.partySize,
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt.toISOString(),
    tableIds: row.tables.map((t) => t.tableId),
    guest: { ...row.guest, anonymisedAt: row.guest.anonymisedAt?.toISOString() ?? null },
    guestNote: row.guestNote,
    staffNote: row.staffNote,
    createdAt: row.createdAt.toISOString(),
    lastChangeId: last.id,
    lastChange: {
      id: last.id,
      fromStatus: last.fromStatus,
      toStatus: last.toStatus,
      undoesId: last.undoesId,
      actorKind: last.actorKind as 'user' | 'guest' | 'system',
      sourceOrderId: last.sourceOrderId,
      createdAt: last.createdAt.toISOString(),
    },
    tablesNotInService: blocking
      ? row.tables.map((t) => t.tableId).filter((id) => archived.has(id))
      : [],
  };
}

import { Inject, Injectable } from '@nestjs/common';
import {
  type LivePlansQuery,
  type LivePlansResponse,
  type ReservationsFloorQuery,
  type ReservationsFloorResponse,
  type SettingKey,
  type SettingValue,
  zonedDayBounds,
} from '@durby/shared';
import { Clock } from '../../platform/auth';
import { type ResolvedSettings, SettingsService } from '../../platform/config/settings';
import { AccessService, MemberNames } from '../../platform/rbac';
import { TENANT_PRISMA, type TenantPrismaClient } from '../../platform/tenancy';
import { PosFloorReader } from '../pos';
import { serviceWindows } from './availability/engine';
import { BLOCKING_STATUSES } from './bookings/bookings.service';
import { deriveFloor, firstName } from './floor/derive';
import { serviceDayBounds, serviceDayOf } from './floor/service-day';
import { readableLocation } from './setup/table-rules.service';

/**
 * The host floor (docs/modules/reservations.md → Derived floor state): a location's tables at a
 * moment, with the bookings and (today) the open pos orders on them. pos is read through its read
 * port only (ADR 0019 §7): nothing about the orders beyond when they opened and their covers, so
 * Host needs no pos order key. Everything is read in one read-only transaction (ADR 0021 §5);
 * deriveFloor does the rest.
 */
@Injectable()
export class FloorService {
  constructor(
    @Inject(TENANT_PRISMA) private readonly db: TenantPrismaClient,
    private readonly access: AccessService,
    private readonly settings: SettingsService,
    private readonly pos: PosFloorReader,
    private readonly clock: Clock,
    private readonly names: MemberNames,
  ) {}

  floor(query: ReservationsFloorQuery): Promise<ReservationsFloorResponse> {
    const { locationId } = query;
    const now = this.clock.now();
    return this.db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET TRANSACTION READ ONLY`;
        // A location the caller can't read bookings at doesn't exist for them (404, like unknown ids).
        await readableLocation(tx, this.access, locationId);
        const resolved = await this.settings.all({ locationId }, tx);
        const timeZone = setting(resolved, 'timezone');
        const hours = {
          openingHours: setting(resolved, 'openingHours'),
          closedDates: setting(resolved, 'closedDates'),
          serviceHours: setting(resolved, 'reservations.serviceHours'),
        };

        // The moment: now, `at`, or a date (today = now; another day = its first service window). Days are service
        // days: a window past midnight belongs to the day it starts, so Now at 00:30 inside last night's 18:00–02:00
        // service is still last night, live, with its guests in the room (Host map).
        const today = serviceDayOf(now, timeZone, hours).date;
        let at = now;
        if (query.at) at = new Date(query.at);
        const date = query.at ? serviceDayOf(at, timeZone, hours).date : (query.date ?? today);
        const windows = serviceWindows({ date, timeZone, settings: hours });
        if (!query.at && date !== today) {
          at = new Date(windows[0]?.start ?? zonedDayBounds(date, timeZone).start.getTime());
        }
        const live = date === today;

        // The service day's bookings: after midnight up to the end of its last window, not those of the night before.
        const day = serviceDayBounds(date, timeZone, hours);
        const [tables, rules, bookings, openOrders] = [
          await this.pos.tablesAt(locationId, tx),
          await tx.reservationTableRule.findMany({
            where: { locationId },
            select: { tableId: true, bookingMode: true, minParty: true, maxParty: true },
          }),
          // What can be current or next at `at` that day; live, seated parties until finished (overrun).
          await tx.reservation.findMany({
            where: {
              locationId,
              status: { in: [...BLOCKING_STATUSES] },
              startsAt: { lt: day.end },
              OR: [{ endsAt: { gt: at } }, ...(live ? [{ status: 'seated' as const }] : [])],
            },
            select: {
              id: true,
              status: true,
              partySize: true,
              startsAt: true,
              endsAt: true,
              seatedAt: true,
              guest: { select: { name: true } },
              tables: { select: { tableId: true } },
            },
          }),
          live ? await this.pos.openOrders(locationId, tx) : [],
        ];

        const modeOf = new Map(rules.map((r) => [r.tableId, r.bookingMode]));
        const ruleOf = new Map(rules.map((r) => [r.tableId, r]));
        // The waiter's first name only (the bill prints the whole name); the order itself stays in pos.
        const waiters = await this.names.forUsers(
          tx,
          openOrders.map((o) => o.openedByUserId),
        );
        const states = deriveFloor({
          at,
          now,
          live,
          timeZone,
          slotIntervalMinutes: setting(resolved, 'reservations.slotIntervalMinutes'),
          horizonMinutes: setting(resolved, 'reservations.floorHorizonMinutes'),
          turnTimes: setting(resolved, 'reservations.turnTimes'),
          tables: tables.map((t) => ({
            id: t.id,
            seats: t.seats,
            bookingMode: modeOf.get(t.id) ?? 'all',
          })),
          bookings: bookings.map((b) => ({
            id: b.id,
            // The where clause keeps blocking statuses only.
            status: b.status as (typeof BLOCKING_STATUSES)[number],
            partySize: b.partySize,
            start: b.startsAt,
            end: b.endsAt,
            seatedAt: b.seatedAt,
            tableIds: b.tables.map((t) => t.tableId),
            guestName: b.guest.name,
          })),
          openOrders: openOrders.map((o) => ({
            tableId: o.tableId,
            openedAt: o.openedAt,
            covers: o.covers,
            servedBy: firstName(waiters.get(o.openedByUserId)),
          })),
        });

        return {
          data: tables.map((table, i) => {
            const { current, next, state, overrun, walkInOnly } = states[i]!;
            const occupied = state === 'occupied';
            return {
              id: table.id,
              locationId: table.locationId,
              name: table.name,
              seats: table.seats,
              areaId: table.areaId,
              area: table.area,
              shape: table.shape,
              color: table.color,
              sortOrder: table.sortOrder,
              state,
              overrun,
              walkInOnly,
              // Free but not cleaned yet after the last guests (pos.tableCleaning): a badge, still bookable.
              needsCleaning: !occupied && table.needsCleaningSince !== null,
              // The covers range (host party fit): the rule's, or 1 to the seats without one.
              minParty: ruleOf.get(table.id)?.minParty ?? 1,
              maxParty: ruleOf.get(table.id)?.maxParty ?? null,
              current: current && {
                ...current,
                since: current.since.toISOString(),
                until: current.until?.toISOString() ?? null,
              },
              next: next && { ...next, startsAt: next.startsAt.toISOString() },
              occupied,
              occupiedSince: occupied ? current!.since.toISOString() : null,
              covers: occupied ? current!.partySize : null,
            };
          }),
          at: at.toISOString(),
          date,
          live,
          timeZone,
          horizonMinutes: setting(resolved, 'reservations.floorHorizonMinutes'),
          slotIntervalMinutes: setting(resolved, 'reservations.slotIntervalMinutes'),
          walkInAllowed: !setting(resolved, 'reservations.walkInHiddenRoles').includes(
            (await this.access.current(tx)).roleId ?? '',
          ),
          serviceWindows: windows.map((w) => ({
            start: new Date(w.start).toISOString(),
            end: new Date(w.end).toISOString(),
          })),
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  /**
   * The location's published floor plans for the host map (docs/modules/reservations.md → Host map): layout only,
   * through pos's read port, on the booking key. Host holds no pos order key and gets no order data here.
   */
  plans(query: LivePlansQuery): Promise<LivePlansResponse> {
    return this.db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET TRANSACTION READ ONLY`;
        await readableLocation(tx, this.access, query.locationId);
        return { data: await this.pos.livePlans(query.locationId, tx) };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }
}

/** A resolved value; every registered key resolves (code default at the latest). */
function setting<K extends SettingKey>(resolved: ResolvedSettings, key: K): SettingValue<K> {
  return resolved.get(key)?.value as SettingValue<K>;
}

'use client';

import type { FloorPlanTable, LivePlan, LocationSummary } from '@durby/shared';
import {
  BellRing,
  CalendarClock,
  ChevronRight,
  Clock,
  CloudOff,
  ReceiptText,
  Sparkles,
  Users,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { useT } from '../../app/labels-provider';
import { useAuth } from '../../app/providers';
import { keepLast, rememberGood } from '../../lib/offline/last-good';
import { orderQueue } from '../../lib/offline/queue';
import type { TillTable } from '../../lib/offline/till-store';
import { useOrderQueue, useOwnerKey } from '../../lib/offline/use-order-queue';
import { loadFloor } from '../../lib/pos/api';
import { loadTillMenu, loadTillPrices } from '../../lib/pos/till-menu';
import { stayWithin } from '../../lib/pos/stay';
import { seatingOf } from '../../lib/pos/chairs';
import { FLOOR_AREA_PARAM } from '../../lib/pos/floor-area';
import { loadLivePlans } from '../../lib/pos/floor-plan-api';
import { durationLabel, minutesSince } from '../../lib/pos/format';
import { loadFloor as loadReservationsFloor } from '../../lib/reservations/host';
import {
  reservationsVisible,
  type ServiceBadge,
  serviceBadges,
} from '../../lib/reservations/service';
import { useNow } from '../../lib/pos/use-now';
import { useLiveRefresh } from '../../lib/realtime/use-live-refresh';
import { useMediaQuery } from '../../lib/use-media-query';
import { useResource } from '../../lib/use-resource';
import { loadLocations } from '../../lib/users/api';
import { cn } from '../../lib/utils';
import { TableShapeBox } from '../tables/plan/plan-canvas';
import { ZoomablePlan } from '../tables/plan/zoomable-plan';
import { NoLocations } from '../settings/locations-page';
import { Button } from '../ui/button';
import { Label } from '../ui/label';
import { Select } from '../ui/select';
import { Loaded, NoAccess } from '../users/common';
import { MoneyProvider, useMoney } from './money';
import { PrintWarnings } from './print-warnings';
import { PrinterCommandRunner } from './printer-command-runner';
import { TableIcon } from './table-icon';

/** /service: the floor, every table of a location and its open order (docs/modules/pos.md → Web). */
export function FloorPage() {
  const { session } = useAuth();
  if (!session) return null;
  if (!session.activePermissions.includes('pos.orders.read')) {
    return <NoAccess title="pos.nav.service" />;
  }
  return (
    <MoneyProvider>
      <Floor organizationId={session.activeOrganizationId} />
    </MoneyProvider>
  );
}

function Floor({ organizationId }: { organizationId: string | null }) {
  const t = useT();
  const { store } = useAuth();
  const owner = useOwnerKey();
  const [locations, reload] = useResource(organizationId, () =>
    keepLast(owner, 'locations', () => loadLocations(store)),
  );
  return (
    <Loaded resource={locations} reload={reload}>
      {(list) =>
        list.length === 0 ? (
          <div className="flex flex-col gap-6">
            <h1 className="text-2xl font-semibold">{t('pos.nav.service')}</h1>
            <NoLocations message={t('pos.floor.noLocations')} />
          </div>
        ) : (
          <LocationFloor locations={list} />
        )
      }
    </Loaded>
  );
}

type Filter = 'all' | 'open' | 'free';

/** Plans change rarely: how often the page asks again. */
const PLANS_REFRESH_MS = 5 * 60_000;

function LocationFloor({ locations }: { locations: LocationSummary[] }) {
  const t = useT();
  const { store, session } = useAuth();
  const id = useId();
  const [locationId, setLocationId] = useState(locations[0]!.id);
  const [filter, setFilter] = useState<Filter>('all');
  const owner = useOwnerKey();
  const [tables, reloadTables] = useResource<TillTable[]>(locationId, async () => {
    const floor = await keepLast(owner, `floor|${locationId}`, () => loadFloor(store, locationId));
    // A table never opened on this device can then still be opened without a connection (ADR 0098).
    if (floor.ok) for (const x of floor.data) rememberGood(owner, `floor-table|${x.id}`, x);
    return floor;
  });
  // The menu ahead, so a table can take orders when the connection drops before one was opened.
  const takes = session?.activePermissions.includes('pos.orders.take') ?? false;
  useEffect(() => {
    if (!takes || !orderQueue()) return;
    void loadTillMenu(store, owner);
    void loadTillPrices(store, owner, locationId);
  }, [store, owner, locationId, takes]);
  // Reservation badges (R1.9): only with the feature and the read key; a failed call hides them.
  const [bookings, reloadBookings] = useResource(
    reservationsVisible(session) ? locationId : null,
    () => loadReservationsFloor(store, locationId, { kind: 'now' }),
  );
  const badges = bookings.status === 'ready' ? serviceBadges(bookings.data) : null;
  const reload = () => {
    reloadTables();
    reloadBookings();
  };
  // Other waiters open and close tables, hosts seat bookings: reload on the pos and reservations
  // streams' hints, polling while a stream isn't live (ADR 0044). The clock ticks on its own.
  useLiveRefresh({
    store,
    stream: 'pos',
    locationId,
    enabled: true,
    reload: reloadTables,
    pollMs: 30_000,
  });
  useLiveRefresh({
    store,
    stream: 'reservations',
    locationId,
    enabled: reservationsVisible(session),
    reload: reloadBookings,
    pollMs: 30_000,
  });
  const now = useNow(30_000);
  // Published floor plans (ADR 0073, amended 2026-12-08): at every width, until someone chooses the list (kept in the
  // address).
  const [plans, reloadPlans] = useResource(locationId, () =>
    keepLast(owner, `plans|${locationId}`, () => loadLivePlans(store, locationId)),
  );
  useNow(PLANS_REFRESH_MS, reloadPlans);
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const livePlans = plans.status === 'ready' ? plans.data : [];
  const asList = search.get('view') === 'list';
  const setView = (view: 'plan' | 'list') => {
    const next = new URLSearchParams(search.toString());
    if (view === 'list') next.set('view', 'list');
    else next.delete('view');
    const query = next.toString();
    router.replace(query ? `${pathname}?${query}` : pathname);
  };

  // Below 640 px: one area at a time, with the filters and the areas in a bar that stays in view (docs → Phones).
  const phone = !useMediaQuery('(min-width: 640px)');
  const [chosenArea, setChosenArea] = useState(() => search.get(FLOOR_AREA_PARAM));
  const all = tables.status === 'ready' ? tables.data : [];
  const areas = [...new Set(all.map((x) => x.area ?? ''))];
  // Renamed or deleted since, or of another location: the first one.
  const area = chosenArea !== null && areas.includes(chosenArea) ? chosenArea : areas[0];
  const showArea = (next: string) => {
    setChosenArea(next);
    const query = new URLSearchParams(search.toString());
    query.set(FLOOR_AREA_PARAM, next);
    // Without asking the server, so areas can be switched without a connection (ADR 0098).
    window.history.replaceState(null, '', `${pathname}?${query.toString()}`);
    window.scrollTo(0, 0);
  };
  const list = phone ? all.filter((x) => (x.area ?? '') === area) : all;
  const sections = floorSections(list, filter, asList ? [] : livePlans);
  // Open and free aren't known when the till was opened without a connection (ADR 0099).
  const counted = phone && tables.status === 'ready' && !list.some((x) => x.unknown);
  const countOf = (value: Filter) => list.filter((x) => matchesFilter(x, value)).length;

  const filters: { value: Filter; label: string }[] = [
    { value: 'all', label: t('pos.floor.filterAll') },
    { value: 'open', label: t('pos.floor.open') },
    { value: 'free', label: t('pos.floor.free') },
  ];

  const filterGroup = (
    <div
      role="group"
      aria-label={t('pos.floor.filter')}
      className="flex rounded-md border border-border bg-card p-1"
    >
      {filters.map((f) => (
        <Button
          key={f.value}
          variant={filter === f.value ? 'default' : 'ghost'}
          className={phone ? 'flex-1 px-2' : 'px-4'}
          aria-pressed={filter === f.value}
          onClick={() => setFilter(f.value)}
        >
          {f.label}
          {counted && <span className="tabular-nums">{countOf(f.value)}</span>}
        </Button>
      ))}
    </div>
  );

  return (
    <div className="flex flex-col gap-5 max-sm:gap-3">
      {/* Inside the Android app only: runs Find printer and test prints sent from Settings (ADR 0032 §15). */}
      <PrinterCommandRunner
        locationId={locationId}
        locationName={locations.find((l) => l.id === locationId)?.name ?? ''}
      />
      {/* What isn't printing at this location, with Reprint for those who print bills (ADR 0033). */}
      <PrintWarnings
        locationId={locationId}
        canReprint={session?.activePermissions.includes('pos.bills.print') ?? false}
      />
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-1">
          <h1 className="text-2xl font-semibold">{t('pos.nav.service')}</h1>
          {!phone && tables.status === 'ready' && !tables.data.some((x) => x.unknown) && (
            <p className="text-sm text-muted-foreground" data-testid="floor-summary">
              {t('pos.floor.summary', {
                open: String(tables.data.filter((x) => x.order).length),
                free: String(tables.data.filter((x) => !x.order).length),
              })}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-end gap-3">
          {locations.length > 1 && (
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-location`}>{t('pos.floor.location')}</Label>
              <Select
                id={`${id}-location`}
                value={locationId}
                onChange={(e) => setLocationId(e.target.value)}
              >
                {locations.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </Select>
            </div>
          )}
          {livePlans.length > 0 && (
            <div
              role="group"
              aria-label={t('pos.plan.view.label')}
              className="flex rounded-md border border-border bg-card p-1"
              data-testid="floor-view"
            >
              {(['plan', 'list'] as const).map((view) => {
                const active = asList === (view === 'list');
                return (
                  <Button
                    key={view}
                    variant={active ? 'default' : 'ghost'}
                    className="px-4"
                    aria-pressed={active}
                    onClick={() => setView(view)}
                  >
                    {t(`pos.plan.view.${view}`)}
                  </Button>
                );
              })}
            </div>
          )}
          {!phone && filterGroup}
        </div>
      </div>
      {phone && (
        <div
          className="sticky top-0 z-20 -mx-4 flex flex-col gap-2 border-b border-border bg-background px-4 py-2"
          data-testid="floor-bar"
        >
          {filterGroup}
          {areas.length > 1 && (
            <div
              role="group"
              aria-label={t('pos.floor.areas')}
              className="-mx-4 flex gap-2 overflow-x-auto px-4 py-0.5"
              data-testid="floor-areas"
            >
              {areas.map((name) => {
                // Only one area is in view: food waiting in another one shows on its button.
                const ready = all
                  .filter((x) => (x.area ?? '') === name)
                  .reduce((sum, x) => sum + (x.order?.readyCount ?? 0), 0);
                return (
                  <Button
                    key={name}
                    variant="outline"
                    className={cn(
                      'rounded-full',
                      name === area && 'border-primary bg-primary/10 font-semibold',
                    )}
                    aria-pressed={name === area}
                    onClick={() => showArea(name)}
                  >
                    {name || t('pos.floor.noArea')}
                    {ready > 0 && (
                      <span
                        className="inline-flex items-center gap-0.5 rounded-full bg-accent px-1.5 py-0.5 text-xs font-semibold text-accent-foreground"
                        data-testid="area-ready"
                      >
                        <BellRing aria-hidden className="size-3.5" />
                        <span aria-hidden>{ready}</span>
                        <span className="sr-only">
                          {t('pos.floor.ready', { count: String(ready) })}
                        </span>
                      </span>
                    )}
                  </Button>
                );
              })}
            </div>
          )}
        </div>
      )}
      <Loaded resource={tables} reload={reload}>
        {() => (
          <FloorGrid
            tables={list}
            filter={filter}
            sections={sections}
            phone={phone}
            now={now}
            badges={badges}
          />
        )}
      </Loaded>
    </div>
  );
}

/** Open or free; not known when the till was opened without a connection (ADR 0099). */
/** Everything is on a bill and a check is unpaid: the guests asked for the bill (Table states). */
const billRequested = (table: TillTable) =>
  table.order !== null &&
  table.order.itemCount > 0 &&
  table.order.unbilled === '0.00' &&
  table.order.unpaidChecks > 0;

/** Derived, never stored except the wait for Cleaned (docs/modules/pos.md → Table states). */
const stateOf = (table: TillTable): 'unknown' | 'bill' | 'open' | 'cleaning' | 'free' =>
  table.unknown
    ? 'unknown'
    : billRequested(table)
      ? 'bill'
      : table.order
        ? 'open'
        : table.needsCleaningSince
          ? 'cleaning'
          : 'free';

const STATE_LABEL = {
  unknown: 'pos.offline.stateUnknown',
  bill: 'pos.floor.billRequested',
  open: 'pos.floor.open',
  cleaning: 'pos.floor.needsCleaning',
  free: 'pos.floor.free',
} as const;

const tableState = (table: TillTable) => STATE_LABEL[stateOf(table)];

const matchesFilter = (x: TillTable, filter: Filter) =>
  filter === 'all' || x.unknown || (filter === 'open' ? x.order !== null : x.order === null);

interface FloorSection {
  area: string;
  list: TillTable[];
  plan: LivePlan | undefined;
  /** The tables shown as a list: those without a place in the plan that the filter keeps. */
  listed: TillTable[];
}

/** The areas to show; `plans` are those to draw, areas without one are lists. */
function floorSections(tables: TillTable[], filter: Filter, plans: LivePlan[]): FloorSection[] {
  // Areas in the order their first table appears; tables without one form the main room.
  const areas = new Map<string, TillTable[]>();
  for (const table of tables) {
    const area = table.area ?? '';
    areas.set(area, [...(areas.get(area) ?? []), table]);
  }
  return [...areas].flatMap(([area, list]) => {
    // Area names are unique at a location.
    const plan = area === '' ? undefined : plans.find((p) => p.areaName === area);
    const drawn = new Set(plan?.layout.tables.map((x) => x.tableId));
    // The plan keeps its tables in place and dims what the filter leaves out; a list hides it.
    const listed = list.filter((x) => !drawn.has(x.id) && matchesFilter(x, filter));
    return plan || listed.length > 0 ? [{ area, list, plan, listed }] : [];
  });
}

function FloorGrid({
  tables,
  filter,
  sections,
  phone,
  now,
  badges,
}: {
  tables: TillTable[];
  filter: Filter;
  sections: FloorSection[];
  phone: boolean;
  now: number;
  badges: ReadonlyMap<string, ServiceBadge> | null;
}) {
  const t = useT();
  if (tables.length === 0) return <p className="text-muted-foreground">{t('pos.floor.empty')}</p>;
  const matches = (x: TillTable) => matchesFilter(x, filter);
  if (!tables.some(matches))
    return <p className="text-muted-foreground">{t('pos.floor.noneMatch')}</p>;
  return (
    <div className="flex flex-col gap-6">
      {sections.map(({ area, list, plan, listed }) => (
        <section key={area} className="flex flex-col gap-3 max-sm:gap-2" data-testid="floor-area">
          {sections.length > 1 && (
            <h2 className="text-sm font-medium uppercase tracking-wide text-muted-foreground">
              {area || t('pos.floor.noArea')}
            </h2>
          )}
          {plan && (
            <AreaPlan
              plan={plan}
              tables={list}
              matches={matches}
              phone={phone}
              now={now}
              badges={badges}
            />
          )}
          {plan && listed.length > 0 && (
            <h3 className="text-sm text-muted-foreground">{t('pos.plan.others')}</h3>
          )}
          {listed.length > 0 && phone && (
            <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
              {listed.map((table) => (
                <TableRow key={table.id} table={table} now={now} badge={badges?.get(table.id)} />
              ))}
            </ul>
          )}
          {listed.length > 0 && !phone && (
            <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
              {listed.map((table) => (
                <TableTile key={table.id} table={table} now={now} badge={badges?.get(table.id)} />
              ))}
            </ul>
          )}
        </section>
      ))}
    </div>
  );
}

/** An area's published plan (ADR 0073): tables in place, with the state a waiter needs at a glance. */
function AreaPlan({
  plan,
  tables,
  matches,
  phone,
  now,
  badges,
}: {
  plan: LivePlan;
  tables: TillTable[];
  matches: (table: TillTable) => boolean;
  /** Close up on the tables, free ones outlined and open ones filled (docs → Phones). */
  phone: boolean;
  now: number;
  badges: ReadonlyMap<string, ServiceBadge> | null;
}) {
  const t = useT();
  const money = useMoney();
  const waiting = useWaitingTables();
  const byId = useMemo(() => new Map(tables.map((x) => [x.id, x])), [tables]);
  // Not here any more, or out of service: not drawn.
  const drawn = useCallback(
    (item: FloorPlanTable) => item.tableId !== null && byId.has(item.tableId),
    [byId],
  );
  return (
    <ZoomablePlan
      // A newly published version starts again from the whole room.
      key={`${plan.areaId}:${plan.version}`}
      layout={plan.layout}
      label={plan.areaName}
      testId="floor-plan"
      drawn={drawn}
      close={phone}
      // Tables that aren't on the plan are listed below it: then it leaves room for them.
      fill={tables.every((x) => plan.layout.tables.some((item) => item.tableId === x.id))}
      renderTable={(item, { detail, shape }) => {
        const table = byId.get(item.tableId!)!;
        const { order } = table;
        const badge = badges?.get(table.id);
        const open = order
          ? durationLabel(minutesSince(table.seatedAt ?? order.openedAt, now))
          : null;
        const time = open ? t(open.key, open.values) : null;
        const ready = order?.readyCount ?? 0;
        const unsent = waiting.get(table.id) ?? 0;
        const facts = [
          t(tableState(table)),
          ...(order && time ? [money(order.gross), t('pos.floor.seated', { time })] : []),
          ...(order ? [] : [t('pos.floor.seats', { count: String(table.seats) })]),
          ...(ready > 0 ? [t('pos.floor.ready', { count: String(ready) })] : []),
          ...(unsent > 0 ? [t('pos.offline.tableWaiting', { count: String(unsent) })] : []),
          ...(badge?.seatedParty != null ? [t('reservations.service.fromBooking')] : []),
          ...(badge?.next
            ? [
                t('reservations.service.next', {
                  time: badge.next.time,
                  party: t('reservations.host.partyOf', { count: String(badge.next.partySize) }),
                }),
              ]
            : []),
        ];
        const name = `${table.name}: ${facts.join(', ')}`;
        // Under 56 px on screen: the name, the state's colour and the ready bell. Larger: minutes, bill, next booking.
        const full = detail === 'full';
        return (
          // The link is the whole tap target (at least 44 px); the table is drawn at its own size inside it.
          <Link
            href={`/service/${table.id}`}
            onClick={stayWithin(`/service/${table.id}`)}
            aria-label={name}
            title={name}
            data-testid="floor-plan-table"
            data-name={table.name}
            data-state={stateOf(table)}
            data-detail={detail}
            draggable={false}
            className={cn(
              'absolute inset-0 block rounded-lg no-underline [-webkit-touch-callout:none] hover:no-underline focus-visible:outline-2',
              !matches(table) && 'opacity-35',
            )}
          >
            <span style={shape} data-testid="floor-plan-shape">
              <TableShapeBox
                shape={table.shape}
                color={table.color}
                tone={phone ? (order ? 'solid' : 'outline') : 'soft'}
                className={order && !phone ? 'border-4 border-primary! bg-primary/15!' : undefined}
                look={{
                  width: item.width,
                  height: item.height,
                  rotation: item.rotation,
                  seats: table.seats,
                  // Phones and small tables: no chairs, the plan stays clean.
                  chairs: full && !phone,
                  seating: seatingOf(plan.layout).get(item.key),
                  chairTone: order ? 'text-primary/50' : 'text-muted-foreground/40',
                }}
              >
                <span
                  className={cn(
                    'font-semibold',
                    full ? (phone ? 'text-base leading-tight' : 'text-sm') : 'text-xs',
                  )}
                >
                  {table.name}
                </span>
                {full && (
                  <span className="inline-flex items-center gap-0.5 text-xs">
                    {time ?? (
                      <>
                        <Users aria-hidden className="size-3" />
                        {table.seats}
                      </>
                    )}
                  </span>
                )}
                {full && order && (
                  <span className={cn('text-xs tabular-nums', !phone && 'text-muted-foreground')}>
                    {money(order.gross)}
                  </span>
                )}
              </TableShapeBox>
              {ready > 0 && (
                <span
                  data-testid="floor-plan-ready"
                  className={cn(
                    'absolute inline-flex items-center gap-0.5 rounded-full bg-accent text-xs font-semibold text-accent-foreground shadow-sm',
                    // On a phone clear of the table's name: further out, and only the bell on a small table.
                    phone ? '-top-3 -right-4' : '-top-2 -right-2',
                    phone && !full ? 'p-0.5' : 'px-1.5 py-0.5',
                  )}
                >
                  <BellRing aria-hidden className="size-3.5" />
                  {(full || !phone) && ready}
                </span>
              )}
              {(stateOf(table) === 'bill' || stateOf(table) === 'cleaning') && (
                <span
                  data-testid="floor-plan-state"
                  data-state={stateOf(table)}
                  className={cn(
                    'absolute -bottom-2 -right-2 inline-flex items-center rounded-full p-0.5 shadow-sm',
                    stateOf(table) === 'bill'
                      ? 'bg-accent text-accent-foreground'
                      : 'border border-border bg-card text-foreground',
                  )}
                >
                  {stateOf(table) === 'bill' ? (
                    <ReceiptText aria-hidden className="size-3.5" />
                  ) : (
                    <Sparkles aria-hidden className="size-3.5" />
                  )}
                </span>
              )}
              {unsent > 0 && (
                <span
                  data-testid="floor-plan-waiting"
                  className="absolute -top-2 -left-2 inline-flex items-center gap-0.5 rounded-full border border-border bg-card px-1.5 py-0.5 text-xs font-semibold text-foreground shadow-sm"
                >
                  <CloudOff aria-hidden className="size-3.5" />
                  {unsent}
                </span>
              )}
              {full && badge?.next && (
                <span className="absolute -bottom-2 left-1/2 inline-flex -translate-x-1/2 items-center gap-0.5 rounded-full border border-border bg-card px-1.5 text-xs whitespace-nowrap">
                  <CalendarClock aria-hidden className="size-3" />
                  {badge.next.time}
                </span>
              )}
            </span>
          </Link>
        );
      }}
    />
  );
}

/** How many orders of each table wait on this device (ADR 0098). */
function useWaitingTables(): ReadonlyMap<string, number> {
  const { own } = useOrderQueue();
  return useMemo(() => {
    const counts = new Map<string, number>();
    for (const o of own) counts.set(o.tableId, (counts.get(o.tableId) ?? 0) + 1);
    return counts;
  }, [own]);
}

/**
 * A table on a phone: what a waiter decides by (name, amount, time, what is ready). The order number and the last order
 * are on the table's own page.
 */
function TableRow({ table, now, badge }: { table: TillTable; now: number; badge?: ServiceBadge }) {
  const t = useT();
  const money = useMoney();
  const order = table.order;
  const unsent = useWaitingTables().get(table.id) ?? 0;
  const seated = order ? durationLabel(minutesSince(table.seatedAt ?? order.openedAt, now)) : null;
  const chip = 'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs';
  return (
    <li data-testid="floor-table" data-name={table.name} data-state={stateOf(table)}>
      <Link
        href={`/service/${table.id}`}
        onClick={stayWithin(`/service/${table.id}`)}
        className={cn(
          'flex min-h-16 items-center gap-3 border-l-4 py-2 pr-2 pl-3 text-foreground no-underline hover:no-underline focus-visible:outline-2 focus-visible:-outline-offset-2',
          stateOf(table) === 'bill'
            ? 'border-accent bg-accent/20'
            : order
              ? 'border-primary bg-primary/5'
              : stateOf(table) === 'cleaning'
                ? 'border-muted-foreground bg-muted'
                : 'border-transparent',
        )}
      >
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="truncate text-lg leading-tight font-semibold">{table.name}</span>
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
            {order && seated ? (
              <>
                <span className="inline-flex items-center gap-1" data-testid="floor-seated">
                  <Clock aria-hidden className="size-3.5" />
                  {t(seated.key, seated.values)}
                </span>
                <span>{t('pos.floor.items', { count: String(order.itemCount) })}</span>
              </>
            ) : (
              <span>{t('pos.floor.seats', { count: String(table.seats) })}</span>
            )}
            {order && order.readyCount > 0 && (
              <span
                className={cn(chip, 'bg-accent font-semibold text-accent-foreground')}
                data-testid="floor-ready"
              >
                <BellRing aria-hidden className="size-3.5" />
                {t('pos.floor.ready', { count: String(order.readyCount) })}
              </span>
            )}
            {unsent > 0 && (
              <span
                className={cn(chip, 'border border-border bg-card font-semibold text-foreground')}
                data-testid="floor-waiting"
              >
                <CloudOff aria-hidden className="size-3.5" />
                {t('pos.offline.tableWaiting', { count: String(unsent) })}
              </span>
            )}
            {badge && (badge.seatedParty !== null || badge.next) && (
              <span className="flex flex-wrap gap-1" data-testid="floor-booking">
                {badge.seatedParty !== null && (
                  <span className={cn(chip, 'bg-accent text-accent-foreground')}>
                    {t('reservations.service.fromBooking')}
                  </span>
                )}
                {badge.next && (
                  <span className={cn(chip, 'border border-border')}>
                    <CalendarClock aria-hidden className="size-3.5" />
                    {t('reservations.service.next', {
                      time: badge.next.time,
                      party: t('reservations.host.partyOf', {
                        count: String(badge.next.partySize),
                      }),
                    })}
                  </span>
                )}
              </span>
            )}
          </span>
        </span>
        {order ? (
          <span className="flex flex-col items-end">
            <span className="text-lg font-semibold tabular-nums">{money(order.gross)}</span>
            {billRequested(table) && (
              <span className="text-xs font-semibold" data-testid="floor-bill">
                {t('pos.floor.billRequested')}
              </span>
            )}
          </span>
        ) : (
          <span className="text-sm text-muted-foreground">{t(tableState(table))}</span>
        )}
        <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      </Link>
    </li>
  );
}

function TableTile({ table, now, badge }: { table: TillTable; now: number; badge?: ServiceBadge }) {
  const t = useT();
  const money = useMoney();
  const order = table.order;
  const unsent = useWaitingTables().get(table.id) ?? 0;
  /** "42 min" style text for the time since an instant (ADR 0069 timer). */
  const since = (iso: string) => {
    const d = durationLabel(minutesSince(iso, now));
    return t(d.key, d.values);
  };
  const bookingLine = badge && (badge.seatedParty !== null || badge.next) && (
    <span className="flex flex-wrap gap-1.5" data-testid="floor-booking">
      {badge.seatedParty !== null && (
        <span className="rounded-full bg-accent px-2 py-0.5 text-xs font-medium text-accent-foreground">
          {t('reservations.service.fromBooking')}
        </span>
      )}
      {badge.next && (
        <span className="inline-flex items-center gap-1 rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground">
          <CalendarClock aria-hidden className="size-3.5" />
          {t('reservations.service.next', {
            time: badge.next.time,
            party: t('reservations.host.partyOf', { count: String(badge.next.partySize) }),
          })}
        </span>
      )}
    </span>
  );
  return (
    <li data-testid="floor-table" data-name={table.name} data-state={stateOf(table)}>
      <Link
        href={`/service/${table.id}`}
        onClick={stayWithin(`/service/${table.id}`)}
        className={cn(
          'flex h-full min-h-32 flex-col justify-between gap-3 rounded-lg border p-4 text-foreground no-underline shadow-sm transition-colors hover:no-underline focus-visible:outline-2',
          stateOf(table) === 'bill'
            ? 'border-accent bg-accent/30 hover:bg-accent/40'
            : order
              ? 'border-primary bg-primary/10 hover:bg-primary/15'
              : stateOf(table) === 'cleaning'
                ? 'border-dashed border-muted-foreground bg-muted hover:bg-muted/80'
                : 'border-border bg-card hover:bg-muted',
        )}
      >
        <span className="flex flex-wrap items-start justify-between gap-2">
          <span className="flex items-center gap-2">
            <TableIcon shape={table.shape} color={table.color} className="size-9" />
            <span className="text-2xl font-semibold leading-none">{table.name}</span>
          </span>
          <span
            className={cn(
              'rounded-full px-2 py-0.5 text-xs font-medium',
              stateOf(table) === 'bill'
                ? 'bg-accent text-accent-foreground'
                : order
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-muted text-muted-foreground',
            )}
            data-testid="floor-state"
          >
            {t(tableState(table))}
          </span>
        </span>
        {order ? (
          <span className="flex flex-col gap-1">
            <span className="text-xl font-semibold tabular-nums">{money(order.gross)}</span>
            <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
              <span>{t('pos.floor.items', { count: String(order.itemCount) })}</span>
              <span className="inline-flex items-center gap-1" data-testid="floor-seated">
                <Clock aria-hidden className="size-3.5" />
                {t('pos.floor.seated', { time: since(table.seatedAt ?? order.openedAt) })}
              </span>
            </span>
            {table.lastOrderAt && (
              <span className="text-xs text-muted-foreground" data-testid="floor-last-order">
                {t('pos.floor.lastOrder', { time: since(table.lastOrderAt) })}
              </span>
            )}
            <span className="text-xs text-muted-foreground">{order.number}</span>
            {order.readyCount > 0 && (
              <span
                className="inline-flex items-center gap-1 self-start rounded-full bg-accent px-2 py-0.5 text-xs font-semibold text-accent-foreground"
                data-testid="floor-ready"
              >
                <BellRing aria-hidden className="size-3.5" />
                {t('pos.floor.ready', { count: String(order.readyCount) })}
              </span>
            )}
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 text-sm text-muted-foreground">
            <Users aria-hidden className="size-4" />
            {t('pos.floor.seats', { count: String(table.seats) })}
          </span>
        )}
        {unsent > 0 && (
          <span
            className="inline-flex items-center gap-1 self-start rounded-full border border-border bg-card px-2 py-0.5 text-xs font-semibold text-foreground"
            data-testid="floor-waiting"
          >
            <CloudOff aria-hidden className="size-3.5" />
            {t('pos.offline.tableWaiting', { count: String(unsent) })}
          </span>
        )}
        {bookingLine}
      </Link>
    </li>
  );
}

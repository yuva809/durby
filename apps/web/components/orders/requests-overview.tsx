'use client';

import {
  addDays,
  REQUESTS_OVERVIEW_BLOCKS,
  REQUESTS_OVERVIEW_DAYS,
  type RequestsOverviewBlock,
  type RequestsOverviewResponse,
  type RequestsOverviewSetting,
  requestsOverviewSettingSchema,
  type ResolvedSetting,
  SETTINGS,
  zonedParts,
} from '@durby/shared';
import { X } from 'lucide-react';
import Link from 'next/link';
import { type ReactNode, useId, useRef, useState } from 'react';
import { useT } from '../../app/labels-provider';
import { useAuth } from '../../app/providers';
import type { Result } from '../../lib/api-call';
import type { Session } from '../../lib/auth/session';
import { shortQuantity } from '../../lib/inventory/format';
import { loadRequestsOverview } from '../../lib/orders/overview-api';
import { moneyFormat } from '../../lib/pos/format';
import { controlOf, isValidSettingValue } from '../../lib/settings/controls';
import { putSetting } from '../../lib/settings/api';
import { useActionKey } from '../../lib/use-action-key';
import { useResource } from '../../lib/use-resource';
import { cn } from '../../lib/utils';
import { Field, FormDialog } from '../form-dialog';
import { Card } from '../ui/card';
import { Checkbox } from '../ui/checkbox';
import { Input } from '../ui/input';
import { Select } from '../ui/select';
import { Loaded } from '../users/common';
import { RequestsHints } from './requests-hints';

/** Who sees the overview of branch orders (ADR 0112): those who approve them. The api enforces the same. */
export function requestsOverviewVisible(session: Session): boolean {
  return (
    session.activeFeatures.includes('orders') &&
    session.activePermissions.includes('orders.requests.approve')
  );
}

/** Rows of a ranking before "Show all". */
const SHORT = 8;

/** When the hints speak up (ADR 0113): one setting each, next to the page's own. */
const LIMIT_KEYS = [
  'orders.quietBranchFactor',
  'orders.runsOutDays',
  'orders.notOrderedDays',
] as const;
type LimitKey = (typeof LIMIT_KEYS)[number];
type Limits = Record<LimitKey, number>;
const LIMIT_LABELS = {
  'orders.quietBranchFactor': 'orders.overview.quietFactor',
  'orders.runsOutDays': 'orders.overview.runsOutDays',
  'orders.notOrderedDays': 'orders.overview.notOrderedDays',
} as const;

interface Chosen {
  id: string;
  name: string;
}

/**
 * Branch orders at a glance (docs/modules/orders.md → Overview of branch orders, ADR 0112). `section`: below the sales
 * overview, and nothing until a branch has ordered; else it is the home page.
 */
export function RequestsOverview({
  session,
  settings,
  section = false,
}: {
  session: Session;
  settings: readonly ResolvedSetting[];
  section?: boolean;
}) {
  const value = (key: string) => settings.find((s) => s.key === key)?.value;
  const text = (key: 'locale' | 'timezone') => {
    const found = value(key);
    return typeof found === 'string' ? found : SETTINGS[key].default;
  };
  const limits = Object.fromEntries(
    LIMIT_KEYS.map((key) => {
      const found = value(key);
      return [key, typeof found === 'number' ? found : SETTINGS[key].default];
    }),
  ) as Limits;
  const stored = requestsOverviewSettingSchema.safeParse(value('orders.overview'));
  return (
    <Page
      session={session}
      locale={text('locale')}
      timeZone={text('timezone')}
      initial={stored.success ? stored.data : SETTINGS['orders.overview'].default}
      initialLimits={limits}
      section={section}
    />
  );
}

function Page({
  session,
  locale,
  timeZone,
  initial,
  initialLimits,
  section,
}: {
  session: Session;
  locale: string;
  timeZone: string;
  initial: RequestsOverviewSetting;
  initialLimits: Limits;
  section: boolean;
}) {
  const t = useT();
  const { store } = useAuth();
  const [setting, setSetting] = useState(initial);
  const [limits, setLimits] = useState(initialLimits);
  const [days, setDays] = useState<number>(initial.days);
  const [branch, setBranch] = useState<Chosen | null>(null);
  const [item, setItem] = useState<(Chosen & { unit: Unit | undefined }) | null>(null);
  // What was shown stays while the next answer loads, so a tap doesn't empty the page.
  const [last, setLast] = useState<RequestsOverviewResponse | null>(null);
  const filters = useRef<HTMLDivElement>(null);
  const to = zonedParts(new Date(), timeZone).date;
  const from = addDays(to, 1 - days);
  const [resource, reload] = useResource(
    [session.user.id, session.activeOrganizationId, from, to, branch?.id, item?.id].join('|'),
    async () => {
      const result = await loadRequestsOverview(store, {
        from,
        to,
        locationId: branch?.id ?? null,
        itemId: item?.id ?? null,
      });
      if (result.ok) setLast(result.data);
      return result;
    },
  );
  // Below the sales: only where branches do order.
  if (section && !last?.firstOrderOn) return null;
  const loading = resource.status === 'loading' && last !== null;
  const showFilters = () => filters.current?.scrollIntoView?.({ block: 'nearest' });
  const Heading = section ? 'h2' : 'h1';
  const periodText = (d: number) =>
    d === 365 ? t('orders.overview.months12') : t('orders.overview.days', { days: String(d) });
  const shows = (block: RequestsOverviewBlock) => !setting.hidden.includes(block);

  return (
    <section className="flex flex-col gap-4" data-testid="requests-overview">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Heading className="text-2xl font-semibold">
          {t(section ? 'orders.overview.section' : 'orders.overview.title')}
        </Heading>
        {session.activePermissions.includes('platform.settings.manage') && (
          <Customize
            setting={setting}
            limits={limits}
            periodText={periodText}
            onSaved={(next, nextLimits) => {
              setSetting(next);
              setLimits(nextLimits);
              setDays(next.days);
            }}
          />
        )}
      </div>
      <div ref={filters} className="flex scroll-mt-20 flex-wrap gap-2">
        <div role="group" aria-label={t('orders.overview.period')} className="flex flex-wrap gap-2">
          {REQUESTS_OVERVIEW_DAYS.map((d) => (
            <button
              key={d}
              type="button"
              aria-pressed={days === d}
              onClick={() => setDays(d)}
              className={cn(
                'min-h-9 rounded-full border border-border px-3 py-1 text-sm',
                days === d ? 'border-primary bg-primary text-primary-foreground' : 'bg-card',
              )}
              data-testid={`overview-days-${d}`}
            >
              {periodText(d)}
            </button>
          ))}
        </div>
        {branch && (
          <Filter
            text={t('orders.overview.onlyBranch', { name: branch.name })}
            onClear={() => setBranch(null)}
            testId="overview-branch-filter"
          />
        )}
        {item && (
          <Filter
            text={t('orders.overview.onlyItem', { name: item.name })}
            onClear={() => setItem(null)}
            testId="overview-item-filter"
          />
        )}
      </div>
      <Loaded resource={loading ? { status: 'ready', data: last } : resource} reload={reload}>
        {(data) =>
          data.firstOrderOn === null ? (
            <p className="text-muted-foreground" data-testid="requests-overview-none">
              {t('orders.overview.none')}
            </p>
          ) : (
            <div
              aria-busy={loading}
              className={cn('flex flex-col gap-4 transition-opacity', loading && 'opacity-60')}
            >
              {shows('figures') && <Figures data={data} days={days} locale={locale} />}
              {shows('hints') && (
                <RequestsHints
                  resourceKey={`${session.activeOrganizationId}|${JSON.stringify(limits)}`}
                  locale={locale}
                  onBranch={(chosen) => {
                    setBranch(chosen);
                    showFilters();
                  }}
                  onItem={({ itemId, name, unit }) => {
                    setItem({ id: itemId, name, unit });
                    showFilters();
                  }}
                />
              )}
              {shows('trend') && <Trend data={data} locale={locale} />}
              <div className="grid items-start gap-4 lg:grid-cols-2">
                {shows('branches') && (
                  <Ranking
                    key={`branches-${item?.id ?? ''}`}
                    title={t('orders.overview.branches')}
                    hint={t('orders.overview.branchesHint')}
                    chosen={branch?.id ?? null}
                    onChoose={(chosen) => {
                      setBranch(chosen);
                      showFilters();
                    }}
                    testId="overview-branches"
                    rows={data.branches.map((b) => ({
                      id: b.locationId,
                      name: b.name,
                      orders: b.orders,
                      detail:
                        b.orders === 0
                          ? null
                          : b.quantity !== null
                            ? quantityText(t, b.quantity, item?.unit)
                            : b.value === null
                              ? null
                              : moneyFormat(locale, data.currency)(b.value),
                    }))}
                  />
                )}
                {shows('items') && (
                  <Ranking
                    key={`items-${branch?.id ?? ''}`}
                    title={t('orders.overview.items')}
                    hint={t('orders.overview.itemsHint')}
                    chosen={item?.id ?? null}
                    onChoose={(chosen) => {
                      const unit = data.items.find((i) => i.itemId === chosen?.id)?.unit;
                      setItem(chosen && { ...chosen, unit });
                      showFilters();
                    }}
                    testId="overview-items"
                    rows={data.items.map((i) => ({
                      id: i.itemId,
                      name: i.name,
                      orders: i.orders,
                      detail: quantityText(t, i.quantity, i.unit),
                    }))}
                  />
                )}
              </div>
            </div>
          )
        }
      </Loaded>
    </section>
  );
}

type T = ReturnType<typeof useT>;
type Unit = RequestsOverviewResponse['items'][number]['unit'];

const quantityText = (t: T, quantity: string, unit: Unit | undefined) =>
  unit ? `${shortQuantity(quantity)} ${t(`inventory.units.${unit}`)}` : shortQuantity(quantity);

const ordersText = (t: T, count: number) =>
  count === 1 ? t('orders.overview.one') : t('orders.overview.count', { count: String(count) });

/** A filter in use, and the way out of it. */
function Filter({ text, onClear, testId }: { text: string; onClear: () => void; testId: string }) {
  const t = useT();
  return (
    <button
      type="button"
      onClick={onClear}
      className="inline-flex min-h-9 max-w-full items-center gap-1.5 rounded-full border border-primary bg-card px-3 py-1 text-left text-sm"
      data-testid={testId}
    >
      <span className="min-w-0 break-words">{text}</span>
      <X aria-hidden className="size-4 shrink-0" />
      <span className="sr-only">{t('orders.overview.clear')}</span>
    </button>
  );
}

function Figures({
  data,
  days,
  locale,
}: {
  data: RequestsOverviewResponse;
  days: number;
  locale: string;
}) {
  const t = useT();
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const change = data.previousOrders === null ? null : data.orders - data.previousOrders;
  const values = { count: String(Math.abs(change ?? 0)), days: String(days) };
  const hours = data.arrivalHours;
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="overview-figures">
      <Figure
        label={t('orders.overview.orders')}
        value={number.format(data.orders)}
        note={
          change === null
            ? t('orders.overview.noEarlier')
            : change === 0
              ? t('orders.overview.same', values)
              : t(change > 0 ? 'orders.overview.more' : 'orders.overview.fewer', values)
        }
      >
        {data.waiting > 0 && (
          <Link href="/requests?tab=open" className="text-sm" data-testid="overview-waiting">
            {t('orders.overview.waiting', { count: String(data.waiting) })}
          </Link>
        )}
      </Figure>
      {data.goods && (
        <Figure
          label={t('orders.overview.goods')}
          value={moneyFormat(locale, data.currency)(data.goods.value)}
          note={
            data.goods.withoutCost > 0
              ? t('orders.overview.withoutCost', { count: String(data.goods.withoutCost) })
              : t('orders.overview.perOrder')
          }
        />
      )}
      <Figure
        label={t('orders.overview.arrival')}
        value={
          hours === null
            ? t('orders.overview.unknown')
            : hours < 24
              ? t('orders.overview.hours', { hours: number.format(hours) })
              : t('orders.overview.daysLong', { days: number.format(hours / 24) })
        }
        note={t(hours === null ? 'orders.overview.noArrival' : 'orders.overview.average')}
      />
      <Figure
        label={t('orders.overview.complete')}
        value={
          data.lines === 0
            ? t('orders.overview.unknown')
            : // Rounded down: 100 % only when nothing was short.
              new Intl.NumberFormat(locale, { style: 'percent' }).format(
                Math.floor((data.linesInFull / data.lines) * 100) / 100,
              )
        }
        note={
          data.lines === 0
            ? t('orders.overview.noArrival')
            : t('orders.overview.completeHint', {
                full: number.format(data.linesInFull),
                lines: number.format(data.lines),
              })
        }
      />
    </div>
  );
}

function Figure({
  label,
  value,
  note,
  children,
}: {
  label: string;
  value: string;
  note: string;
  children?: ReactNode;
}) {
  return (
    <Card className="flex min-w-0 flex-col gap-1 p-4">
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className="text-xl font-semibold break-words tabular-nums sm:text-2xl">{value}</p>
      <p className="text-xs text-muted-foreground">{note}</p>
      {children}
    </Card>
  );
}

/** Orders per day, week or month: one series of columns; a tap or focus says which days a column is. */
function Trend({ data, locale }: { data: RequestsOverviewResponse; locale: string }) {
  const t = useT();
  const [shown, setShown] = useState<string | null>(null);
  const top = Math.max(...data.trend.map((c) => c.orders), 1);
  const format = (day: string, options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' }).format(
      new Date(`${day}T00:00:00Z`),
    );
  const label = (day: string) =>
    data.bucket === 'month'
      ? format(day, { month: 'short' })
      : format(day, { day: 'numeric', month: 'numeric' });
  const range = ({ from, to }: { from: string; to: string }) => {
    const long = { day: 'numeric', month: 'short' } as const;
    return from === to ? format(from, long) : `${format(from, long)} – ${format(to, long)}`;
  };
  const readout = (c: { from: string; to: string; orders: number }) =>
    t('orders.overview.trend.readout', { range: range(c), count: String(c.orders) });
  const chosen = data.trend.find((c) => c.from === shown) ?? data.trend.at(-1);
  // Many columns: a label under every second or third one.
  const every = Math.ceil(data.trend.length / 9);
  return (
    <Card className="flex flex-col gap-3 p-4">
      <h3 className="font-medium">{t(`orders.overview.trend.${data.bucket}`)}</h3>
      <p
        className="min-h-5 text-sm text-muted-foreground"
        aria-live="polite"
        data-testid="overview-trend-readout"
      >
        {chosen ? readout(chosen) : null}
      </p>
      <div className="flex gap-1" data-testid="overview-trend">
        {data.trend.map((c, i) => (
          <button
            key={c.from}
            type="button"
            aria-label={readout(c)}
            onClick={() => setShown(c.from)}
            onMouseEnter={() => setShown(c.from)}
            onFocus={() => setShown(c.from)}
            className="group flex min-w-0 flex-1 flex-col items-center gap-1"
          >
            <span aria-hidden className="text-xs tabular-nums">
              {c.orders > 0 && data.trend.length <= 16 ? c.orders : '\u00a0'}
            </span>
            <span className="flex h-28 w-full items-end justify-center border-b">
              <span
                className={cn(
                  'block w-full max-w-8 rounded-t bg-primary',
                  chosen?.from === c.from ? '' : 'opacity-60 group-hover:opacity-100',
                )}
                style={{ height: `${(c.orders / top) * 100}%` }}
              />
            </span>
            <span
              aria-hidden
              className="text-xs whitespace-nowrap text-muted-foreground tabular-nums"
            >
              {(data.trend.length - 1 - i) % every === 0 ? label(c.from) : '\u00a0'}
            </span>
          </button>
        ))}
      </div>
    </Card>
  );
}

interface Row extends Chosen {
  orders: number;
  detail: string | null;
}

/** Most orders first, a bar each; tapping a row filters the page by it, tapping it again stops that. */
function Ranking({
  title,
  hint,
  rows,
  chosen,
  onChoose,
  testId,
}: {
  title: string;
  hint: string;
  rows: readonly Row[];
  chosen: string | null;
  onChoose: (row: Chosen | null) => void;
  testId: string;
}) {
  const t = useT();
  const [all, setAll] = useState(false);
  const top = Math.max(...rows.map((r) => r.orders), 1);
  const at = rows.findIndex((r) => r.id === chosen);
  // The chosen row is never behind "Show all".
  const listed = all || at >= SHORT ? rows : rows.slice(0, SHORT);
  return (
    <Card className="flex min-w-0 flex-col gap-3 p-4" data-testid={testId}>
      <div>
        <h3 className="font-medium">{title}</h3>
        <p className="text-xs text-muted-foreground">{hint}</p>
      </div>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('orders.overview.noItems')}</p>
      ) : (
        <ol className="flex flex-col gap-1">
          {listed.map((r) => (
            <li key={r.id}>
              <button
                type="button"
                aria-pressed={chosen === r.id}
                onClick={() => onChoose(chosen === r.id ? null : { id: r.id, name: r.name })}
                className={cn(
                  'flex w-full flex-col gap-1.5 rounded-md px-2 py-2 text-left text-sm hover:bg-muted',
                  chosen === r.id && 'bg-muted',
                )}
                data-testid={`${testId}-row`}
              >
                <span className="flex items-baseline justify-between gap-3">
                  <span className="min-w-0 font-medium break-words">{r.name}</span>
                  <span className="shrink-0 text-right text-muted-foreground tabular-nums">
                    {ordersText(t, r.orders)}
                    {r.detail && ` · ${r.detail}`}
                  </span>
                </span>
                <span aria-hidden className="block h-2 rounded-full bg-muted">
                  <span
                    className="block h-2 rounded-full bg-primary"
                    style={{ width: `${(r.orders / top) * 100}%` }}
                  />
                </span>
              </button>
            </li>
          ))}
        </ol>
      )}
      {rows.length > SHORT && at < SHORT && (
        <button
          type="button"
          className="min-h-9 self-start px-2 text-sm text-primary"
          onClick={() => setAll(!all)}
          data-testid={`${testId}-all`}
        >
          {all
            ? t('orders.overview.less')
            : t('orders.overview.all', { count: String(rows.length) })}
        </button>
      )}
    </Card>
  );
}

/** The organization's own overview (setting `orders.overview`): the period it opens with and the blocks shown. */
function Customize({
  setting,
  limits,
  periodText,
  onSaved,
}: {
  setting: RequestsOverviewSetting;
  limits: Limits;
  periodText: (days: number) => string;
  onSaved: (setting: RequestsOverviewSetting, limits: Limits) => void;
}) {
  const t = useT();
  const id = useId();
  const { store } = useAuth();
  const action = useActionKey();
  const [draft, setDraft] = useState(setting);
  const [texts, setTexts] = useState<Partial<Record<LimitKey, string>>>({});
  const textOf = (key: LimitKey) => texts[key] ?? String(limits[key]);
  const valid = (key: LimitKey) =>
    /^\d+$/.test(textOf(key).trim()) && isValidSettingValue(key, Number(textOf(key)));
  const typed = () =>
    Object.fromEntries(LIMIT_KEYS.map((key) => [key, Number(textOf(key))])) as Limits;

  async function save(): Promise<Result<unknown>> {
    let result: Result<unknown> = await putSetting(store, action, 'orders.overview', draft);
    for (const key of LIMIT_KEYS) {
      if (!result.ok) return result;
      const next = typed()[key];
      if (next !== limits[key]) result = await putSetting(store, action, key, next);
    }
    return result;
  }
  return (
    <FormDialog
      trigger={t('orders.overview.customize')}
      triggerVariant="outline"
      testId="overview-customize"
      title={t('orders.overview.customizeTitle')}
      onOpen={() => {
        setDraft(setting);
        setTexts({});
      }}
      submit={() => (LIMIT_KEYS.every(valid) ? save() : null)}
      onDone={() => onSaved(draft, typed())}
    >
      <p className="text-sm text-muted-foreground">{t('orders.overview.customizeHint')}</p>
      <Field id={`${id}-days`} label={t('orders.overview.startPeriod')} problem={null}>
        <Select
          id={`${id}-days`}
          value={String(draft.days)}
          onChange={(e) => {
            const days = REQUESTS_OVERVIEW_DAYS.find((d) => String(d) === e.target.value);
            if (days) setDraft((d) => ({ ...d, days }));
          }}
          data-testid="overview-start-days"
        >
          {REQUESTS_OVERVIEW_DAYS.map((d) => (
            <option key={d} value={d}>
              {periodText(d)}
            </option>
          ))}
        </Select>
      </Field>
      <fieldset className="flex flex-col gap-1">
        <legend className="mb-1 text-sm font-medium">{t('orders.overview.shown')}</legend>
        {REQUESTS_OVERVIEW_BLOCKS.map((block) => (
          <label key={block} className="flex min-h-9 items-center gap-2 text-sm">
            <Checkbox
              checked={!draft.hidden.includes(block)}
              onCheckedChange={(on) =>
                setDraft((d) => ({
                  ...d,
                  hidden: on === true ? d.hidden.filter((b) => b !== block) : [...d.hidden, block],
                }))
              }
              data-testid={`overview-block-${block}`}
            />
            {t(`orders.overview.blocks.${block}`)}
          </label>
        ))}
      </fieldset>
      {!draft.hidden.includes('hints') && (
        <fieldset className="flex flex-col gap-3">
          <legend className="mb-1 text-sm font-medium">{t('orders.overview.limits')}</legend>
          {LIMIT_KEYS.map((key) => {
            const control = controlOf(key);
            return (
              <Field
                key={key}
                id={`${id}-${key}`}
                label={t(LIMIT_LABELS[key])}
                problem={
                  valid(key) || control?.kind !== 'number'
                    ? null
                    : t('orders.overview.limitProblem', {
                        min: String(control.min),
                        max: String(control.max),
                      })
                }
              >
                <Input
                  id={`${id}-${key}`}
                  inputMode="numeric"
                  value={textOf(key)}
                  onChange={(e) => setTexts((all) => ({ ...all, [key]: e.target.value }))}
                  className="w-24"
                  aria-invalid={!valid(key)}
                  data-testid={`overview-limit-${key}`}
                />
              </Field>
            );
          })}
        </fieldset>
      )}
    </FormDialog>
  );
}

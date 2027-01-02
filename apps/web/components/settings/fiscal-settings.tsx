'use client';

import type { FiscalTransactionIssue, FiscalUnit, LocationSummary } from '@durby/shared';
import { ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { Notice } from '../../app/auth-layout';
import { useT } from '../../app/labels-provider';
import { useAuth } from '../../app/providers';
import { errorLabel } from '../../lib/auth/errors';
import { enableFiscal, loadFiscalIssues, loadFiscalUnits, retryFiscal } from '../../lib/fiscal/api';
import { ActionKey } from '../../lib/idempotency';
import { loadLocations } from '../../lib/users/api';
import { useResource } from '../../lib/use-resource';
import { cn } from '../../lib/utils';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { useBrand } from '../theme-provider';
import { Card } from '../ui/card';
import { Loaded, NoAccess } from '../users/common';
import { ElsterData } from './fiscal-elster';
import { FiscalExports } from './fiscal-export';
import { TseWait } from './tse-wait';

/**
 * Settings → Fiscal (docs/modules/fiscal.md, ADR 0090): each location's TSE at fiskaly. Owners switch a location on;
 * a setup that stopped (fiskaly unreachable) continues with the same button. Shows the serials the tax office
 * registration (ELSTER) needs.
 */
export function FiscalSettingsPage() {
  const t = useT();
  const brand = useBrand();
  const { store, session } = useAuth();
  const [units, reloadUnits] = useResource(session?.activeOrganizationId ?? null, () =>
    loadFiscalUnits(store),
  );
  const [locations, reloadLocations] = useResource(session?.activeOrganizationId ?? null, () =>
    loadLocations(store),
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  if (!session) return null;
  if (!session.activePermissions.includes('platform.settings.read'))
    return <NoAccess title="fiscal.settings.title" />;
  const canManage = session.activePermissions.includes('platform.settings.manage');

  async function enable(locationId: string) {
    setBusy(locationId);
    setFailure(null);
    const r = await enableFiscal(store, new ActionKey(), locationId);
    setBusy(null);
    if (!r.ok) setFailure(t(errorLabel(r.code)));
    reloadUnits();
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 className="text-lg font-semibold">{t('fiscal.settings.title')}</h2>
        <p className="max-w-2xl text-sm text-muted-foreground">{t('fiscal.settings.intro')}</p>
      </div>
      <Notice text={failure} tone="error" />
      <Loaded resource={locations} reload={reloadLocations}>
        {(locs: LocationSummary[]) => (
          <Loaded resource={units} reload={reloadUnits}>
            {(list: FiscalUnit[]) => (
              <div className="flex flex-col gap-3" data-testid="fiscal-units">
                {locs
                  .filter((l) => !l.archivedAt)
                  .map((location) => {
                    const unit = list.find((u) => u.locationId === location.id);
                    return (
                      <Card
                        key={location.id}
                        className="flex flex-col gap-2 p-4"
                        data-testid="fiscal-unit"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-medium">{location.name}</span>
                          <Badge
                            className={cn(unit?.state === 'ready' && 'border-primary text-primary')}
                            data-testid="fiscal-unit-state"
                          >
                            {t(`fiscal.settings.state.${unit?.state ?? 'off'}`)}
                          </Badge>
                        </div>
                        {unit?.state === 'ready' && (
                          <dl className="grid grid-cols-[auto_1fr] gap-x-3 text-xs text-muted-foreground">
                            <dt>{t('fiscal.receipt.tseSerial')}</dt>
                            <dd className="break-all">{unit.tssSerial}</dd>
                            <dt>{t('fiscal.receipt.clientSerial')}</dt>
                            <dd>{unit.clientSerial}</dd>
                            <dt>{t('fiscal.settings.since')}</dt>
                            <dd>{unit.readyAt ? new Date(unit.readyAt).toLocaleString() : ''}</dd>
                          </dl>
                        )}
                        {unit?.lastError && (
                          <p className="text-xs text-destructive">{unit.lastError}</p>
                        )}
                        {canManage && unit?.state === 'ready' && (
                          <FiscalExports locationId={location.id} />
                        )}
                        {canManage && unit?.state !== 'ready' && (
                          <div>
                            <Button
                              onClick={() => void enable(location.id)}
                              disabled={busy !== null}
                              data-testid="fiscal-enable"
                            >
                              <ShieldCheck aria-hidden />
                              {t(unit ? 'fiscal.settings.continue' : 'fiscal.settings.enable')}
                            </Button>
                          </div>
                        )}
                      </Card>
                    );
                  })}
                <TseWait locations={locs.filter((l) => !l.archivedAt)} />
                <ElsterData units={list} software={brand.productName} />
              </div>
            )}
          </Loaded>
        )}
      </Loaded>
      {canManage && <FiscalIssues />}
    </div>
  );
}

/**
 * The outage view (ADR 0091): every TSE transaction fiskaly has not signed yet, with its last error; "Retry now"
 * signs it at once (they are also retried in the background).
 */
function FiscalIssues() {
  const t = useT();
  const { store, session } = useAuth();
  const [issues, reload] = useResource(`fiscal-issues:${session?.activeOrganizationId ?? ''}`, () =>
    loadFiscalIssues(store),
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  async function retry(id: string) {
    setBusy(id);
    setFailure(null);
    const r = await retryFiscal(store, new ActionKey(), id);
    setBusy(null);
    if (!r.ok) setFailure(t(errorLabel(r.code)));
    reload();
  }

  return (
    <section className="flex flex-col gap-2" data-testid="fiscal-issues">
      <h3 className="font-semibold">{t('fiscal.issues.title')}</h3>
      <Notice text={failure} tone="error" />
      <Loaded resource={issues} reload={reload}>
        {(list: FiscalTransactionIssue[]) =>
          list.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('fiscal.issues.none')}</p>
          ) : (
            <Card className="divide-y divide-border p-0">
              {list.map((issue) => (
                <div
                  key={issue.id}
                  className="flex flex-wrap items-center gap-3 px-4 py-3"
                  data-testid="fiscal-issue"
                >
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span className="flex flex-wrap items-center gap-2 font-medium">
                      {t(
                        issue.kind === 'cash_movement'
                          ? 'fiscal.issues.kind.cashMovement'
                          : `fiscal.issues.kind.${issue.kind}`,
                      )}
                      <Badge
                        className={
                          issue.state === 'failed'
                            ? 'bg-destructive text-primary-foreground'
                            : 'border border-border bg-transparent text-foreground'
                        }
                      >
                        {t(`fiscal.issues.state.${issue.state}`)}
                      </Badge>
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {new Date(issue.createdAt).toLocaleString()} ·{' '}
                      {t('fiscal.issues.attempts', { count: issue.attempts })}
                      {issue.lastError ? ` · ${issue.lastError}` : ''}
                    </span>
                  </div>
                  <Button
                    variant="outline"
                    disabled={busy === issue.id}
                    onClick={() => void retry(issue.id)}
                    data-testid="fiscal-issue-retry"
                  >
                    {t('fiscal.issues.retry')}
                  </Button>
                </div>
              ))}
            </Card>
          )
        }
      </Loaded>
    </section>
  );
}

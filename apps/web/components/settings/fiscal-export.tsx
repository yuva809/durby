'use client';

import type { FiscalExport } from '@durby/shared';
import { useId, useState } from 'react';
import { Notice } from '../../app/auth-layout';
import { useT } from '../../app/labels-provider';
import { useAuth } from '../../app/providers';
import { errorLabel } from '../../lib/auth/errors';
import { exportFilePath, loadExports, requestExport } from '../../lib/fiscal/api';
import { ActionKey } from '../../lib/idempotency';
import { useResource } from '../../lib/use-resource';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Loaded } from '../users/common';

const today = () => new Date().toISOString().slice(0, 10);
const firstOfYear = () => `${new Date().getFullYear()}-01-01`;

/**
 * A location's DSFinV-K exports for the tax office (ADR 0092): request one for a range of business days; fiskaly
 * makes it from the uploaded closings, then it downloads as a tar file.
 */
export function FiscalExports({ locationId }: { locationId: string }) {
  const t = useT();
  const { store } = useAuth();
  const id = useId();
  const [exports, reload] = useResource(`exports:${locationId}`, () =>
    loadExports(store, locationId),
  );
  const [from, setFrom] = useState(firstOfYear);
  const [to, setTo] = useState(today);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  async function request() {
    setBusy(true);
    setFailure(null);
    const r = await requestExport(store, new ActionKey(), { locationId, from, to });
    setBusy(false);
    if (!r.ok) setFailure(t(errorLabel(r.code)));
    reload();
  }

  async function download(e: FiscalExport) {
    setFailure(null);
    const res = await store.apiFetch(exportFilePath(e.id));
    if (!res.ok) {
      setFailure(t('fiscal.errors.exportNotReady'));
      return;
    }
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a');
    a.href = url;
    a.download = `dsfinvk-${e.from}-${e.to}.tar`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="flex flex-col gap-2 border-t border-border pt-3" data-testid="fiscal-exports">
      <p className="text-sm font-medium">{t('fiscal.export.title')}</p>
      <p className="text-xs text-muted-foreground">{t('fiscal.export.intro')}</p>
      <div className="flex flex-wrap items-end gap-2">
        <div className="grid gap-1">
          <Label htmlFor={`${id}-from`}>{t('fiscal.export.from')}</Label>
          <Input
            id={`${id}-from`}
            type="date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
            data-testid="fiscal-export-from"
          />
        </div>
        <div className="grid gap-1">
          <Label htmlFor={`${id}-to`}>{t('fiscal.export.to')}</Label>
          <Input
            id={`${id}-to`}
            type="date"
            value={to}
            onChange={(e) => setTo(e.target.value)}
            data-testid="fiscal-export-to"
          />
        </div>
        <Button
          onClick={() => void request()}
          disabled={busy || !from || !to || from > to}
          data-testid="fiscal-export-request"
        >
          {t('fiscal.export.request')}
        </Button>
        <Button variant="ghost" onClick={reload}>
          {t('fiscal.export.refresh')}
        </Button>
      </div>
      <Notice text={failure} tone="error" />
      <Loaded resource={exports} reload={reload}>
        {(list) => (
          <ul className="flex flex-col gap-1 text-sm">
            {list.map((e) => (
              <li
                key={e.id}
                className="flex flex-wrap items-center gap-2"
                data-testid="fiscal-export"
              >
                <span>
                  {e.from} – {e.to}
                </span>
                <Badge className="border border-border bg-transparent text-foreground">
                  {t(`fiscal.export.state.${e.state}`)}
                </Badge>
                {e.lastError && <span className="text-xs text-destructive">{e.lastError}</span>}
                {e.state === 'ready' && (
                  <Button
                    variant="outline"
                    onClick={() => void download(e)}
                    data-testid="fiscal-export-download"
                  >
                    {t('fiscal.export.download')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Loaded>
    </div>
  );
}

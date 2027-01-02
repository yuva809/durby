'use client';

import { DEFAULT_OPENING_HOURS, type LocationSummary, type ResolvedSetting } from '@durby/shared';
import { useId, useState } from 'react';
import { useT } from '../../app/labels-provider';
import { useAuth } from '../../app/providers';
import { deleteSetting, loadSettings, putSetting } from '../../lib/settings/api';
import { controlOf } from '../../lib/settings/controls';
import { useResource } from '../../lib/use-resource';
import { Label } from '../ui/label';
import { Select } from '../ui/select';
import { Loaded } from '../users/common';
import { SettingRow, type SettingWrites } from './settings-page';

const KEY = 'pos.tseWaitSeconds';

/** How long the till waits for the TSE (docs/modules/fiscal.md → Slow TSE, ADR 0113): everywhere or one location. */
export function TseWait({ locations }: { locations: LocationSummary[] }) {
  const t = useT();
  const id = useId();
  const { store, session } = useAuth();
  // '' = all locations (organization scope).
  const [scope, setScope] = useState('');
  const at = scope || undefined;
  const [settings, reload] = useResource(
    `tse-wait:${session?.activeOrganizationId ?? ''}:${scope}`,
    () => loadSettings(store, at),
  );
  const find = (list: ResolvedSetting[]) => list.find((s) => s.key === KEY);
  const writes: SettingWrites = {
    scope: at ? 'location' : 'organization',
    put: (action, key, value) => putSetting(store, action, key, value, at),
    remove: (action, key) => deleteSetting(store, action, key, at),
    reload: async () => {
      const result = await loadSettings(store, at);
      return result.ok ? find(result.data) : undefined;
    },
  };
  const control = controlOf(KEY);

  return (
    <section className="flex flex-col gap-3" data-testid="tse-wait">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h3 className="font-semibold">{t('fiscal.settings.waitTitle')}</h3>
        {locations.length > 0 && (
          <div className="grid min-w-56 gap-1.5">
            <Label htmlFor={`${id}-scope`}>{t('pos.billSettings.scope')}</Label>
            <Select
              id={`${id}-scope`}
              data-testid="tse-wait-scope"
              value={scope}
              onChange={(e) => setScope(e.target.value)}
            >
              <option value="">{t('pos.billSettings.wholeOrganization')}</option>
              {locations.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </Select>
          </div>
        )}
      </div>
      <Loaded resource={settings} reload={reload}>
        {(list) => {
          const setting = find(list);
          if (!setting || !control) return null;
          return (
            <SettingRow
              key={scope}
              setting={setting}
              control={control}
              openingHours={DEFAULT_OPENING_HOURS}
              writes={writes}
              editable={session?.activePermissions.includes('platform.settings.manage') ?? false}
              onSaved={reload}
            />
          );
        }}
      </Loaded>
    </section>
  );
}

'use client';

import { type Device, DEVICE_NAME_MAX_LENGTH } from '@durby/shared';
import { LogOut, Monitor, Pencil, Smartphone } from 'lucide-react';
import { useId, useState } from 'react';
import { useT } from '../../app/labels-provider';
import { useAuth } from '../../app/providers';
import { loadDevices, renameDevice, signOutDevice } from '../../lib/settings/devices-api';
import { useActionKey } from '../../lib/use-action-key';
import { useResource } from '../../lib/use-resource';
import { Field, FormDialog } from '../form-dialog';
import { Badge } from '../ui/badge';
import { Card } from '../ui/card';
import { Input } from '../ui/input';
import { ConfirmAction, Loaded, NoAccess } from '../users/common';

/** /settings/devices (docs/platform/auth.md → Devices, ADR 0100): who signs in where, and signing a lost device out. */
export function DevicesPage() {
  const t = useT();
  const { store, session } = useAuth();
  const canRead = session?.activePermissions.includes('platform.devices.read') ?? false;
  const [devices, reload] = useResource(
    canRead ? (session?.activeOrganizationId ?? null) : null,
    () => loadDevices(store),
  );
  if (!session) return null;
  if (!canRead) return <NoAccess title="platform.devicesPage.title" />;
  const canEdit = session.activePermissions.includes('platform.devices.edit');
  const seen = new Intl.DateTimeFormat(session.user.locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold">{t('platform.devicesPage.title')}</h1>
        <p className="max-w-2xl text-muted-foreground">{t('platform.devicesPage.intro')}</p>
      </div>
      <Loaded resource={devices} reload={reload}>
        {(list) =>
          list.length === 0 ? (
            <p className="text-muted-foreground">{t('platform.devicesPage.empty')}</p>
          ) : (
            <Card className="max-w-3xl p-0">
              <ul className="divide-y divide-border">
                {list.map((device) => (
                  <DeviceRow
                    key={device.id}
                    device={device}
                    seen={seen.format(new Date(device.lastSeenAt))}
                    canEdit={canEdit}
                    reload={reload}
                  />
                ))}
              </ul>
            </Card>
          )
        }
      </Loaded>
    </div>
  );
}

function DeviceRow({
  device,
  seen,
  canEdit,
  reload,
}: {
  device: Device;
  seen: string;
  canEdit: boolean;
  reload: () => void;
}) {
  const t = useT();
  const { store } = useAuth();
  const action = useActionKey();
  const kind = t('platform.devicesPage.kind', {
    browser: t(`platform.devicesPage.browsers.${device.browser}`),
    system: t(`platform.devicesPage.systems.${device.system}`),
  });
  const name = device.name ?? kind;
  const Icon = device.system === 'android' || device.system === 'ios' ? Smartphone : Monitor;
  return (
    <li
      className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
      data-testid="device-row"
    >
      <span className="flex min-w-0 items-start gap-3">
        <Icon aria-hidden className="mt-1 size-4 shrink-0 text-muted-foreground" />
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="flex flex-wrap items-center gap-2 font-medium">
            <span className="break-words">{name}</span>
            {device.current && <Badge>{t('platform.devicesPage.current')}</Badge>}
            {!device.signedIn && <Badge>{t('platform.devicesPage.signedOut')}</Badge>}
          </span>
          {device.name && <span className="text-sm text-muted-foreground">{kind}</span>}
          <span className="text-sm break-words text-muted-foreground">
            {device.lastUser
              ? t('platform.devicesPage.lastUsedBy', { time: seen, person: device.lastUser })
              : t('platform.devicesPage.lastUsed', { time: seen })}
          </span>
        </span>
      </span>
      {canEdit && (
        <span className="flex shrink-0 flex-wrap gap-2">
          <RenameDevice device={device} label={name} onDone={reload} />
          {device.signedIn && (
            <ConfirmAction
              testId="device-sign-out"
              trigger={t('platform.devicesPage.signOut')}
              triggerIcon={<LogOut aria-hidden />}
              title={t('platform.devicesPage.signOutTitle', { name })}
              description={t(
                device.current
                  ? 'platform.devicesPage.signOutCurrent'
                  : 'platform.devicesPage.signOutDescription',
              )}
              confirm={t('platform.devicesPage.signOut')}
              run={() => signOutDevice(store, action, device.id)}
              onDone={reload}
            />
          )}
        </span>
      )}
    </li>
  );
}

function RenameDevice({
  device,
  label,
  onDone,
}: {
  device: Device;
  label: string;
  onDone: () => void;
}) {
  const t = useT();
  const { store } = useAuth();
  const action = useActionKey();
  const id = useId();
  const [name, setName] = useState('');
  return (
    <FormDialog
      trigger={t('platform.devicesPage.rename')}
      triggerVariant="outline"
      triggerIcon={<Pencil aria-hidden />}
      testId="device-rename"
      title={t('platform.devicesPage.renameTitle', { name: label })}
      onOpen={() => setName(device.name ?? '')}
      // Empty: no name of its own again.
      submit={() => renameDevice(store, action, device.id, name.trim() || null)}
      onDone={onDone}
    >
      <Field id={`${id}-name`} label={t('platform.devicesPage.name')} problem={null}>
        <Input
          id={`${id}-name`}
          data-testid="device-name"
          value={name}
          maxLength={DEVICE_NAME_MAX_LENGTH}
          onChange={(e) => setName(e.target.value)}
        />
      </Field>
    </FormDialog>
  );
}

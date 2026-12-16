import { type Device, deviceListResponseSchema } from '@durby/shared';
import { type Api, list, read, type Result, write } from '../api-call';
import type { ActionKey } from '../idempotency';

/** The devices people sign in on (docs/platform/auth.md → Devices, ADR 0100). */

const PATH = '/api/v1/devices';

export const loadDevices = (store: Api): Promise<Result<Device[]>> =>
  read(store, PATH, list(deviceListResponseSchema));

export const renameDevice = (store: Api, action: ActionKey, id: string, name: string | null) =>
  write(store, action, `${PATH}/${id}`, 'PATCH', { name });

export const signOutDevice = (store: Api, action: ActionKey, id: string) =>
  write(store, action, `${PATH}/${id}/sign-out`, 'POST');

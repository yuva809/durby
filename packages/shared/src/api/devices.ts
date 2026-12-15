import { z } from 'zod';

/** /api/v1/devices (docs/platform/auth.md → Devices, ADR 0100). */

export const DEVICE_NAME_MAX_LENGTH = 60;

/** `app`: the Durby app on Android. */
export const DEVICE_BROWSERS = [
  'app',
  'chrome',
  'edge',
  'firefox',
  'safari',
  'samsung',
  'other',
] as const;
export const DEVICE_SYSTEMS = ['android', 'ios', 'windows', 'macos', 'linux', 'other'] as const;

export type DeviceBrowser = (typeof DEVICE_BROWSERS)[number];
export type DeviceSystem = (typeof DEVICE_SYSTEMS)[number];

export const deviceSchema = z.object({
  id: z.uuid(),
  name: z.string().nullable(),
  browser: z.enum(DEVICE_BROWSERS).catch('other'),
  system: z.enum(DEVICE_SYSTEMS).catch('other'),
  lastSeenAt: z.iso.datetime(),
  /** Email of the person who used it last; null when the account is gone. */
  lastUser: z.string().nullable(),
  /** Somebody is signed in to this organization there. */
  signedIn: z.boolean(),
  /** The device this request came from. */
  current: z.boolean(),
});

export const deviceListResponseSchema = z.object({ data: z.array(deviceSchema) });

/** PATCH /api/v1/devices/:id; null: no name. */
export const updateDeviceRequestSchema = z.strictObject({
  name: z.string().trim().min(1).max(DEVICE_NAME_MAX_LENGTH).nullable(),
});

export const DEVICE_ERROR_CODES = ['devices.not_found'] as const;

export type DeviceErrorCode = (typeof DEVICE_ERROR_CODES)[number];
export type Device = z.infer<typeof deviceSchema>;
export type DeviceListResponse = z.infer<typeof deviceListResponseSchema>;
export type UpdateDeviceRequest = z.infer<typeof updateDeviceRequestSchema>;

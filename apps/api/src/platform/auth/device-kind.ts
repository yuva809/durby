import type { DeviceBrowser, DeviceSystem } from '@durby/shared';

/** What a user agent says the device is, for people to recognize it. Never used for a decision. */
export function deviceKind(userAgent: string | undefined): {
  browser: DeviceBrowser;
  system: DeviceSystem;
} {
  const ua = userAgent ?? '';
  return { browser: browserOf(ua), system: systemOf(ua) };
}

/** Most browsers also name the ones they descend from, so the order matters. */
function browserOf(ua: string): DeviceBrowser {
  if (/; wv\)/.test(ua)) return 'app';
  if (/Edg(e|A|iOS)?\//.test(ua)) return 'edge';
  if (/SamsungBrowser\//.test(ua)) return 'samsung';
  if (/(Firefox|FxiOS)\//.test(ua)) return 'firefox';
  if (/(Chrome|CriOS)\//.test(ua)) return 'chrome';
  if (/Safari\//.test(ua)) return 'safari';
  return 'other';
}

function systemOf(ua: string): DeviceSystem {
  if (/Android/.test(ua)) return 'android';
  if (/iPhone|iPad|iPod/.test(ua)) return 'ios';
  if (/Windows/.test(ua)) return 'windows';
  if (/Mac OS X|Macintosh/.test(ua)) return 'macos';
  if (/Linux|CrOS/.test(ua)) return 'linux';
  return 'other';
}

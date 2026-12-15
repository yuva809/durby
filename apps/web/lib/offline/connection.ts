'use client';

import { useSyncExternalStore } from 'react';

/**
 * Whether the api answers (ADR 0098). `navigator.onLine` alone can't tell: Wi-Fi without internet counts as online. So
 * every api call reports here whether it got an answer; the browser's `offline` event only makes it quicker.
 */
let offline = false;
const listeners = new Set<() => void>();

function set(next: boolean): void {
  if (offline === next) return;
  offline = next;
  for (const listener of listeners) listener();
}

export const reportAnswered = (): void => set(false);
export const reportUnreachable = (): void => set(true);
export const isOffline = (): boolean => offline;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener('offline', reportUnreachable);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('offline', reportUnreachable);
  };
}

export const useOffline = (): boolean => useSyncExternalStore(subscribe, isOffline, () => false);

/** The gateway answered for an api that is down; a busy api (503 with Retry-After) is up. */
export const isGatewayDown = (res: Response): boolean =>
  res.status === 502 ||
  res.status === 504 ||
  (res.status === 503 && !res.headers.has('Retry-After'));

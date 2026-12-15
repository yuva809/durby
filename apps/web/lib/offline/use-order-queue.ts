'use client';

import { useEffect, useEffectEvent, useMemo, useSyncExternalStore } from 'react';
import { useAuth } from '../../app/providers';
import { isGatewayDown, isOffline, reportAnswered, reportUnreachable } from './connection';
import {
  deliver,
  isOwn,
  needsAttention,
  orderQueue,
  type Owner,
  ownerOf,
  type QueueSnapshot,
} from './queue';
import { ownerKey } from './till-store';

/** How often a waiting order is tried again. */
export const RETRY_MS = 15_000;

const EMPTY: QueueSnapshot = { orders: [], arrivals: [] };
const nothing = () => () => undefined;

/** Who is signed in, as the queue knows them; null without an organization. */
export function useQueueOwner(): Owner | null {
  const { session } = useAuth();
  const userId = session?.user.id ?? null;
  const organizationId = session?.activeOrganizationId ?? null;
  return useMemo(
    () => (userId && organizationId ? { userId, organizationId } : null),
    [userId, organizationId],
  );
}

/** One person's key for lib/offline/last-good. */
export function useOwnerKey(): string {
  const owner = useQueueOwner();
  return owner ? ownerKey(owner.userId, owner.organizationId) : '';
}

/** What waits on this device: this person's orders, how many are someone else's, and what just arrived. */
export function useOrderQueue() {
  const owner = useQueueOwner();
  const queue = orderQueue();
  const snapshot = useSyncExternalStore(
    queue?.subscribe ?? nothing,
    queue?.snapshot ?? (() => EMPTY),
    () => EMPTY,
  );
  return useMemo(() => {
    const own = snapshot.orders.filter((o) => isOwn(o, owner));
    return {
      own,
      others: snapshot.orders.length - own.length,
      arrivals: snapshot.arrivals.filter((a) => isOwn(a, owner)),
    };
  }, [snapshot, owner]);
}

/** Sends this person's waiting orders: at once, when the network or the page comes back, and every few seconds. */
export function useSendWaiting(): void {
  const { store, session } = useAuth();
  const owner = useQueueOwner();
  const allowed = session?.activePermissions.includes('pos.orders.take') ?? false;
  const flush = useEffectEvent(() => {
    const queue = orderQueue();
    if (!queue || !owner || !allowed) return;
    const waiting = queue
      .snapshot()
      .orders.some((o) => isOwn(o, owner) && !needsAttention(o, Date.now()));
    if (!waiting) {
      // Nothing to send: ask anyway whether the api is back, so the till leaves its offline state by itself.
      if (isOffline()) {
        store.apiFetch('/api/v1/auth/me', { cache: 'no-store' }).then((res) => {
          if (!isGatewayDown(res)) reportAnswered();
        }, reportUnreachable);
      }
      return;
    }
    void queue
      .flush(
        owner,
        (order) => deliver(store, order),
        () => ownerOf(store.get()),
      )
      .catch(() => undefined);
  });

  useEffect(() => {
    void orderQueue()
      ?.load()
      .catch(() => undefined)
      .then(() => flush());
  }, [owner, allowed]);

  useEffect(() => {
    const now = () => flush();
    const visible = () => document.visibilityState === 'visible' && flush();
    const id = window.setInterval(now, RETRY_MS);
    window.addEventListener('online', now);
    document.addEventListener('visibilitychange', visible);
    return () => {
      window.clearInterval(id);
      window.removeEventListener('online', now);
      document.removeEventListener('visibilitychange', visible);
    };
  }, []);
}

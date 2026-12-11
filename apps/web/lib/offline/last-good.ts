import type { Result } from '../api-call';
import { reportUnreachable } from './connection';
import { type SavedTill, tillStore } from './till-store';

/**
 * The last good answers of the till's reads (ADR 0098), shown while the api can't be reached. In memory; the device
 * keeps the menu, prices and tables too, to open without a connection (till-store.ts, ADR 0099). One person's at a time: another user or organization starts empty.
 */
let owner = '';
let answers = new Map<string, unknown>();

/** Wi-Fi without internet can leave a request hanging: with an older answer at hand, don't wait longer than this. */
export const PATIENCE_MS = 8_000;

const belongsTo = (who: string) => {
  if (owner === who) return;
  owner = who;
  answers = new Map();
};

export function lastGood<T>(who: string, key: string): T | undefined {
  belongsTo(who);
  return answers.get(key) as T | undefined;
}

export function rememberGood(who: string, key: string, value: unknown): void {
  belongsTo(who);
  answers.set(key, value);
}

/** Opening without a connection: what the device kept stands in for the answers. */
export function restoreGood(who: string, saved: SavedTill['answers']): void {
  belongsTo(who);
  answers = new Map(saved);
}

/** `load()`, or its last good answer when the api can't be reached. */
export async function keepLast<T>(
  who: string,
  key: string,
  load: () => Promise<Result<T>>,
): Promise<Result<T>> {
  const request = load().then((result) => {
    if (result.ok && owner === who) {
      answers.set(key, result.data);
      void tillStore()?.saveAnswer(who, key, result.data);
    }
    return result;
  });
  belongsTo(who);
  const old = answers.get(key) as T | undefined;
  if (old === undefined) return request;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const result = await Promise.race([
    request,
    new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), PATIENCE_MS);
    }),
  ]);
  clearTimeout(timer);
  if (result === null) {
    reportUnreachable();
    return { ok: true, data: old };
  }
  return !result.ok && result.unreachable ? { ok: true, data: old } : result;
}

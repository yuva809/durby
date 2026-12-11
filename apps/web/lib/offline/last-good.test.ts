import { describe, expect, it, vi } from 'vitest';
import type { Result } from '../api-call';
import { keepLast, lastGood, PATIENCE_MS } from './last-good';

const good = (data: string) => () => Promise.resolve<Result<string>>({ ok: true, data });
const down = () =>
  Promise.resolve<Result<string>>({ ok: false, code: 'unknown', unreachable: true });

describe('keepLast', () => {
  it('answers with the last good answer only when the api cannot be reached', async () => {
    expect(await keepLast('anna', 'menu', down)).toMatchObject({ ok: false });
    await keepLast('anna', 'menu', good('soup'));
    expect(await keepLast('anna', 'menu', down)).toEqual({ ok: true, data: 'soup' });
    const refused: Result<string> = { ok: false, code: 'pos.table_not_found' };
    expect(await keepLast('anna', 'menu', () => Promise.resolve(refused))).toBe(refused);
  });

  it('does not wait long for a hanging request', async () => {
    vi.useFakeTimers();
    // Its own person: the answers are module state, and another test expects none for anna.
    await keepLast('dana', 'menu', good('soup'));
    const pending = keepLast('dana', 'menu', () => new Promise<Result<string>>(() => undefined));
    await vi.advanceTimersByTimeAsync(PATIENCE_MS);
    expect(await pending).toEqual({ ok: true, data: 'soup' });
    vi.useRealTimers();
  });

  it('never shows one person what another saw', async () => {
    await keepLast('anna', 'menu', good('soup'));
    expect(lastGood('ben', 'menu')).toBeUndefined();
    expect(lastGood('anna', 'menu')).toBeUndefined();
  });
});

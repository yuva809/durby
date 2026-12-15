import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

type Handler = (event: unknown) => void;

/** Opens `path` through the service worker; what it answers, or 'browser' when it stays out of it. */
async function navigate(
  path: string,
  { shell = true, network }: { shell?: boolean; network: () => Promise<unknown> },
): Promise<unknown> {
  const handlers: Handler[] = [];
  runInNewContext(readFileSync(join(__dirname, '../../public/sw.js'), 'utf8'), {
    URL,
    setTimeout: (fn: () => void) => setTimeout(fn, 5),
    clearTimeout,
    fetch: network,
    Response: { redirect: (to: string) => `to ${to}` },
    caches: {
      open: () => Promise.resolve({ match: () => Promise.resolve(shell ? 'shell' : undefined) }),
    },
    self: {
      location: { origin: 'https://x.test' },
      addEventListener: (name: string, fn: Handler) => name === 'fetch' && handlers.push(fn),
    },
  });
  const answers: Promise<unknown>[] = [];
  const event = {
    request: { url: `https://x.test${path}`, method: 'GET', mode: 'navigate' },
    respondWith: (given: Promise<unknown>) => answers.push(given),
  };
  for (const handler of handlers) handler(event);
  return answers.length > 0 ? await answers[0] : 'browser';
}

const down = () => Promise.reject(new TypeError('offline'));
const page = { status: 200 };
const up = () => Promise.resolve(page);

describe('the service worker opens the till', () => {
  it('from the network while it answers', async () => {
    expect(await navigate('/service', { network: up })).toBe(page);
  });
  it('from the device when it does not', async () => {
    expect(await navigate('/service?view=list', { network: down })).toBe('shell');
    expect(await navigate('/service', { network: () => new Promise(() => undefined) })).toBe(
      'shell',
    );
    expect(await navigate('/service', { network: () => Promise.resolve({ status: 502 }) })).toBe(
      'shell',
    );
    expect(await navigate('/service/1', { network: down })).toBe('to /service');
    expect(await navigate('/', { network: down })).toBe('to /service');
  });
  it('leaves other pages alone, and fails where no till is kept', async () => {
    expect(await navigate('/reports', { network: down })).toBe('browser');
    await expect(navigate('/', { shell: false, network: down })).rejects.toThrow('offline');
  });
});

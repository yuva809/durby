import { connect, type Socket } from 'node:net';

import { type DevicePrintAnswer, DEVICE_PRINT_RETRY_MS, printWithRetries } from '@durby/shared';
import { afterEach, describe, expect, it } from 'vitest';

import { startVirtualPrinter, type VirtualPrinter } from '../src/server.ts';
import * as E from './encode.ts';

/**
 * ADR 0104: waiters' devices print kitchen tickets themselves while the api can't be reached, so two of them may send to
 * one printer at the same moment. A receipt printer takes one job at a time; the other device is refused, retries
 * (shared `printWithRetries`, the code the web runs) and prints once the printer is free. Each ticket prints once.
 */

let printer: VirtualPrinter | undefined;
afterEach(async () => {
  await printer?.close();
  printer = undefined;
});

/** The retry waits, 50 times shorter, so the test runs in well under a second. */
const quick = (ms: number) => new Promise<void>((r) => setTimeout(r, ms / 50));

/**
 * Sends a job the way the app does (TcpPrinter.kt): a refused connection is `print.printer_unreachable` with nothing
 * printed; otherwise the bytes are written and the connection is held for `holdMs` (a long ticket on paper).
 */
function appSender(port: number, bytes: number[], holdMs: number, tries: string[], name: string) {
  return (jobId: string): Promise<DevicePrintAnswer> =>
    new Promise((resolve) => {
      tries.push(`${name}:${jobId}`);
      const socket: Socket = connect(port, '127.0.0.1');
      socket.once('error', () =>
        resolve({ code: 'print.printer_unreachable', nothingPrinted: true }),
      );
      socket.once('connect', () => {
        socket.write(Buffer.from(bytes));
        setTimeout(() => {
          socket.end();
          resolve({ code: 'print.sent' });
        }, holdMs);
      });
    });
}

const ticket = (rows: number) => [
  ...E.INIT,
  ...E.raster(384, rows, E.pattern(384, rows)),
  ...E.cut(),
];

describe('two devices printing on one printer at the same time', () => {
  it('refuses a second connection while a job prints, and takes it once the printer is free', async () => {
    printer = await startVirtualPrinter({ port: 0, oneJobAtATime: true });
    const port = printer.port;
    const first = connect(port, '127.0.0.1');
    await new Promise((r) => first.once('connect', r));
    // Once the printer has taken the job (a connection still in its backlog would be reset instead).
    await new Promise((r) => setTimeout(r, 20));
    const refused = await new Promise<string>((resolve) => {
      const second = connect(port, '127.0.0.1');
      second.once('error', (e: NodeJS.ErrnoException) => resolve(e.code ?? 'error'));
      second.once('connect', () => resolve('connected'));
    });
    expect(refused).toBe('ECONNREFUSED');
    const done = printer.nextJob();
    first.end(Buffer.from(ticket(24)));
    await done;
    await new Promise((r) => setTimeout(r, 20));
    const later = connect(port, '127.0.0.1');
    await new Promise((r, j) => {
      later.once('connect', r);
      later.once('error', j);
    });
    later.destroy();
  });

  it('prints both tickets once each: the second device retries until the first is done', async () => {
    printer = await startVirtualPrinter({ port: 0, oneJobAtATime: true });
    const tries: string[] = [];
    const kitchen = ticket(48);
    const bar = ticket(24);
    // The first device holds the printer for 100 ms; the second starts a moment later.
    const a = printWithRetries(appSender(printer.port, kitchen, 100, tries, 'a'), 'job-a', quick);
    await new Promise((r) => setTimeout(r, 5));
    const b = printWithRetries(appSender(printer.port, bar, 0, tries, 'b'), 'job-b', quick);

    expect(await Promise.all([a, b])).toEqual([
      { state: 'sent', code: 'print.sent' },
      { state: 'sent', code: 'print.sent' },
    ]);
    // Refused at least once, then printed: always with its own job id.
    const bTries = tries.filter((x) => x.startsWith('b:'));
    expect(bTries.length).toBeGreaterThan(1);
    expect(new Set(bTries)).toEqual(new Set(['b:job-b']));
    await new Promise((r) => setTimeout(r, 20));
    expect(printer.jobs.map((j) => j.bytes.length).sort()).toEqual(
      [kitchen.length, bar.length].sort(),
    );
    expect(printer.jobs.every((j) => j.result.errors.length === 0)).toBe(true);
  });

  it('says "not printed" after four retries when the printer is off', async () => {
    printer = await startVirtualPrinter({ port: 0 });
    const port = printer.port;
    await printer.close();
    printer = undefined;
    const tries: string[] = [];
    const waits: number[] = [];
    const result = await printWithRetries(
      appSender(port, ticket(24), 0, tries, 'a'),
      'job-a',
      (ms) => {
        waits.push(ms);
        return quick(ms);
      },
    );
    expect(result).toEqual({ state: 'failed', code: 'print.printer_unreachable' });
    expect(waits).toEqual([...DEVICE_PRINT_RETRY_MS]);
    expect(tries).toHaveLength(5);
  });
});

import type { Printer, TicketPrinting } from '@durby/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  DEVICE_PRINT_RETRY_MS,
  devicePrintsOf,
  isPrinting,
  planDevicePrint,
  type PrintAnswer,
  printWithRetries,
  settleInterrupted,
  withPrinter,
} from './device-tickets';
import type { QueuedLine } from './queue-db';

/** ADR 0104: tickets printed by the ordering device. */

const printer = (
  id: string,
  stations: ('kitchen' | 'bar')[],
  over: Partial<Printer> = {},
): Printer =>
  ({
    id,
    locationId: 'loc',
    name: id,
    host: '192.168.64.20',
    port: 9100,
    widthDots: 576,
    cutter: true,
    imageMode: 'gsV0',
    enabled: true,
    printsBills: false,
    stations,
    archivedAt: null,
    ...over,
  }) as Printer;

const setup = (over: Partial<TicketPrinting> = {}): TicketPrinting => ({
  mode: 'offline',
  processing: { kitchen: true, bar: true },
  ticketText: { size: 'normal', items: null },
  printers: [printer('k1', ['kitchen']), printer('k2', ['kitchen']), printer('b1', ['bar'])],
  ...over,
});

const line = (station: 'kitchen' | 'bar'): QueuedLine =>
  ({
    product: { name: station },
    station,
    quantity: 1,
    note: '',
    seat: '',
  }) as unknown as QueuedLine;

describe('planDevicePrint', () => {
  it('makes one ticket per station, kitchen first, for every printer that serves it', () => {
    const plan = planDevicePrint([line('bar'), line('kitchen')], setup());
    expect(plan?.tickets.map((t) => [t.station, t.printers.map((p) => p.printerId)])).toEqual([
      ['kitchen', ['k1', 'k2']],
      ['bar', ['b1']],
    ]);
    expect(plan?.tickets.flatMap((t) => t.printers).every((p) => p.state === 'due')).toBe(true);
  });

  it('prints nothing for a station whose processing is off, or that no printer serves', () => {
    expect(
      planDevicePrint([line('bar')], setup({ processing: { kitchen: true, bar: false } })),
    ).toBeNull();
    expect(
      planDevicePrint([line('bar')], setup({ printers: [printer('k1', ['kitchen'])] })),
    ).toBeNull();
  });

  it('leaves out printers that are off', () => {
    const plan = planDevicePrint(
      [line('kitchen')],
      setup({
        printers: [printer('k1', ['kitchen'], { enabled: false }), printer('k2', ['kitchen'])],
      }),
    );
    expect(plan?.tickets[0]?.printers.map((p) => p.printerId)).toEqual(['k2']);
  });
});

describe('what is told at sync', () => {
  const plan = planDevicePrint([line('kitchen'), line('bar')], setup())!;

  it('names printers that printed or may have, not those that failed or wait', () => {
    let p = withPrinter(plan, 'kitchen', 'k1', { state: 'sent' });
    p = withPrinter(p, 'kitchen', 'k2', { state: 'failed' });
    p = withPrinter(p, 'bar', 'b1', { state: 'unsure' });
    expect(devicePrintsOf(p)).toEqual([
      { station: 'kitchen', printers: [{ printerId: 'k1', outcome: 'sent' }] },
      { station: 'bar', printers: [{ printerId: 'b1', outcome: 'unsure' }] },
    ]);
    expect(isPrinting(p)).toBe(false);
    expect(devicePrintsOf(plan)).toBeUndefined();
    expect(isPrinting(plan)).toBe(true);
  });

  it('counts a print interrupted by a reload as "may have printed"', () => {
    const p = withPrinter(plan, 'kitchen', 'k1', { state: 'printing' });
    expect(settleInterrupted(p).tickets[0]?.printers[0]?.state).toBe('unsure');
  });
});

describe('printWithRetries', () => {
  const run = async (answers: PrintAnswer[]) => {
    const print = vi.fn<(jobId: string) => Promise<PrintAnswer>>(() =>
      Promise.resolve(answers.shift()!),
    );
    const waits: number[] = [];
    const result = await printWithRetries(print, 'job-1', (ms) => {
      waits.push(ms);
      return Promise.resolve();
    });
    return { result, waits, calls: print.mock.calls.map((c) => c[0]) };
  };

  it('prints once when the printer takes it', async () => {
    const { result, calls } = await run([{ code: 'print.sent' }]);
    expect(result).toEqual({ state: 'sent', code: 'print.sent' });
    expect(calls).toEqual(['job-1']);
  });

  it('retries a busy printer after 1, 2, 4 and 8 s with the same job id, then says not printed', async () => {
    const busy: PrintAnswer = { code: 'print.printer_unreachable' };
    const { result, waits, calls } = await run([busy, busy, busy, busy, busy]);
    expect(waits).toEqual([...DEVICE_PRINT_RETRY_MS]);
    expect(waits).toEqual([1_000, 2_000, 4_000, 8_000]);
    expect(calls).toEqual(['job-1', 'job-1', 'job-1', 'job-1', 'job-1']);
    expect(result).toEqual({ state: 'failed', code: 'print.printer_unreachable' });
  });

  it('prints when the other device has finished', async () => {
    const { result, waits } = await run([
      { code: 'print.printer_unreachable' },
      { code: 'print.printer_timeout', nothingPrinted: true },
      { code: 'print.sent' },
    ]);
    expect(result.state).toBe('sent');
    expect(waits).toEqual([1_000, 2_000]);
  });

  it('never repeats a print that may have happened', async () => {
    for (const answer of [
      { code: 'print.printer_disconnected' },
      { code: 'print.printer_timeout' },
      { code: 'print.no_answer' },
    ] as PrintAnswer[]) {
      const { result, calls } = await run([answer]);
      expect(result.state).toBe('unsure');
      expect(calls).toHaveLength(1);
    }
  });

  it('gives up at once when retrying cannot help', async () => {
    const { result, calls } = await run([{ code: 'print.host_not_allowed' }]);
    expect(result.state).toBe('failed');
    expect(calls).toHaveLength(1);
  });
});

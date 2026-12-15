import { describe, expect, it } from 'vitest';
import { sendTicketRequestSchema } from './pos-orders';
import { ticketPrintingSchema } from './pos-ticket-printing';

const P1 = '0190a000-0000-7000-8000-000000000001';
const P2 = '0190a000-0000-7000-8000-000000000002';
const PRODUCT = '0190a000-0000-7000-8000-0000000000aa';
const lines = [{ productId: PRODUCT, quantity: 1 }];

describe('device prints on a sent order (ADR 0104)', () => {
  it('accepts printers per station with their outcome, and when the order was taken', () => {
    const body = {
      lines,
      takenAt: '2026-12-11T18:00:00.000Z',
      devicePrints: [
        { station: 'kitchen', printers: [{ printerId: P1, outcome: 'sent' }] },
        { station: 'bar', printers: [{ printerId: P2, outcome: 'unsure' }] },
      ],
    };
    expect(sendTicketRequestSchema.parse(body)).toEqual(body);
  });

  it('stays valid without them (orders sent at once)', () => {
    expect(sendTicketRequestSchema.safeParse({ lines }).success).toBe(true);
  });

  it.each([
    [
      'a station twice',
      [
        { station: 'kitchen', printers: [{ printerId: P1, outcome: 'sent' }] },
        { station: 'kitchen', printers: [{ printerId: P2, outcome: 'sent' }] },
      ],
    ],
    [
      'a printer twice in one station',
      [
        {
          station: 'kitchen',
          printers: [
            { printerId: P1, outcome: 'sent' },
            { printerId: P1, outcome: 'unsure' },
          ],
        },
      ],
    ],
    ['a station without printers', [{ station: 'kitchen', printers: [] }]],
    ['an unknown station', [{ station: 'pizza', printers: [{ printerId: P1, outcome: 'sent' }] }]],
    [
      'an outcome that printed nothing',
      [{ station: 'bar', printers: [{ printerId: P1, outcome: 'failed' }] }],
    ],
    ['an empty list', []],
  ])('refuses %s', (_name, devicePrints) => {
    expect(sendTicketRequestSchema.safeParse({ lines, devicePrints }).success).toBe(false);
  });

  it('refuses a takenAt that is no time', () => {
    expect(sendTicketRequestSchema.safeParse({ lines, takenAt: 'yesterday' }).success).toBe(false);
  });
});

describe('ticket printing answer', () => {
  it('defaults the ticket text for an older api', () => {
    const parsed = ticketPrintingSchema.parse({
      mode: 'offline',
      processing: { kitchen: true, bar: false },
      printers: [],
    });
    expect(parsed.ticketText).toEqual({ size: 'normal', items: null });
  });
});

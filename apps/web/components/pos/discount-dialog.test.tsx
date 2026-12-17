// @vitest-environment jsdom
import type { Order } from '@durby/shared';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockState, resetMocks } from '../../test/mocks';
import { DiscountDialog, DiscountList } from './discount-dialog';

vi.mock('../../app/providers', async () => (await import('../../test/mocks')).providersMock());
vi.mock('../../app/labels-provider', async () => (await import('../../test/mocks')).labelsMock());
vi.mock('./money', () => ({ useMoney: () => (value: string) => `€${value}` }));

beforeEach(resetMocks);
afterEach(cleanup);

const id = (n: number) => `0190a000-0000-7000-8000-0000000006${String(n).padStart(2, '0')}`;

const ORDER = {
  id: id(1),
  number: 'ORD-2026-000001',
  status: 'open',
  tickets: [
    {
      id: id(2),
      lines: [{ id: id(3), productName: 'Soup', quantity: 2, remaining: 2 }],
    },
  ],
  discounts: [
    {
      id: id(4),
      orderLineId: id(3),
      kind: 'percent',
      value: '10.00',
      reason: 'On the house',
      amount: '-1.38',
      voided: false,
      createdAt: '2026-11-13T12:00:00.000Z',
    },
  ],
} as unknown as Order;

describe('DiscountList', () => {
  it('shows each discount with its item, reason and amount', () => {
    render(<DiscountList order={ORDER} onChanged={() => undefined} />);
    const row = screen.getByTestId('order-discount');
    expect(row.textContent).toContain('Soup');
    expect(row.textContent).toContain('On the house');
    expect(row.textContent).toContain('€-1.38');
  });

  it('removes a discount and reports the change', async () => {
    const onChanged = vi.fn();
    mockState.store.apiFetch.mockResolvedValue(
      Response.json({
        id: id(4),
        orderLineId: id(3),
        kind: 'percent',
        value: '10.00',
        reason: 'On the house',
        amount: '0.00',
        voided: true,
        createdAt: '2026-11-13T12:05:00.000Z',
      }),
    );
    render(<DiscountList order={ORDER} onChanged={onChanged} />);
    await userEvent.click(screen.getByTestId('remove-discount'));
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    const [path, init] = mockState.store.apiFetch.mock.calls[0]!;
    expect(path).toBe(`/api/v1/pos/orders/${id(1)}/discounts/${id(4)}/void`);
    expect(init?.method).toBe('POST');
  });
});

describe('DiscountDialog', () => {
  it.each([
    [
      'the standard reasons',
      [],
      ['Complaint', 'Staff meal', 'Regular guest', 'Promotion', 'On the house'],
    ],
    ["the restaurant's own", ['Birthday', 'Late food'], ['Birthday', 'Late food']],
  ])('offers %s and sends the chosen text', async (_name, reasons, shown) => {
    mockState.store.apiFetch.mockResolvedValue(Response.json(ORDER.discounts[0], { status: 201 }));
    render(<DiscountDialog order={ORDER} reasons={reasons} onDone={() => undefined} />);
    await userEvent.click(screen.getByTestId('give-discount'));
    const select = screen.getByTestId<HTMLSelectElement>('discount-reason');
    expect([...select.options].map((o) => o.text)).toEqual(shown);
    expect(select.value).toBe(shown[0]);
    await userEvent.selectOptions(select, shown[1]!);
    await userEvent.type(screen.getByTestId('discount-value'), '50');
    await userEvent.click(screen.getByTestId('form-save'));
    await waitFor(() => expect(mockState.store.apiFetch).toHaveBeenCalled());
    const body = mockState.store.apiFetch.mock.calls[0]![1]!.body as string;
    expect(JSON.parse(body)).toEqual({ kind: 'percent', value: '50', reason: shown[1] });
  });

  it('says why a discount was refused, once (an order with a discount already)', async () => {
    mockState.store.apiFetch.mockResolvedValue(
      Response.json(
        { code: 'pos.discount_exists', message: 'The item or order already has a discount.' },
        { status: 409 },
      ),
    );
    render(<DiscountDialog order={ORDER} reasons={[]} onDone={() => undefined} />);
    await userEvent.click(screen.getByTestId('give-discount'));
    await userEvent.type(screen.getByTestId('discount-value'), '50');
    await userEvent.click(screen.getByTestId('form-save'));
    const shown = await screen.findAllByText(/already has a discount/);
    expect(shown).toHaveLength(1);
    expect(screen.queryByText(/Something went wrong/)).toBeNull();
  });
});

// @vitest-environment jsdom
import { type SystemRole, systemRolePermissions } from '@durby/shared';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockState, resetMocks } from '../../test/mocks';
import { sessionFixture } from '../../test/session-fixture';
import { BrandProvider } from '../theme-provider';
import { AttributesPage, parseValues, valuesProblem } from './attributes-page';
import { BomsPage } from './boms-page';
import { InventoryPage } from './inventory-page';
import { LotsPage } from './lots-page';
import { ProductionPage } from './production-page';
import { UnitsPage } from './units-page';
import { combinationCount, VariantsPage } from './variants-page';

vi.mock('../../app/providers', async () => (await import('../../test/mocks')).providersMock());
vi.mock('../../app/labels-provider', async () => (await import('../../test/mocks')).labelsMock());
vi.mock('next/navigation', async () => (await import('../../test/mocks')).navigationMock());

// jsdom has no ResizeObserver; Radix Checkbox measures itself with one.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const branded = ({ children }: { children: ReactNode }) => (
  <BrandProvider brand={{ productName: 'AsiaMight', logoUrl: null }}>{children}</BrandProvider>
);

beforeEach(resetMocks);
afterEach(cleanup);

const id = (n: number) => `0190a000-0000-7000-8000-0000000020${String(n).padStart(2, '0')}`;
const LOCATION = { id: id(1), name: 'Main street', brandId: id(90) };
const STORE = {
  id: id(10),
  locationId: LOCATION.id,
  name: 'Main store',
  sortOrder: 0,
  suppliesStation: null,
  archivedAt: null,
};
const item = (
  n: number,
  name: string,
  unit: string,
  variant?: { parent: string; values: string[] },
) => ({
  id: id(20 + n),
  name,
  sku: null,
  unit,
  minQuantity: null,
  parentItemId: variant?.parent ?? null,
  variantValues: variant?.values ?? [],
  archivedAt: null,
});
const TOMATOES = item(1, 'Tomatoes', 'kg');
const OIL = { ...item(2, 'Oil', 'l'), tracksLots: true };
const SAUCE = item(3, 'Tomato sauce', 'l');
const COLA = { ...item(4, 'Cola', 'pc'), packCount: 12 };
const SHIRT = item(5, 'Shirt', 'pc');
const SHIRT_S = item(6, 'Shirt · S', 'pc', { parent: SHIRT.id, values: ['S'] });
const CASE = {
  id: id(40),
  name: 'Case',
  symbol: 'cs',
  baseUnit: 'pc',
  factor: '24.000000',
  archivedAt: null,
};
const SIZE = { id: id(50), name: 'Size', values: ['S', 'M', 'L'], archivedAt: null };
const BILL = {
  itemId: SAUCE.id,
  itemName: SAUCE.name,
  unit: 'l',
  outputQuantity: '1.000',
  lines: [
    { itemId: OIL.id, itemName: 'Oil', unit: 'l', quantity: '0.100' },
    { itemId: TOMATOES.id, itemName: 'Tomatoes', unit: 'kg', quantity: '2.000' },
  ],
  updatedAt: '2026-11-13T10:00:00.000Z',
};
const level = (itemId: string, itemName: string, unit: string, quantity: string) => ({
  warehouseId: STORE.id,
  itemId,
  itemName,
  unit,
  quantity,
  averageCost: '1.0000',
  value: '0.00',
  low: false,
});
const document = (number: string, kind: string) => ({
  id: id(60),
  number,
  kind,
  warehouseId: STORE.id,
  warehouseName: STORE.name,
  toWarehouseId: null,
  toWarehouseName: null,
  reason: null,
  supplier: null,
  note: null,
  lineCount: 3,
  value: '0.00',
  createdAt: '2026-11-13T10:00:00.000Z',
  lines: [],
});

function signedInAs(role: SystemRole) {
  mockState.session = sessionFixture({
    activePermissions: [...systemRolePermissions(role)],
    activeFeatures: ['inventory', 'catalog'],
  });
}

function api(extra: Record<string, () => Response> = {}) {
  const writes: { method: string; path: string; body: unknown }[] = [];
  mockState.store.apiFetch.mockImplementation((input: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const path = input.replace(/\?.*$/, '');
    if (method !== 'GET') {
      writes.push({ method, path, body: init?.body ? JSON.parse(init.body as string) : undefined });
    }
    const answers: Record<string, () => Response> = {
      'GET /api/v1/settings': () =>
        Response.json({
          data: [
            { key: 'locale', value: 'en', source: 'default', dataBound: false },
            { key: 'currency', value: 'EUR', source: 'default', dataBound: true },
          ],
        }),
      'GET /api/v1/locations': () => Response.json({ data: [LOCATION] }),
      'GET /api/v1/inventory/warehouses': () => Response.json({ data: [STORE] }),
      'GET /api/v1/inventory/items': () =>
        Response.json({ data: [TOMATOES, OIL, SAUCE, COLA, SHIRT, SHIRT_S] }),
      'GET /api/v1/inventory/units': () => Response.json({ data: [CASE] }),
      'GET /api/v1/inventory/attributes': () => Response.json({ data: [SIZE] }),
      'GET /api/v1/inventory/boms': () => Response.json({ data: [BILL] }),
      'GET /api/v1/inventory/stock': () =>
        Response.json({
          data: [level(TOMATOES.id, 'Tomatoes', 'kg', '4.500'), level(OIL.id, 'Oil', 'l', '2.000')],
        }),
      ...extra,
    };
    const answer = answers[`${method} ${path}`];
    return Promise.resolve(answer ? answer() : Response.json({ data: [] }));
  });
  return writes;
}

describe('helpers', () => {
  it('parses comma-separated attribute values and finds problems', () => {
    expect(parseValues(' S, M ,, L ')).toEqual(['S', 'M', 'L']);
    expect(valuesProblem([])).toBe('empty');
    expect(valuesProblem(['S', 's'])).toBe('duplicate');
    expect(valuesProblem(['x'.repeat(41)])).toBe('tooLong');
    expect(valuesProblem(['S', 'M'])).toBeNull();
  });

  it('counts combinations as the product of picked values', () => {
    expect(combinationCount({})).toBe(0);
    expect(combinationCount({ a: ['S', 'L'], b: ['Red', 'Blue', 'Green'] })).toBe(6);
    expect(combinationCount({ a: ['S'], b: [] })).toBe(1);
  });
});

describe('Units of Measurement', () => {
  it('lists units as conversions and adds one', async () => {
    signedInAs('admin');
    const writes = api({
      'POST /api/v1/inventory/units': () =>
        Response.json(
          { ...CASE, id: id(41), name: 'Sack', symbol: 'sk', baseUnit: 'kg', factor: '25.000000' },
          { status: 201 },
        ),
    });
    render(<UnitsPage />);
    const row = await screen.findByTestId('unit-row');
    expect(row.textContent).toContain('1 cs = 24');
    await userEvent.click(screen.getByTestId('unit-create'));
    await userEvent.type(screen.getByTestId('unit-name'), 'Sack');
    await userEvent.type(screen.getByTestId('unit-symbol'), 'sk');
    await userEvent.type(screen.getByTestId('unit-factor'), '25');
    await userEvent.selectOptions(screen.getByTestId('unit-base'), 'kg');
    await userEvent.click(screen.getByTestId('form-save'));
    await waitFor(() =>
      expect(writes.find((w) => w.path === '/api/v1/inventory/units')?.body).toEqual({
        name: 'Sack',
        symbol: 'sk',
        factor: '25',
        baseUnit: 'kg',
      }),
    );
  });

  it('lets managers read units, not change them', async () => {
    signedInAs('manager');
    api();
    render(<UnitsPage />);
    await screen.findByTestId('unit-row');
    expect(screen.queryByTestId('unit-create')).toBeNull();
    expect(screen.queryByTestId('unit-edit')).toBeNull();
  });
});

describe('Variant Attributes', () => {
  it('adds an attribute with its values in order, refusing duplicates', async () => {
    signedInAs('admin');
    const writes = api({
      'POST /api/v1/inventory/attributes': () =>
        Response.json(
          { ...SIZE, id: id(51), name: 'Pack', values: ['0.33 l', '0.5 l'] },
          { status: 201 },
        ),
    });
    render(<AttributesPage />);
    expect((await screen.findByTestId('attribute-row')).textContent).toContain('Size');
    await userEvent.click(screen.getByTestId('attribute-create'));
    await userEvent.type(screen.getByTestId('attribute-name'), 'Pack');
    await userEvent.type(screen.getByTestId('attribute-values'), '0.33 l, 0.33 L');
    await userEvent.click(screen.getByTestId('form-save'));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(writes).toHaveLength(0);
    await userEvent.clear(screen.getByTestId('attribute-values'));
    await userEvent.type(screen.getByTestId('attribute-values'), '0.33 l, 0.5 l');
    await userEvent.click(screen.getByTestId('form-save'));
    await waitFor(() =>
      expect(writes[0]?.body).toEqual({ name: 'Pack', values: ['0.33 l', '0.5 l'] }),
    );
  });
});

describe('Variant Products', () => {
  it('groups variants under their item and generates the picked combinations', async () => {
    signedInAs('admin');
    const writes = api({
      [`POST /api/v1/inventory/items/${COLA.id}/variants`]: () =>
        Response.json(
          {
            created: [item(7, 'Cola · S', 'pc', { parent: COLA.id, values: ['S'] })],
            skipped: 1,
          },
          { status: 201 },
        ),
    });
    render(<VariantsPage />);
    const parent = await screen.findByTestId('variant-parent');
    expect(parent.textContent).toContain('Shirt');
    expect(within(parent).getAllByTestId('variant-row')).toHaveLength(1);

    await userEvent.click(screen.getByTestId('variants-generate'));
    await userEvent.selectOptions(screen.getByTestId('variants-item'), COLA.id);
    await userEvent.click(screen.getByTestId('variants-attribute'));
    expect(screen.getByTestId('variants-count').textContent).toContain('3');
    const value = (v: string) =>
      screen.getAllByTestId('variants-value').find((c) => c.dataset.value === v)!;
    await userEvent.click(value('M'));
    expect(screen.getByTestId('variants-count').textContent).toContain('2');
    await userEvent.type(screen.getByTestId('variants-prefix'), 'COLA');
    await userEvent.click(screen.getByTestId('form-save'));
    await waitFor(() =>
      expect(writes[0]?.body).toEqual({
        attributes: [{ attributeId: SIZE.id, values: ['S', 'L'] }],
        skuPrefix: 'COLA',
      }),
    );
    expect(await screen.findByText(/1 variants created, 1 already existed/)).toBeTruthy();
  });
});

describe('Bills of Materials', () => {
  it('shows each bill with its ingredients and adds one', async () => {
    signedInAs('manager');
    const writes = api({
      [`PUT /api/v1/inventory/boms/${COLA.id}`]: () => Response.json({ ...BILL, itemId: COLA.id }),
    });
    render(<BomsPage />);
    const card = await screen.findByTestId('bom-card');
    expect(card.textContent).toContain('Tomato sauce');
    expect(card.textContent).toContain('Tomatoes');
    await userEvent.click(screen.getByTestId('bom-create'));
    // The parent with variants (Shirt) holds no stock: not offered.
    const options = within(screen.getByTestId('bom-item'))
      .getAllByRole('option')
      .map((o) => o.textContent);
    expect(options).not.toContain('Shirt');
    expect(options).not.toContain('Tomato sauce'); // already has a bill
    await userEvent.selectOptions(screen.getByTestId('bom-item'), COLA.id);
    await userEvent.clear(screen.getByTestId('bom-output'));
    await userEvent.type(screen.getByTestId('bom-output'), '2');
    await userEvent.selectOptions(screen.getAllByTestId('bom-line-item')[0]!, OIL.id);
    await userEvent.type(screen.getAllByTestId('bom-line-quantity')[0]!, '0.5');
    await userEvent.click(screen.getByTestId('form-save'));
    await waitFor(() =>
      expect(writes[0]).toEqual({
        method: 'PUT',
        path: `/api/v1/inventory/boms/${COLA.id}`,
        body: { outputQuantity: '2', lines: [{ itemId: OIL.id, quantity: '0.5' }] },
      }),
    );
  });

  it('hides editing from staff', async () => {
    signedInAs('staff');
    api();
    render(<BomsPage />);
    await screen.findByTestId('bom-card');
    expect(screen.queryByTestId('bom-create')).toBeNull();
    expect(screen.queryByTestId('bom-delete')).toBeNull();
  });
});

describe('Production Order', () => {
  it('previews what it takes against stock, then produces', async () => {
    signedInAs('kitchen');
    const writes = api({
      'POST /api/v1/inventory/productions': () =>
        Response.json(document('PRD-2026-000001', 'production'), { status: 201 }),
    });
    render(<ProductionPage />);
    await userEvent.type(await screen.findByTestId('production-quantity'), '3');
    const needs = await screen.findAllByTestId('production-need');
    // 3 l: 0.3 l oil (2 on hand), 6 kg tomatoes (4.5 on hand → short).
    expect(needs.map((n) => [n.textContent?.includes('Tomatoes'), n.dataset.short])).toEqual([
      [false, 'false'],
      [true, 'true'],
    ]);
    await userEvent.click(screen.getByTestId('production-post'));
    await waitFor(() =>
      expect(writes[0]?.body).toEqual({ warehouseId: STORE.id, itemId: SAUCE.id, quantity: '3' }),
    );
    expect(await screen.findByText(/PRD-2026-000001/)).toBeTruthy();
  });

  it('does not let staff produce', async () => {
    signedInAs('staff');
    api();
    render(<ProductionPage />);
    expect((await screen.findByTestId<HTMLButtonElement>('production-post')).disabled).toBe(true);
  });
});

describe('Receive in a unit of measurement', () => {
  it('offers the units of the item, sends the unit and hides parents with variants', async () => {
    signedInAs('owner');
    const writes = api({
      'POST /api/v1/inventory/receipts': () =>
        Response.json(document('GR-2026-000001', 'receipt'), { status: 201 }),
    });
    render(<InventoryPage tab="receive" />);
    const itemSelect = await screen.findByTestId('doc-item');
    const names = within(itemSelect)
      .getAllByRole('option')
      .map((o) => o.textContent);
    expect(names).toContain('Shirt · S');
    expect(names).not.toContain('Shirt');
    // Tomatoes (kg): no unit in kg, no unit picker.
    await userEvent.selectOptions(itemSelect, TOMATOES.id);
    expect(screen.queryByTestId('doc-unit')).toBeNull();
    await userEvent.selectOptions(itemSelect, COLA.id);
    await userEvent.selectOptions(screen.getByTestId('doc-unit'), CASE.id);
    await userEvent.type(screen.getByTestId('doc-quantity'), '2');
    await userEvent.type(screen.getByTestId('doc-cost'), '12');
    await userEvent.click(screen.getByTestId('doc-post'));
    await waitFor(() =>
      expect(writes[0]?.body).toMatchObject({
        warehouseId: STORE.id,
        lines: [{ itemId: COLA.id, quantity: '2', unitCost: '12', unitId: CASE.id }],
      }),
    );
  });

  it('receives in the item’s own case of 12 (ADR 0087)', async () => {
    signedInAs('owner');
    const writes = api({
      'POST /api/v1/inventory/receipts': () =>
        Response.json(document('GR-2026-000001', 'receipt'), { status: 201 }),
    });
    render(<InventoryPage tab="receive" />);
    await userEvent.selectOptions(await screen.findByTestId('doc-item'), COLA.id);
    const unit = screen.getByTestId('doc-unit');
    expect(
      within(unit)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['pc', 'Case (12)', 'cs']);
    await userEvent.selectOptions(unit, 'pack');
    expect(screen.getByText('1 case = 12 pc')).toBeTruthy();
    await userEvent.type(screen.getByTestId('doc-quantity'), '2');
    await userEvent.type(screen.getByTestId('doc-cost'), '6');
    await userEvent.click(screen.getByTestId('doc-post'));
    await waitFor(() =>
      expect(writes[0]?.body).toMatchObject({
        lines: [{ itemId: COLA.id, quantity: '2', unitCost: '6', inPacks: true }],
      }),
    );
  });
});

describe('Lots (ADR 0089)', () => {
  it('asks a lot and a best-before date for items that track lots', async () => {
    signedInAs('owner');
    const writes = api({
      'POST /api/v1/inventory/receipts': () =>
        Response.json(document('GR-2026-000001', 'receipt'), { status: 201 }),
    });
    render(<InventoryPage tab="receive" />);
    await userEvent.selectOptions(await screen.findByTestId('doc-item'), TOMATOES.id);
    expect(screen.queryByTestId('doc-lot')).toBeNull();
    await userEvent.selectOptions(screen.getByTestId('doc-item'), OIL.id);
    await userEvent.type(screen.getByTestId('doc-quantity'), '5');
    await userEvent.type(screen.getByTestId('doc-cost'), '3');
    await userEvent.type(screen.getByTestId('doc-lot'), 'L-77');
    // No date yet: not sent.
    await userEvent.click(screen.getByTestId('doc-post'));
    expect(writes).toHaveLength(0);
    await userEvent.type(screen.getByTestId('doc-expiry'), '2099-04-30');
    await userEvent.click(screen.getByTestId('doc-post'));
    await waitFor(() =>
      expect(writes[0]?.body).toMatchObject({
        lines: [{ itemId: OIL.id, quantity: '5', expiresOn: '2099-04-30', lotNumber: 'L-77' }],
      }),
    );
  });

  it('asks the date of a new item’s opening stock when it tracks lots, as the setting says', async () => {
    signedInAs('owner');
    const writes = api({
      'GET /api/v1/inventory/expiry-options': () =>
        Response.json({ trackLotsByDefault: true, alertDays: 21 }),
      'POST /api/v1/inventory/items': () => Response.json(OIL, { status: 201 }),
      'POST /api/v1/inventory/receipts': () =>
        Response.json(document('GR-2026-000001', 'receipt'), { status: 201 }),
    });
    render(<InventoryPage tab="items" />);
    await userEvent.click(await screen.findByTestId('item-create'));
    await waitFor(() =>
      expect(screen.getByTestId('item-tracks-lots').getAttribute('data-state')).toBe('checked'),
    );
    const dialog = screen.getByRole('dialog');
    await userEvent.type(within(dialog).getByLabelText('Name'), 'Oil');
    await userEvent.type(screen.getByTestId('item-opening'), '5');
    await userEvent.click(screen.getByTestId('form-save'));
    expect(writes).toHaveLength(0);
    expect(within(dialog).getByRole('alert').textContent).toContain('best-before date');
    await userEvent.type(screen.getByTestId('expiry-date'), '2099-04-30');
    await userEvent.type(screen.getByTestId('expiry-lot'), 'L-1');
    await userEvent.click(screen.getByTestId('form-save'));
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[0]!.body).toMatchObject({ name: 'Oil', tracksLots: true });
    expect(writes[1]!.body).toMatchObject({
      lines: [{ itemId: OIL.id, quantity: '5', expiresOn: '2099-04-30', lotNumber: 'L-1' }],
    });
  });

  it('dates stock that has none, part of it for items with lots', async () => {
    signedInAs('owner');
    const undated = (i: { id: string; name: string; unit: string }, tracksLots: boolean) => ({
      warehouseId: STORE.id,
      warehouseName: 'Main store',
      itemId: i.id,
      itemName: i.name,
      sku: null,
      categoryId: null,
      unit: i.unit,
      tracksLots,
      quantity: '5.000',
    });
    const writes = api({
      'GET /api/v1/inventory/expiry-options': () =>
        Response.json({ trackLotsByDefault: false, alertDays: 21 }),
      'GET /api/v1/inventory/lots': () => Response.json({ data: [] }),
      'GET /api/v1/inventory/stock/undated': () =>
        Response.json({ data: [undated(OIL, true), undated(TOMATOES, false)] }),
      'POST /api/v1/inventory/stock/expiry': () => Response.json({ updated: 2 }),
    });
    render(<LotsPage />, { wrapper: branded });
    // The organization's own number of days, chosen.
    expect((await screen.findByTestId('lots-window-21')).getAttribute('aria-pressed')).toBe('true');
    await userEvent.click(screen.getByTestId('lots-window-undated'));
    const [oil, tomatoes] = await screen.findAllByTestId('undated-row');
    await userEvent.type(within(tomatoes!).getByTestId('undated-date'), '2099-01-01');
    expect(within(tomatoes!).queryByTestId('undated-lot')).toBeNull();
    await userEvent.type(within(oil!).getByTestId('undated-date'), '2099-02-01');
    await userEvent.type(within(oil!).getByTestId('undated-quantity'), '9');
    expect(screen.getByTestId<HTMLButtonElement>('undated-save').disabled).toBe(true);
    await userEvent.clear(within(oil!).getByTestId('undated-quantity'));
    await userEvent.type(within(oil!).getByTestId('undated-quantity'), '2');
    // Filled lines outside the search are saved too.
    await userEvent.type(screen.getByTestId('undated-search'), 'tomato');
    await userEvent.click(screen.getByTestId('undated-save'));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]!.body).toEqual({
      warehouseId: STORE.id,
      lines: [
        { itemId: OIL.id, expiresOn: '2099-02-01', quantity: '2' },
        { itemId: TOMATOES.id, expiresOn: '2099-01-01' },
      ],
    });
  });

  it('turns lots on for the items that don’t track them', async () => {
    signedInAs('owner');
    const writes = api({
      'GET /api/v1/inventory/lots': () => Response.json({ data: [] }),
      'POST /api/v1/inventory/items/track-lots': () => Response.json({ changed: 1, kept: 0 }),
    });
    render(<LotsPage />, { wrapper: branded });
    await userEvent.click(await screen.findByTestId('track-many'));
    await waitFor(() => expect(screen.getByTestId('track-count').textContent).toMatch(/[1-9]/));
    await userEvent.click(screen.getByTestId('form-save'));
    await waitFor(() => expect(writes).toHaveLength(1));
    const body = writes[0]!.body as { itemIds: string[]; tracksLots: boolean };
    expect(body.tracksLots).toBe(true);
    expect(body.itemIds).toContain(TOMATOES.id);
    expect(body.itemIds).not.toContain(OIL.id);
  });

  it('lists lots expiring soon, past ones marked', async () => {
    signedInAs('owner');
    const lot = (id: number, expiresOn: string | null, lotNumber: string | null) => ({
      id: `0190a000-0000-7000-8000-0000000071${String(id).padStart(2, '0')}`,
      warehouseId: STORE.id,
      warehouseName: 'Main store',
      itemId: OIL.id,
      itemName: 'Oil',
      unit: 'l',
      lotNumber,
      expiresOn,
      quantity: '2.000',
    });
    api({
      'GET /api/v1/inventory/lots': () =>
        Response.json({ data: [lot(1, '2000-01-01', 'OLD'), lot(2, '2099-01-01', null)] }),
    });
    render(<LotsPage />, { wrapper: branded });
    const table = await screen.findByTestId('lots-table');
    const rows = within(table).getAllByRole('row');
    expect(rows[1]!.textContent).toContain('OLD');
    expect(rows[1]!.textContent).toContain('Expired');
    expect(rows[2]!.textContent).not.toContain('Expired');
    expect(mockState.store.apiFetch).toHaveBeenCalledWith(
      '/api/v1/inventory/lots?expiringWithinDays=14',
      expect.anything(),
    );
  });

  describe('export', () => {
    function downloads() {
      const files: { name: string; blob: Blob }[] = [];
      let pending: Blob | null = null;
      URL.createObjectURL = vi.fn((blob: Blob) => {
        pending = blob;
        return 'blob:x';
      });
      URL.revokeObjectURL = vi.fn();
      const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
        this: HTMLAnchorElement,
      ) {
        files.push({ name: this.download, blob: pending! });
      });
      return { files, restore: () => click.mockRestore() };
    }
    async function exportAs(format: 'xlsx' | 'csv' | 'pdf') {
      await userEvent.click(await screen.findByTestId('lots-export'));
      await userEvent.click(await screen.findByTestId(`lots-export-${format}`));
    }
    const lot = (n: number) => ({
      id: `0190a000-0000-7000-8000-00000000${String(7100 + n)}`,
      warehouseId: STORE.id,
      warehouseName: 'Main store',
      itemId: OIL.id,
      itemName: 'Oil',
      unit: 'l',
      lotNumber: `L${n}`,
      expiresOn: '2099-01-01',
      quantity: '2.000',
      tracksLots: true,
    });

    it('has every row of the days chosen, also those not shown yet', async () => {
      signedInAs('owner');
      const lots = Array.from({ length: 60 }, (_, n) => lot(n));
      api({
        'GET /api/v1/inventory/lots': () => Response.json({ data: lots }),
      });
      const { files, restore } = downloads();
      render(<LotsPage />, { wrapper: branded });
      expect(await screen.findAllByTestId('lots-row')).toHaveLength(50);
      await exportAs('csv');
      expect(files[0]!.name).toMatch(/^best-before-\d{4}-\d{2}-\d{2}\.csv$/);
      const text = await files[0]!.blob.text();
      expect(text).toContain('Oil,L59,2099-01-01,2,');
      expect(text.trim().split('\r\n')).toHaveLength(61);
      await exportAs('pdf');
      await waitFor(() => expect(files).toHaveLength(2));
      const pdf = new TextDecoder('latin1').decode(await files[1]!.blob.arrayBuffer());
      expect(pdf).toContain('14 days');
      await userEvent.click(screen.getByTestId('lots-more'));
      expect(screen.getAllByTestId('lots-row')).toHaveLength(60);
      restore();
    });

    it('has the stock without a date that the search finds', async () => {
      signedInAs('owner');
      const undated = (i: { id: string; name: string; unit: string }) => ({
        warehouseId: STORE.id,
        warehouseName: 'Main store',
        itemId: i.id,
        itemName: i.name,
        sku: null,
        categoryId: null,
        unit: i.unit,
        tracksLots: false,
        quantity: '5.000',
      });
      api({
        'GET /api/v1/inventory/lots': () => Response.json({ data: [] }),
        'GET /api/v1/inventory/stock/undated': () =>
          Response.json({ data: [undated(OIL), undated(TOMATOES)] }),
      });
      const { files, restore } = downloads();
      render(<LotsPage />, { wrapper: branded });
      await userEvent.click(await screen.findByTestId('lots-window-undated'));
      await userEvent.type(await screen.findByTestId('undated-search'), 'tomato');
      await exportAs('csv');
      const text = await files[0]!.blob.text();
      expect(text).toContain('Tomatoes');
      expect(text).not.toContain('Oil');
      restore();
    });
  });
});

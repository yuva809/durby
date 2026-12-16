import { type APIResponse, expect, type Page, type Route, test } from '@playwright/test';
import { DOMAINS, signIn, signInOwnerTo } from './support';

/**
 * The till's pages at phone, tablet and till widths (docs/modules/pos.md → Layout): the page never scrolls sideways,
 * the order's title isn't squeezed by its actions, and product tiles stay wide enough for their names. Reads only.
 */
const SIZES = [
  { name: 'phone', width: 360, height: 740 },
  { name: 'tablet', width: 800, height: 1280 },
  { name: 'till', width: 1280, height: 800 },
];

async function expectNoSidewaysScroll(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    )
    .toBeLessThanOrEqual(0);
}

for (const { name, width, height } of SIZES) {
  test(`service, order and checkout fit a ${name}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await signIn(page, DOMAINS.durby, 'waiter@durby.local');

    await page.goto(`${DOMAINS.durby}/service?view=list`);
    const tile = page.getByTestId('floor-table').first();
    await expect(tile).toBeVisible();
    await expectNoSidewaysScroll(page);
    for (const filter of await page.locator('main [role=group] button').all()) {
      expect((await filter.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }

    const nav = page.getByTestId('bottom-nav');
    if (name === 'phone') {
      await expect(nav.getByRole('link')).toHaveCount(3);
      expect((await tile.boundingBox())!.height).toBeLessThanOrEqual(110);
      // The filters stay in view while the tables scroll.
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await expect(page.getByTestId('floor-bar')).toBeInViewport();
      await page.evaluate(() => window.scrollTo(0, 0));
    } else {
      await expect(nav).toBeHidden();
    }

    await tile.getByRole('link').click();
    const product = page.getByTestId('menu-product').first();
    await expect(product).toBeVisible();
    await expectNoSidewaysScroll(page);
    expect((await product.boundingBox())!.width).toBeGreaterThanOrEqual(115);
    const title = page.getByTestId('table-bar').getByRole('heading', { level: 1 });
    expect((await title.boundingBox())!.width).toBeGreaterThanOrEqual(240);

    if (name === 'phone') {
      await page.getByTestId('view-order').click();
      const sheet = page.getByTestId('order-sheet');
      await expect(sheet.getByTestId('order-view')).toBeVisible();
      await expectNoSidewaysScroll(page);
      await page.keyboard.press('Escape');
      await expect(sheet).toBeHidden();
    }

    await page.goto(`${DOMAINS.durby}/checkout`);
    await expect(page.getByTestId('checkout-tab-open')).toBeVisible();
    await expectNoSidewaysScroll(page);
    // The last tab can be reached by scrolling the tab bar.
    await page.getByTestId('checkout-tab-closings').click();
    await expect(page.getByTestId('checkout-tab-closings')).toHaveAttribute('data-state', 'active');
    await expectNoSidewaysScroll(page);
  });
}

/** The real answer. Chromium resolves *.localhost itself; Node may not, so it asks localhost with the page's Host. */
async function answerOf(route: Route): Promise<APIResponse> {
  const url = new URL(route.request().url());
  const headers = { ...(await route.request().allHeaders()), host: url.host };
  url.hostname = 'localhost';
  return route.fetch({ url: url.toString(), headers });
}

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** An open order with a paid, an unpaid and a cancelled bill, and a ticket in every state. */
function orderWithBills(tableId: string, locationId: string) {
  const at = '2026-12-01T12:00:00.000Z';
  const bill = (n: number, cancelled: boolean, receiptId: string | null) => ({
    id: uuid(100 + n),
    kind: 'single',
    shareCount: null,
    createdAt: at,
    cancelled,
    checks: [
      {
        id: uuid(200 + n),
        number: `CHK-2026-00000${n}`,
        shareIndex: null,
        gross: '1216.30',
        receiptId,
      },
    ],
  });
  return {
    id: uuid(1),
    number: 'ORD-2026-000001',
    tableId,
    tableName: 'B1',
    locationId,
    status: 'open',
    openedAt: at,
    closedAt: null,
    covers: null,
    itemCount: 1,
    gross: '39.80',
    readyCount: 1,
    unbilled: '23.50',
    waiterName: null,
    discounts: [],
    totals: {
      itemCount: 1,
      gross: '39.80',
      byTaxRate: [{ taxRate: '7.00', gross: '39.80', net: '37.20', tax: '2.60' }],
    },
    tickets: ['new', 'preparing', 'ready', 'served'].map((status, i) => ({
      id: uuid(300 + i),
      sequence: i + 1,
      kind: i === 3 ? 'void' : 'order',
      station: 'kitchen',
      status,
      direct: false,
      createdAt: at,
      lines: [],
    })),
    bills: [bill(1, false, uuid(400)), bill(2, false, null), bill(3, true, null)],
  };
}

for (const locale of ['en', 'de']) {
  test(`bills and tickets stay inside their cards on a phone (${locale})`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await signInOwnerTo(page, 'Demo Bistro');
    // Only what the page reads is changed: nothing is stored.
    await page.route(/\/api\/v1\/auth\/refresh(\?|$)/, async (route) => {
      const response = await answerOf(route);
      const body = (await response.json()) as { user: object };
      await route.fulfill({ response, json: { ...body, user: { ...body.user, locale } } });
    });
    await page.route(/\/api\/v1\/settings(\?|$)/, async (route) => {
      const response = await answerOf(route);
      const body = (await response.json()) as { data: { key: string; value: unknown }[] };
      const values: Record<string, unknown> = { 'pos.payAtTable': true };
      for (const setting of body.data)
        if (setting.key in values) setting.value = values[setting.key];
      await route.fulfill({ response, json: body });
    });
    await page.route(/\/api\/v1\/pos\/tables\/[^/]+\/order/, async (route) => {
      const response = await answerOf(route);
      const body = (await response.json()) as { table: { id: string; locationId: string } };
      const order = orderWithBills(body.table.id, body.table.locationId);
      await route.fulfill({ response, json: { ...body, order } });
    });

    await page.goto(`${DOMAINS.durby}/service?view=list`);
    await page.getByTestId('floor-table').first().getByRole('link').click();
    await page.getByTestId('view-order').click();
    const sheet = page.getByTestId('order-sheet');
    await expect(sheet.getByTestId('order-check')).toHaveCount(3);
    await expect(sheet.getByTestId('show-receipt-at-table')).toHaveText(
      locale === 'de' ? 'Beleg' : 'Receipt',
    );
    await expect(sheet.getByTestId('pay-check-at-table')).toBeVisible();
    await expect(sheet.getByTestId('cancel-bill-at-table')).toBeVisible();
    await sheet.locator('details summary').click();
    await expect(sheet.getByTestId('ticket-serve')).toBeVisible();

    for (const testId of ['order-check', 'order-ticket']) {
      for (const row of await sheet.getByTestId(testId).all()) {
        const box = (await row.boundingBox())!;
        for (const part of await row.locator('span, h3, button').all()) {
          const inner = (await part.boundingBox())!;
          expect(inner.x).toBeGreaterThanOrEqual(box.x - 1);
          expect(inner.x + inner.width).toBeLessThanOrEqual(box.x + box.width + 1);
        }
        for (const button of await row.getByRole('button').all())
          expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      }
    }
    // The number stays on one line.
    for (const number of await sheet.getByTestId('check-number').all())
      expect((await number.boundingBox())!.height).toBeLessThanOrEqual(24);
  });
}

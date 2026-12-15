import { expect, type Page, test } from '@playwright/test';
import { DOMAINS, signIn } from './support';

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

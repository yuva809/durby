import { type Browser, type CDPSession, devices, expect, type Page, test } from '@playwright/test';
import { DOMAINS, publishDiningRoomPlan, signIn } from './support';

/**
 * The floor plan on a waiter's phone (ADR 0073 decision 11, amended 2026-12-16): Demo Bistro (seed-dev) gets a
 * published plan for its dining room once, through the designer, and a waiter on a touch phone scrolls the page past
 * the plan with one finger, pinches it with two and opens a table with a tap. Touches go through the DevTools protocol,
 * as real ones would, so the browser's own scroll and the plan's gestures meet as they do on a phone.
 */

const PHONE = devices['Pixel 7'];

async function waiterOnPhone(browser: Browser): Promise<{ page: Page; cdp: CDPSession }> {
  const context = await browser.newContext({ ...PHONE });
  const page = await context.newPage();
  await signIn(page, DOMAINS.durby, 'waiter@durby.local');
  await page.goto(`${DOMAINS.durby}/service`);
  // A phone shows one area at a time: the one with the plan.
  await page.getByTestId('floor-areas').getByRole('button', { name: 'Dining room' }).tap();
  await expect(page.getByTestId('floor-plan-viewport')).toBeVisible();
  return { page, cdp: await context.newCDPSession(page) };
}

type Finger = { x: number; y: number };

/** Fingers down at `from`, moved in steps to `to`, lifted. */
async function touch(cdp: CDPSession, from: Finger[], to: Finger[]): Promise<void> {
  const at = (t: number) =>
    from.map((f, id) => ({
      id,
      x: f.x + (to[id]!.x - f.x) * t,
      y: f.y + (to[id]!.y - f.y) * t,
    }));
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(0) });
  for (let step = 1; step <= 10; step++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(step / 10) });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

test.describe('the floor plan on a phone', () => {
  test.beforeAll(async ({ browser }) => {
    await publishDiningRoomPlan(browser);
  });

  test('one finger scrolls the page, two pinch the plan, a tap opens the table', async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    const { page, cdp } = await waiterOnPhone(browser);
    const viewport = page.getByTestId('floor-plan-viewport');
    const scale = async () => Number(await viewport.getAttribute('data-scale'));
    // Close up from the start: every table is large enough for its details, and none runs over another.
    for (const shape of await page.getByTestId('floor-plan-shape').all()) {
      const drawn = (await shape.boundingBox())!;
      expect(Math.min(drawn.width, drawn.height)).toBeGreaterThanOrEqual(55);
    }
    const start = await scale();
    // As wide as the screen at most, at most 70 % of its height.
    const box = (await viewport.boundingBox())!;
    expect(box.width).toBeLessThanOrEqual(PHONE.viewport.width);
    expect(box.height).toBeLessThanOrEqual(PHONE.viewport.height * 0.7 + 1);

    // Room to scroll however short the floor is, then a swipe up that starts on the plan scrolls the page.
    await page.addStyleTag({ content: 'main { padding-bottom: 150vh; }' });
    // All tables in view: one finger scrolls the page wherever the plan stands.
    if (start > 1) await page.getByRole('button', { name: 'Show all tables' }).tap();
    await expect(viewport).toHaveAttribute('data-scale', '1.00');
    await expect(viewport).toHaveCSS('touch-action', 'pan-y');
    await viewport.scrollIntoViewIfNeeded();
    const before = await page.evaluate(() => window.scrollY);
    const middle = { x: box.x + box.width / 2, y: (await viewport.boundingBox())!.y + 40 };
    await touch(cdp, [middle], [{ x: middle.x, y: middle.y - 30 }]);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(before);
    await expect(viewport).toHaveAttribute('data-scale', '1.00');

    // Two fingers spread apart: the plan zooms, the page doesn't.
    const now = (await viewport.boundingBox())!;
    const centre = { x: now.x + now.width / 2, y: now.y + now.height / 2 };
    await touch(
      cdp,
      [
        { x: centre.x - 20, y: centre.y },
        { x: centre.x + 20, y: centre.y },
      ],
      [
        { x: centre.x - 80, y: centre.y },
        { x: centre.x + 80, y: centre.y },
      ],
    );
    await expect.poll(scale).toBeGreaterThan(1.5);
    expect(await page.evaluate(() => visualViewport?.scale ?? 1)).toBe(1);

    // Back to all tables, then a tap on a table opens its order.
    await page.getByRole('button', { name: 'Show all tables' }).tap();
    await expect(viewport).toHaveAttribute('data-scale', '1.00');
    const table = page.getByTestId('floor-plan-table').first();
    const href = (await table.getAttribute('href'))!;
    await table.tap();
    await expect(page).toHaveURL(new RegExp(`${href}$`));
    // The way back leads to the table's area.
    await page.getByTestId('table-bar').getByRole('link').first().tap();
    await expect(page).toHaveURL(/\/service\?area=/);
    await expect(viewport).toBeVisible();
    await page.context().close();
  });
});

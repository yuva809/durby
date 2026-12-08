import { type Browser, type CDPSession, devices, expect, type Page, test } from '@playwright/test';
import { DOMAINS, signIn } from './support';

/**
 * The floor plan on a waiter's phone (ADR 0073 decision 11, amended 2026-12-08): Demo Bistro (seed-dev) gets a
 * published plan for its dining room once, through the designer, and a waiter on a touch phone scrolls the page past
 * the plan with one finger, pinches it with two and opens a table with a tap. Touches go through the DevTools protocol,
 * as real ones would, so the browser's own scroll and the plan's gestures meet as they do on a phone.
 */

const PHONE = devices['Pixel 7'];

async function publishDiningRoomPlan(browser: Browser): Promise<void> {
  const page = await (await browser.newContext()).newPage();
  await signIn(page, DOMAINS.durby, 'owner@durby.local');
  await page.goto(`${DOMAINS.durby}/tables`);
  await page.getByRole('tab', { name: /Dining room/ }).click();
  await page.getByTestId('area-plan-link').click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Dining room');
  // Tables not on the plan yet: place them and save (an earlier run may have done this already).
  const place = page.getByRole('button', { name: /^Put .+ on the plan$/ });
  if ((await place.count()) > 0) {
    while ((await place.count()) > 0) await place.first().click();
    await page.getByTestId('plan-save').click();
    await expect(page.getByText(/Saved as version \d+/)).toBeVisible();
  }
  // Not live yet: publish the saved version.
  const live = page.getByText(/Published: version \d+/);
  if (!(await live.isVisible())) {
    const publish = page.getByTestId('plan-publish');
    await expect(publish).toBeEnabled();
    await publish.click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Publish' }).click();
  }
  await expect(live).toBeVisible();
  await page.context().close();
}

async function waiterOnPhone(browser: Browser): Promise<{ page: Page; cdp: CDPSession }> {
  const context = await browser.newContext({ ...PHONE });
  const page = await context.newPage();
  await signIn(page, DOMAINS.durby, 'waiter@durby.local');
  await page.goto(`${DOMAINS.durby}/service`);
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
    await expect(viewport).toHaveAttribute('data-scale', '1.00');
    await expect(viewport).toHaveCSS('touch-action', 'pan-y');
    // The whole room is in view: as wide as the screen at most, at most 70 % of its height.
    const box = (await viewport.boundingBox())!;
    expect(box.width).toBeLessThanOrEqual(PHONE.viewport.width);
    expect(box.height).toBeLessThanOrEqual(PHONE.viewport.height * 0.7 + 1);

    // Room to scroll however short the floor is, then a swipe up that starts on the plan scrolls the page.
    await page.addStyleTag({ content: 'main { padding-bottom: 150vh; }' });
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
    await expect
      .poll(async () => Number(await viewport.getAttribute('data-scale')))
      .toBeGreaterThan(1.5);
    expect(await page.evaluate(() => visualViewport?.scale ?? 1)).toBe(1);
    await expect(viewport).toHaveCSS('touch-action', 'none');

    // Back to the whole room, then a tap on a table opens its order.
    await page.getByRole('button', { name: 'Show the whole room' }).tap();
    await expect(viewport).toHaveAttribute('data-scale', '1.00');
    const table = page.getByTestId('floor-plan-table').first();
    const href = (await table.getAttribute('href'))!;
    await table.tap();
    await expect(page).toHaveURL(new RegExp(`${href}$`));
    await page.context().close();
  });
});

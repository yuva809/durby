import { devices, expect, type Route, test } from '@playwright/test';
import { DOMAINS, signIn } from './support';

/**
 * Feature C performance check, on demand (PLAN_PERF=1; not in the normal suite): /service on a Pixel 7 with the CPU
 * slowed 4× (a mid-range phone, roughly), 150 tables in two areas (75 each: shapes, 2–12 seats, angles), answered by
 * the browser so nothing is written. Zoomed in so chairs show, one finger pans the plan; every frame's time is taken.
 * Target: the 95th percentile frame under 32 ms, and no chair redrawn while panning.
 */

const PER_AREA = 75;
const SHAPES = ['square', 'round', 'long'] as const;
const uuid = (area: number, n: number) =>
  `0190a000-0000-7000-8000-${String(area).padStart(4, '0')}${String(n).padStart(8, '0')}`;

function synthetic(locationId: string) {
  const tables = [];
  const plans = [];
  for (const area of [1, 2]) {
    const areaName = `Perf ${area}`;
    const items = [];
    for (let n = 0; n < PER_AREA; n++) {
      const shape = SHAPES[n % 3]!;
      const seats = 2 + ((n * 5) % 11);
      const col = n % 15;
      const row = Math.floor(n / 15);
      const long = shape === 'long';
      items.push({
        key: `t-${n}`,
        x: 20 + col * 65,
        y: 20 + row * 115,
        width: long ? 40 : 40,
        height: long ? 80 : 40,
        rotation: (n * 15) % 90,
        tableId: uuid(area, n),
        create: null,
      });
      tables.push({
        id: uuid(area, n),
        locationId,
        name: `P${area}-${n}`,
        seats,
        area: areaName,
        shape,
        color: 'neutral',
        order: null,
        seatedAt: null,
        lastOrderAt: null,
      });
    }
    plans.push({
      areaId: uuid(area, 99999999),
      areaName,
      version: 1,
      layout: { schemaVersion: 2, room: { width: 1000, height: 600 }, tables: items, pieces: [] },
    });
  }
  return { tables, plans };
}

test('150 tables with chairs pan smoothly on a mid-range phone', async ({ browser }) => {
  test.skip(!process.env.PLAN_PERF, 'Run on demand: PLAN_PERF=1');
  test.setTimeout(120_000);
  const context = await browser.newContext({ ...devices['Pixel 7'] });
  const page = await context.newPage();
  await signIn(page, DOMAINS.durby, 'waiter@durby.local');
  const answer = (pick: 'tables' | 'plans') => async (route: Route) => {
    const locationId = new URL(route.request().url()).searchParams.get('locationId')!;
    const data = synthetic(locationId)[pick];
    await route.fulfill({ json: { data } });
  };
  await page.route(/\/api\/v1\/pos\/floor\?/, answer('tables'));
  await page.route(/\/api\/v1\/pos\/floor\/plans\?/, answer('plans'));
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });

  const started = Date.now();
  await page.goto(`${DOMAINS.durby}/service`);
  await expect(page.getByTestId('floor-plan-table')).toHaveCount(2 * PER_AREA, { timeout: 30_000 });
  const firstPaint = Date.now() - started;

  const viewport = page.getByTestId('floor-plan-viewport').first();
  await viewport.scrollIntoViewIfNeeded();
  // Zoom in until tables are large enough for chairs.
  const zoomIn = viewport.getByRole('button', { name: 'Zoom in' });
  while (await zoomIn.isEnabled()) await zoomIn.click();
  await expect(viewport.getByTestId('table-chairs').first()).toBeAttached();
  const chairsShown = await viewport.getByTestId('table-chairs').count();

  // Count frames and chair redraws while a finger pans.
  await page.evaluate(() => {
    const w = window as unknown as { frames_: number[]; redraws_: number; stop_: boolean };
    w.frames_ = [];
    w.redraws_ = 0;
    w.stop_ = false;
    new MutationObserver((list) => {
      w.redraws_ += list.filter((m) =>
        (m.target as Element).closest?.('[data-testid="table-chairs"]'),
      ).length;
    }).observe(document.body, { subtree: true, childList: true, attributes: true });
    let last = performance.now();
    const tick = (now: number) => {
      w.frames_.push(now - last);
      last = now;
      if (!w.stop_) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const box = (await viewport.boundingBox())!;
  const from = { x: box.x + box.width * 0.7, y: box.y + box.height * 0.5 };
  for (let pass = 0; pass < 3; pass++) {
    const dir = pass % 2 === 0 ? -1 : 1;
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ ...from, id: 0 }],
    });
    for (let step = 1; step <= 30; step++) {
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: from.x + dir * step * 6, y: from.y, id: 0 }],
      });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  }
  const { frames, redraws } = await page.evaluate(() => {
    const w = window as unknown as { frames_: number[]; redraws_: number; stop_: boolean };
    w.stop_ = true;
    return { frames: w.frames_.slice(1), redraws: w.redraws_ };
  });
  const sorted = [...frames].sort((a, b) => a - b);
  const p95 = sorted[Math.floor(sorted.length * 0.95)] ?? 0;
  const result = {
    tables: 2 * PER_AREA,
    chairsShown,
    firstPaintMs: firstPaint,
    frames: frames.length,
    p50Ms: Math.round(sorted[Math.floor(sorted.length / 2)] ?? 0),
    p95Ms: Math.round(p95),
    chairRedraws: redraws,
  };
  console.log(`plan-perf ${JSON.stringify(result)}`);
  test.info().annotations.push({ type: 'plan-perf', description: JSON.stringify(result) });
  expect(p95).toBeLessThan(32);
  expect(redraws).toBe(0);
  await context.close();
});

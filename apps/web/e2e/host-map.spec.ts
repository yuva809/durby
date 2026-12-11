import {
  type Browser,
  devices,
  expect,
  type Locator,
  type Page,
  type Response,
  test,
} from '@playwright/test';
import { DOMAINS, publishDiningRoomPlan, signIn } from './support';
import { partiesOfEachTest } from './parties';

/**
 * The host map (docs/modules/reservations.md → Host map; ADR 0073 decision 11, amended 2026-12-09): Demo Bistro's
 * published plan on /host, each table in its booking state. On a desktop the host books a party, sees its table due
 * now, shows the tables its party fits, switches to the list and back, and looks ahead later today, where the panel
 * offers no actions (a pinned browser clock makes that step run at any hour). On a phone the host taps the table, seats
 * the party from the bottom sheet and finishes it.
 */

const PHONE = devices['Pixel 7'];
const DESKTOP = { viewport: { width: 1440, height: 900 } };

/** Berlin's date and wall-clock time now, the minutes rounded down to 5 (a start never > 15 min ago). */
function berlinNow(): { date: string; time: string } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Berlin',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(new Date())
      .map((p) => [p.type, p.value]),
  );
  const minute = String(Math.floor(Number(parts.minute) / 5) * 5).padStart(2, '0');
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${minute}` };
}

async function hostOn(browser: Browser, options: object): Promise<Page> {
  const page = await (await browser.newContext(options)).newPage();
  await signIn(page, DOMAINS.durby, 'host@durby.local');
  await page.goto(`${DOMAINS.durby}/host`);
  await expect(page.getByTestId('host-map')).toBeVisible();
  return page;
}

/** + Booking now for 2 (the system picks the table; outside the opening hours: Book anyway). Its row and table. */
async function bookNow(page: Page, guest: string): Promise<{ row: Locator; table: string }> {
  await page.getByTestId('host-new-booking').click();
  const dialog = page.getByTestId('booking-dialog');
  const { date, time } = berlinNow();
  await dialog.getByLabel('Date').fill(date);
  await dialog.getByLabel('Time').fill(time);
  await dialog.getByLabel('Name').fill(guest);
  await dialog.getByTestId('booking-dialog-submit').click();
  const force = dialog.getByTestId('booking-force');
  await Promise.race([
    dialog.waitFor({ state: 'hidden' }),
    force.waitFor({ state: 'visible' }).then(() => force.click()),
  ]);
  await expect(dialog).toBeHidden();
  const row = page.getByTestId('timeline-row').filter({ has: page.getByText(guest) });
  await expect(row).toHaveAttribute('data-status', 'booked');
  const table = (await row.getAttribute('data-tables'))?.split(',')[0] ?? '';
  expect(table).not.toBe('');
  return { row, table };
}

const onMap = (page: Page, table: string) =>
  page.locator(`[data-testid="host-map-table"][data-name="${table}"]`);

// Every party a test makes is ended after it, passed or failed (e2e/parties.ts).
const parties = partiesOfEachTest(test);

test.describe('the host map', () => {
  // Both tests book a party of 2 now, the system picking the table: one after the other, or they race for it.
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async ({ browser }) => {
    await publishDiningRoomPlan(browser);
  });

  test('desktop: a booking due now, its party fit, the list and a later moment', async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    const page = await hostOn(browser, DESKTOP);
    await expect(page.getByTestId('host-plan-viewport').first()).toBeVisible();
    await expect(page.getByTestId('host-legend')).toContainText('Due now');

    const guest = parties.guest('Map');
    const { row, table } = await bookNow(page, guest);
    // Its start has passed and nobody is here: due now, in words and with an icon.
    await expect(onMap(page, table)).toHaveAttribute('data-look', 'due');
    await expect(onMap(page, table)).toHaveAttribute(
      'aria-label',
      new RegExp(`^${table}: Due now`),
    );

    // The tables its party fits for the whole turn: at least one, the best marked.
    await row.getByTestId('row-fit').click();
    await expect(page.getByTestId('host-fit')).toContainText(`Tables for ${guest} (2)`);
    await expect(
      page.locator('[data-testid="host-map-table"][data-fit="best"]').first(),
    ).toBeVisible();
    await page.getByTestId('host-fit-clear').click();
    await expect(page.getByTestId('host-fit')).toBeHidden();

    // The list, kept in the address, and back.
    const view = page.getByTestId('host-view');
    await view.getByRole('button', { name: 'List' }).click();
    await expect(page).toHaveURL(/view=list/);
    await expect(page.locator(`[data-testid="host-table"][data-name="${table}"]`)).toBeVisible();
    await view.getByRole('button', { name: 'Plan' }).click();
    await expect(page).not.toHaveURL(/view=list/);
    await expect(onMap(page, table)).toBeVisible();

    // Later today: the panel shows the moment and no actions. The step needs a later moment in today's service; when
    // the real time leaves none (late at night), the browser's clock is pinned an hour into the floor's first service
    // window, so the step runs at any hour. The server keeps its own clock.
    // Read the floor's body as soon as it arrives: a live update may load it again, and the browser then drops it.
    type Floor = { serviceWindows: { start: string; end: string }[]; slotIntervalMinutes: number };
    let seen: Floor | undefined;
    const onFloor = (r: Response) => {
      if (seen || !/\/api\/v1\/reservations\/floor\?/.test(r.url())) return;
      r.json().then(
        (body) => (seen ??= body as Floor),
        () => undefined, // gone already: the next load is read instead
      );
    };
    page.on('response', onFloor);
    await page.reload();
    await expect.poll(() => seen !== undefined).toBe(true);
    page.off('response', onFloor);
    const floor = seen!;
    expect(floor.serviceWindows.length).toBeGreaterThan(0);
    const lastEnd = Math.max(...floor.serviceWindows.map((w) => Date.parse(w.end)));
    if (lastEnd - Date.now() < 2 * floor.slotIntervalMinutes * 60_000) {
      await page.clock.setFixedTime(Date.parse(floor.serviceWindows[0]!.start) + 60 * 60_000);
      await page.reload();
    }
    const slider = page.getByTestId('host-time-slider');
    await expect(slider).toBeVisible();
    await slider.focus();
    await page.keyboard.press('ArrowRight');
    await expect(page).toHaveURL(/at=/);
    const time = await page.getByTestId('host-time-label').textContent();
    expect(time).toMatch(/^\d\d:\d\d$/);
    await expect(page.getByRole('heading', { name: `Floor at ${time}` })).toBeVisible();
    await onMap(page, table).click();
    await expect(page.getByTestId('panel-viewing')).toHaveText(
      `Viewing ${time} — actions available at Now`,
    );
    await expect(page.getByTestId('host-panel').getByRole('button', { name: 'Seat' })).toHaveCount(
      0,
    );
    await page.keyboard.press('Escape');
    await page.getByTestId('host-now').click();
    await expect(page).not.toHaveURL(/at=/);

    // Leave the table free for the next run.
    await row.getByTestId('row-cancel').click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel booking' }).click();
    await expect(row).toHaveAttribute('data-status', 'cancelled');
  });

  test('phone: tap the table, seat the party from the bottom sheet, finish it', async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    const page = await hostOn(browser, PHONE);
    await expect(page.getByTestId('host-plan-viewport').first()).toHaveAttribute(
      'data-scale',
      '1.00',
    );
    const guest = parties.guest('Phone');
    const { row, table } = await bookNow(page, guest);

    await onMap(page, table).tap();
    const sheet = page.getByTestId('host-panel');
    await expect(sheet).toBeVisible();
    // A bottom sheet across the phone's width.
    const box = (await sheet.boundingBox())!;
    const screen = page.viewportSize()!;
    expect(box.width).toBeGreaterThan(screen.width - 2);
    expect(box.y + box.height).toBeGreaterThan(screen.height - 2);
    const booking = sheet.locator(`[data-testid="panel-booking"][data-guest="${guest}"]`);
    await booking.getByTestId('panel-seat').tap();
    await expect(row).toHaveAttribute('data-status', 'seated');
    await expect(onMap(page, table)).toHaveAttribute('data-look', 'seated');

    // Finish from the same sheet: the table is free again.
    await expect(booking.getByTestId('panel-finish')).toBeVisible();
    await booking.getByTestId('panel-finish').tap();
    await expect(row).toHaveAttribute('data-status', 'finished');
  });
});

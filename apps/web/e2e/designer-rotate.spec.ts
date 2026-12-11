import { devices, expect, type Page, test } from '@playwright/test';
import { DOMAINS, publishDiningRoomPlan, signIn, signInOwnerTo } from './support';

/**
 * Realistic tables (Feature C, ADR 0073 amendment 2026-12-09): the owner turns a table of Demo Bistro's dining room in
 * the designer with `]`, saves and publishes, and a waiter's phone shows it turned on /service, its label upright.
 * The plan is turned back and published again at the end, so other runs find it as it was.
 */

async function designer(page: Page): Promise<void> {
  await signInOwnerTo(page, 'Demo Bistro');
  await page.goto(`${DOMAINS.durby}/tables`);
  await page.getByRole('tab', { name: /Dining room/ }).click();
  await page.getByTestId('area-plan-link').click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Dining room');
}

/** Turns the table to `degrees` by keyboard, saves and publishes. */
async function turnAndPublish(page: Page, name: string, degrees: number): Promise<void> {
  const table = page.locator(`[data-testid="plan-item"][aria-label="${name}"]`);
  await table.focus();
  const field = page.getByLabel('Rotation (°)');
  await field.fill(String(degrees));
  await field.press('Enter');
  await expect(table).toHaveAttribute('data-rotation', String(degrees));
  await page.getByTestId('plan-save').click();
  await expect(page.getByText(/Saved as version \d+/)).toBeVisible();
  await page.getByTestId('plan-publish').click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByTestId('plan-publish')).toBeDisabled();
}

test('turn a table in the designer, publish, and see it turned on a phone', async ({ browser }) => {
  test.setTimeout(90_000);
  await publishDiningRoomPlan(browser);
  const owner = await (
    await browser.newContext({ viewport: { width: 1280, height: 900 } })
  ).newPage();
  await designer(owner);
  const first = owner.locator('[data-testid="plan-item"]:not([data-kind])').first();
  const name = (await first.getAttribute('aria-label'))!;
  await first.focus();
  // ] three times: 45°, one step each.
  for (let i = 0; i < 3; i++) await first.press(']');
  await expect(first).toHaveAttribute('data-rotation', '45');
  await turnAndPublish(owner, name, 45);

  const phone = await (await browser.newContext({ ...devices['Pixel 7'] })).newPage();
  await signIn(phone, DOMAINS.durby, 'waiter@durby.local');
  await phone.goto(`${DOMAINS.durby}/service`);
  const table = phone.locator(`[data-testid="floor-plan-table"][data-name="${name}"]`);
  await expect(table).toBeVisible();
  await expect(table.getByTestId('table-body')).toHaveCSS(
    'transform',
    /matrix\(0\.70710\d+, 0\.70710\d+/,
  );
  // The name stays upright.
  await expect(table.getByTestId('table-label')).toHaveCSS('transform', 'none');
  await phone.context().close();

  // As it was, for the next run.
  await turnAndPublish(owner, name, 0);
  await owner.context().close();
});

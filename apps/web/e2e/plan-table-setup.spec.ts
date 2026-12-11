import { expect, type Page, test } from '@playwright/test';
import { DOMAINS, signInOwnerTo } from './support';

/**
 * Tables set up in the plan (docs/modules/pos.md → D1): the owner adds a table to Demo Bistro's terrace from a preset,
 * names it, fixes its seats per side and publishes, and the Tables page has it. Then they take it off the plan and
 * archive it at publish, so other runs find the terrace as it was.
 */

async function terrace(page: Page): Promise<void> {
  await page.goto(`${DOMAINS.durby}/tables`);
  await page.getByRole('tab', { name: /Terrace/ }).click();
  await page.getByTestId('area-plan-link').click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Terrace');
}

async function saveAndPublish(
  page: Page,
  check: (dialog: ReturnType<Page['getByTestId']>) => Promise<void>,
) {
  await page.getByTestId('plan-save').click();
  await expect(page.getByText(/Saved as version \d+/)).toBeVisible();
  await page.getByTestId('plan-publish').click();
  const dialog = page.getByTestId('publish-dialog');
  await expect(dialog.getByTestId('publish-confirm')).toBeEnabled();
  await check(dialog);
  await dialog.getByTestId('publish-confirm').click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId('plan-publish')).toBeDisabled();
}

test('add a table from a preset, set it up, publish, and archive it again', async ({ browser }) => {
  test.setTimeout(120_000);
  const page = await (
    await browser.newContext({ viewport: { width: 1280, height: 900 } })
  ).newPage();
  await signInOwnerTo(page, 'Demo Bistro');
  await terrace(page);
  const name = `E2E ${Date.now() % 100_000}`;

  await page.getByTestId('plan-add-table').selectOption('longFour');
  const panel = page.getByTestId('table-panel');
  const field = panel.getByLabel('Name');
  await field.fill(name);
  await field.press('Enter');
  const table = page.locator(`[data-testid="plan-item"][aria-label="${name}"]`);
  await expect(table).toBeVisible();
  // Fixed seats per side: the seats follow their sum.
  await panel.getByTestId('sides-fixed').click();
  const top = panel.getByTestId('side-top');
  await top.fill('3');
  await top.press('Enter');
  await expect(panel.getByTestId('table-seats')).toHaveValue('5');
  await expect(panel.getByTestId('table-seats')).toBeDisabled();

  await saveAndPublish(page, async (dialog) => {
    await expect(dialog.getByTestId('publish-created')).toContainText(name);
  });

  await page.goto(`${DOMAINS.durby}/tables`);
  await page.getByRole('tab', { name: /Terrace/ }).click();
  await expect(page.getByText(name, { exact: true })).toBeVisible();

  // Off the plan again: archived at publish (on by default, it was on the live plan).
  await terrace(page);
  await table.focus();
  await table.press('Delete');
  await saveAndPublish(page, async (dialog) => {
    const archive = dialog.getByTestId('publish-off-plan').getByRole('checkbox', {
      name: `Archive ${name}`,
    });
    await expect(archive).toBeChecked();
  });
  await page.goto(`${DOMAINS.durby}/tables`);
  await page.getByRole('tab', { name: /Terrace/ }).click();
  await expect(page.getByText(name, { exact: true })).toHaveCount(0);
  await page.context().close();
});

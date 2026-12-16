import { type APIRequestContext, type Browser, expect, type Page } from '@playwright/test';

/** Seeded by `seed-dev` (apps/api/src/cli/seed-dev.ts); local and CI only. */
export const DEV_PASSWORD = 'durby-dev-password';

export const DOMAINS = {
  durby: 'http://durby.localhost:3000',
  demo: 'http://partner-demo.localhost:3000',
} as const;

export async function signIn(page: Page, origin: string, email: string): Promise<void> {
  await page.goto(`${origin}/login`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(DEV_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  // The home page: the owner overview (ADR 0082) or the greeting.
  await expect(page.getByRole('main')).toContainText(/Overview|Back office/);
}

/**
 * Signs in as seed-dev's owner and makes `organization` the active one. The owner works in Demo Bistro and Demo Café
 * and lands in the one used last, which specs running alongside may have changed.
 */
export async function signInOwnerTo(
  page: Page,
  organization: 'Demo Bistro' | 'Demo Café',
): Promise<void> {
  await signIn(page, DOMAINS.durby, 'owner@durby.local');
  if ((await page.getByTestId('organization').textContent()) !== organization) {
    await page.getByTestId('organization-switcher').click();
    await page.getByRole('menuitemradio', { name: organization }).click();
    await expect(page.getByTestId('organization')).toHaveText(organization);
  }
}

/** A theme token as the page computes it (the root layout's <style> on :root). */
export function token(page: Page, name: string): Promise<string> {
  return page.evaluate(
    (variable) => getComputedStyle(document.documentElement).getPropertyValue(variable).trim(),
    `--${name}`,
  );
}

/** Mailpit's API (docker-compose.yml): every mail the local stack sends lands there. */
export const MAILPIT = process.env.MAILPIT_URL ?? 'http://localhost:8025';

/** The invitation link of the newest mail to `email`, waiting for it to arrive. */
export async function invitationLink(request: APIRequestContext, email: string): Promise<URL> {
  let text = '';
  await expect
    .poll(
      async () => {
        const search = await request.get(`${MAILPIT}/api/v1/search`, {
          params: { query: `to:"${email}"` },
        });
        const found = (await search.json()) as { messages: { ID: string }[] };
        const first = found.messages[0];
        if (!first) return '';
        const message = await request.get(`${MAILPIT}/api/v1/message/${first.ID}`);
        text = ((await message.json()) as { Text: string }).Text;
        return text;
      },
      { timeout: 15_000 },
    )
    .toContain('/accept-invite#token=');
  const link = /(https?:\/\/\S+\/accept-invite#token=\S+)/.exec(text)?.[1];
  if (!link) throw new Error(`no invitation link in the mail to ${email}`);
  return new URL(link);
}

const NEW_PASSWORD = 'e2e-invitee-password';

/** As the signed-in Owner: invites `email` as `role` from Manage Staff, sending the email. */
export async function invite(
  page: Page,
  origin: string,
  email: string,
  role: string,
): Promise<void> {
  await page.goto(`${origin}/staff`);
  await page.getByTestId('team-add').click();
  const dialog = page.getByTestId('team-dialog');
  await dialog.getByTestId('team-name').fill('E2E Person');
  await dialog.getByTestId('team-email').fill(email);
  await dialog.getByTestId('team-send-email').click();
  // Exact: "Manager" must not match "Branch manager".
  await dialog.getByRole('radio', { name: role, exact: true }).click();
  await dialog.getByTestId('team-save').click();
  await expect(page.getByTestId('team-result')).toBeVisible();
  await page.getByTestId('team-done').click();
  await expect(page.getByTestId('team-invitation-row').filter({ hasText: email })).toContainText(
    role,
  );
}

/**
 * Accepts the link in a fresh browser (no session) by choosing a password; returns that page,
 * signed in as the new member. The caller closes its context.
 */
export async function accept(browser: Browser, link: URL): Promise<Page> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(link.toString());
  // Its name includes the hint ("Password At least 8 characters.").
  await page.getByLabel(/^Password/).fill(NEW_PASSWORD);
  await page.getByLabel('Repeat password').fill(NEW_PASSWORD);
  await page.getByRole('button', { name: 'Create account and join' }).click();
  // The home page: the owner overview (ADR 0082) or the greeting.
  await expect(page.getByRole('main')).toContainText(/Overview|Back office/);
  return page;
}

export const uniqueEmail = (tag: string) =>
  `e2e-${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.test`;

/**
 * Demo Bistro's dining room gets a published floor plan (ADR 0073), through the designer as its owner: once, and only
 * what an earlier run left undone.
 */
export async function publishDiningRoomPlan(browser: Browser): Promise<void> {
  const page = await (await browser.newContext()).newPage();
  await signInOwnerTo(page, 'Demo Bistro');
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

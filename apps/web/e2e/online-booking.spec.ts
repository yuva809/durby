import { chromium, expect, test } from '@playwright/test';
import { partiesOfEachTest } from './parties';
import { DOMAINS, signInOwnerTo } from './support';

// Every party a test makes is ended after it, passed or failed (e2e/parties.ts).
const parties = partiesOfEachTest(test);

/**
 * Online booking end to end (docs/modules/reservations.md → R2.6): the owner turns the booking page on; a guest on a
 * phone books a table without signing in, opens the manage link and cancels. Demo Bistro (seed-dev, Durby).
 */
test('a guest books on the public page and cancels with the manage link', async ({ browser }) => {
  const owner = await (await browser.newContext()).newPage();
  await signInOwnerTo(owner, 'Demo Bistro');
  await owner.goto(`${DOMAINS.durby}/settings/reservations`);
  const card = owner.getByTestId('booking-page-card');
  await card.getByTestId('booking-page-slug').fill('e2e-bistro');
  const enabled = card.getByTestId('booking-page-enabled');
  if ((await enabled.getAttribute('aria-checked')) !== 'true') await enabled.click();
  const save = card.getByTestId('booking-page-save');
  if (await save.isEnabled()) await save.click();
  await expect(card.getByTestId('booking-page-open')).toBeVisible();

  const guest = await (
    await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'en-GB' })
  ).newPage();
  await guest.goto(`${DOMAINS.durby}/b/e2e-bistro`);
  await guest.getByRole('button', { name: 'en', exact: true }).click();
  await expect(guest.getByRole('heading', { level: 1 })).toBeVisible();
  // Tomorrow or later: today's times may be over.
  const day = await guest.getByLabel('Date').evaluate((el: HTMLInputElement) => {
    const d = new Date(`${el.min}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 2);
    return d.toISOString().slice(0, 10);
  });
  await guest.getByLabel('Date').fill(day);
  const times = guest.getByRole('region', { name: 'Times' });
  await times.getByRole('button').first().click();
  await expect(guest.getByText(/held for you until/)).toBeVisible();
  await guest.getByLabel('Name').fill(parties.guest('Ada Lovelace'));
  await guest.getByLabel('Email').fill('ada@example.test');
  await guest.getByRole('button', { name: /Book table|Send request/ }).click();
  await expect(guest.getByRole('heading', { name: /booked|received|sent/ })).toBeVisible();

  await guest.getByRole('link', { name: 'See or cancel your booking' }).click();
  await expect(guest.getByRole('heading', { name: 'Your booking' })).toBeVisible();
  await expect(guest).toHaveURL(/\/b\/manage$/); // the token left the address bar
  await guest.getByRole('button', { name: 'Cancel booking' }).click();
  await guest.getByRole('alertdialog').getByRole('button', { name: 'Cancel booking' }).click();
  await expect(guest.getByTestId('manage-status')).toHaveText('Your booking is cancelled.');
});

test('the booking button on a restaurant’s own website opens the page in an overlay', async () => {
  // A test site served by page.route counts as public, and Chromium blocks a public page from loading a script from
  // localhost. Real restaurant sites and Durby are both public, so the check is off for this browser only.
  const browser = await chromium.launch({
    args: ['--disable-features=LocalNetworkAccessChecks,BlockInsecurePrivateNetworkRequests'],
  });
  const guest = await (
    await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'en-GB' })
  ).newPage();
  // A website on another origin with the snippet from the settings card (the first test turned the page on).
  await guest.route('http://restaurant.localhost:3000/site/**', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><html lang="en"><body><h1>Our restaurant</h1>
        <script src="${DOMAINS.durby}/embed.js" data-slug="e2e-bistro" async></script></body></html>`,
    }),
  );
  await guest.goto('http://restaurant.localhost:3000/site/');
  await guest.getByRole('button', { name: 'Book a table' }).click();
  const frame = guest.frameLocator('iframe[title="Book a table"]');
  await frame.getByRole('button', { name: 'en', exact: true }).click();
  const day = await frame.getByLabel('Date').evaluate((el: HTMLInputElement) => {
    const d = new Date(`${el.min}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 3);
    return d.toISOString().slice(0, 10);
  });
  await frame.getByLabel('Date').fill(day);
  await frame.getByRole('region', { name: 'Times' }).getByRole('button').nth(1).click();
  await frame.getByLabel('Name').fill(parties.guest('Grace Hopper'));
  await frame.getByLabel('Email').fill('grace@example.test');
  await frame.getByRole('button', { name: /Book table|Send request/ }).click();
  await expect(frame.getByRole('heading', { name: /booked|received|sent/ })).toBeVisible();
  await frame.getByRole('button', { name: 'Close' }).click();
  await expect(guest.getByRole('dialog')).toBeHidden();
  await expect(guest.getByRole('button', { name: 'Book a table' })).toBeFocused();
  await browser.close();
});

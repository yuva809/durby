import { expect, type Page, test } from '@playwright/test';
import { DOMAINS, signInOwnerTo } from './support';

/**
 * What the Android app prints is drawn on the page first (lib/print/bill-image.ts; docs/modules/pos.md → Printing). It
 * must never show on screen, and still come out complete. The test print of an unsaved printer uses the same drawing as
 * bills and tickets and stores nothing.
 */
const LOGO = { width: 96, height: 48 };

interface Seen {
  /** Elements of the drawn page the browser would show, by their text. */
  shown: string[];
  checked: number;
  images: { width: number; height: number; data: string }[];
}
type SeenWindow = Window & { seen: Seen };

/** The app's print object, and a watcher that keeps a copy of whatever is drawn long enough to see if it shows. */
async function asAndroidApp(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const seen: Seen = { shown: [], checked: 0, images: [] };
    (window as unknown as SeenWindow).seen = seen;

    const listeners: ((event: { data: string }) => void)[] = [];
    const answer = (message: object) =>
      setTimeout(() => listeners.forEach((l) => l({ data: JSON.stringify(message) })));
    Object.assign(window, {
      durbyPrint: {
        addEventListener: (_type: string, l: (event: { data: string }) => void) =>
          listeners.push(l),
        postMessage: (text: string) => {
          const message = JSON.parse(text) as {
            type: string;
            jobId: string;
            image: Seen['images'][number];
          };
          if (message.type === 'info')
            answer({ type: 'info', appVersion: '1.0.0', protocol: 1, features: [] });
          if (message.type !== 'print') return;
          seen.images.push(message.image);
          answer({ type: 'print', jobId: message.jobId, state: 'sent', code: 'print.sent' });
        },
      },
    });

    const visible = new IntersectionObserver((entries) => {
      for (const { target, intersectionRect: r } of entries) {
        seen.checked++;
        if (r.width > 0 && r.height > 0) seen.shown.push(target.textContent);
      }
    });
    new MutationObserver((changes) => {
      for (const node of changes.flatMap((c) => [...c.addedNodes])) {
        if (!(node instanceof HTMLElement) || node.dataset.copy) continue;
        if (!node.matches('#native-print-bill') && !node.querySelector('#native-print-bill'))
          continue;
        // The drawing takes its page and styles away again, maybe before the next frame: copies stay.
        const copy = node.cloneNode(true) as HTMLElement;
        copy.dataset.copy = 'true';
        const style = [...document.head.querySelectorAll('style')].find((s) =>
          s.textContent.includes('#native-print-bill'),
        );
        if (style) document.head.append(style.cloneNode(true));
        document.body.append(copy);
        copy.querySelectorAll('p').forEach((p) => visible.observe(p));
      }
    }).observe(document, { childList: true, subtree: true });
  });
}

test('a print is drawn out of sight and comes out complete', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await asAndroidApp(page);
  await signInOwnerTo(page, 'Demo Bistro');
  await page.goto(`${DOMAINS.durby}/settings/printers`);
  await page.getByTestId('printers-add').click();
  await page.getByTestId('printers-host').fill('192.168.1.50');

  // A mid-grey logo at the top: dithered to about half its dots, a plain threshold would give all or none.
  await page.getByTestId('test-print-page').evaluate((el, { width, height }) => {
    const canvas = Object.assign(document.createElement('canvas'), { width, height });
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = 'rgb(128 128 128)';
    ctx.fillRect(0, 0, width, height);
    const logo = Object.assign(document.createElement('img'), { src: canvas.toDataURL() });
    logo.dataset.testid = 'bill-logo';
    logo.style.cssText = `width:${width}px;height:${height}px`;
    el.prepend(logo);
  }, LOGO);

  await page.getByTestId('printers-test').click();
  const read = () => page.evaluate(() => (window as unknown as SeenWindow).seen);
  await expect.poll(async () => (await read()).images.length).toBe(1);
  await expect.poll(async () => (await read()).checked).toBeGreaterThan(0);

  const { shown, images } = await read();
  expect(shown).toEqual([]);

  const image = images[0]!;
  const bytes = Buffer.from(image.data, 'base64');
  const stride = Math.ceil(image.width / 8);
  const black = (x: number, y: number) => (bytes[y * stride + (x >> 3)]! >> (7 - (x % 8))) & 1;
  const ink = (x0: number, y0: number, x1: number, y1: number) => {
    let dots = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) dots += black(x, y);
    return dots / ((x1 - x0) * (y1 - y0));
  };
  // Inside the logo, at any padding and at the printer's 2 to 3 dots per pixel.
  const logoInk = ink(40, 40, 120, 80);
  expect(logoInk).toBeGreaterThan(0.2);
  expect(logoInk).toBeLessThan(0.8);
  // The lines of text under it, up to the paper's right half.
  expect(image.height).toBeGreaterThan(250);
  expect(ink(0, 170, image.width, image.height)).toBeGreaterThan(0.01);
  expect(ink(image.width / 2, 170, image.width, image.height)).toBeGreaterThan(0.01);
});

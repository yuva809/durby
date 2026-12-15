/**
 * Keeps the empty Service page and the files it loads on the device, so the service worker can open it without a
 * connection (ADR 0099). The page as the server sends it names nobody: the sign-in and all data load afterwards.
 */
export const SHELL_CACHE = 'durby-till-v1';
export const SHELL_PATH = '/service';
const STATIC_CACHE = 'durby-static-v1';

/** The build files a page names, in its tags and in its script data. */
export function staticFiles(html: string): string[] {
  const found = html.match(
    /(?:\/_next\/)?static\/(?:chunks|css|media)\/[\w\-./~()@%[\]]+\.(?:js|css|woff2)/g,
  );
  return [...new Set((found ?? []).map((f) => (f.startsWith('/_next/') ? f : `/_next/${f}`)))];
}

export async function keepTillShell(): Promise<void> {
  if (typeof caches === 'undefined' || !('serviceWorker' in navigator)) return;
  await navigator.serviceWorker.ready;
  const page = await fetch(SHELL_PATH, { cache: 'no-store', credentials: 'omit' });
  if (!page.ok || page.redirected) return;
  const html = await page.clone().text();
  const loaded = performance
    .getEntriesByType('resource')
    .map((entry) => new URL(entry.name))
    .filter((u) => u.origin === location.origin && u.pathname.startsWith('/_next/static/'))
    .map((u) => u.pathname + u.search);
  const files = await caches.open(STATIC_CACHE);
  await Promise.all(
    [...new Set([...staticFiles(html), ...loaded])].map(async (file) => {
      if (!(await files.match(file))) await files.add(file);
    }),
  );
  // Last, so a kept page always finds its files.
  await (await caches.open(SHELL_CACHE)).put(SHELL_PATH, page);
}

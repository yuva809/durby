// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

/** public/embed.js (R2.6b): the restaurant site's booking button and overlay. */
const SOURCE = readFileSync(join(__dirname, '../public/embed.js'), 'utf8');
const ORIGIN = 'https://book.example.test';

/** Runs the script as if loaded by `<script src=…/embed.js data-…>`. */
function load(attrs: Record<string, string>) {
  const script = document.createElement('script');
  script.setAttribute('src', `${ORIGIN}/embed.js`);
  for (const [k, v] of Object.entries(attrs)) script.setAttribute(k, v);
  document.head.appendChild(script);
  Object.defineProperty(document, 'currentScript', { value: script, configurable: true });
  // The file is a plain browser script, not a module: run its text as the page would.
  // eslint-disable-next-line @typescript-eslint/no-implied-eval, @typescript-eslint/no-unsafe-call
  new Function(SOURCE)();
  Object.defineProperty(document, 'currentScript', { value: null, configurable: true });
}
const shadow = () =>
  document.querySelector<HTMLElement>('[data-durby-booking]')?.shadowRoot ?? null;
const part = <T extends Element>(sel: string) => shadow()!.querySelector<T>(sel)!;

afterEach(() => {
  document.head.innerHTML = '';
  document.body.innerHTML = '';
  document.body.style.overflow = '';
  for (const k of Object.keys(window))
    if (k.startsWith('durbyBooking:')) delete (window as never)[k];
  vi.restoreAllMocks();
});

describe('embed.js', () => {
  it('adds a floating button that opens the booking page in an overlay', () => {
    load({ 'data-slug': 'demo-bistro' });
    const open = part<HTMLButtonElement>('.open');
    expect(open.textContent).toBe('Book a table');
    expect(open.className).toContain('float');
    expect(shadow()!.querySelector('iframe')).toBeNull(); // nothing loads before a tap
    open.click();
    const frame = part<HTMLIFrameElement>('iframe');
    expect(frame.src).toBe(`${ORIGIN}/b/demo-bistro?embed=1`);
    expect(part<HTMLElement>('.backdrop').hidden).toBe(false);
    expect(part('[role=dialog]').getAttribute('aria-modal')).toBe('true');
    expect(document.body.style.overflow).toBe('hidden');
  });

  it('closes with the button, Escape and the backdrop, and gives focus back', () => {
    load({ 'data-slug': 'demo-bistro' });
    const open = part<HTMLButtonElement>('.open');
    const backdrop = part<HTMLElement>('.backdrop');
    open.click();
    part<HTMLButtonElement>('.close').click();
    expect(backdrop.hidden).toBe(true);
    expect(document.body.style.overflow).toBe('');
    expect(shadow()!.activeElement).toBe(open);
    open.click();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(backdrop.hidden).toBe(true);
    open.click();
    backdrop.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(backdrop.hidden).toBe(true);
  });

  it('closes when the booking page says so, and only then', () => {
    load({ 'data-slug': 'demo-bistro' });
    part<HTMLButtonElement>('.open').click();
    const backdrop = part<HTMLElement>('.backdrop');
    window.dispatchEvent(
      new MessageEvent('message', { origin: 'https://evil.test', data: { type: 'durby:close' } }),
    );
    expect(backdrop.hidden).toBe(false);
    window.dispatchEvent(
      new MessageEvent('message', { origin: ORIGIN, data: { type: 'durby:close' } }),
    );
    expect(backdrop.hidden).toBe(true);
  });

  it('goes into a given element with its own text, and speaks German on a German site', () => {
    document.documentElement.lang = 'de';
    document.body.innerHTML = '<div id="booking"></div>';
    load({ 'data-slug': 'demo-bistro', 'data-target': '#booking' });
    expect(document.querySelector('#booking [data-durby-booking]')).not.toBeNull();
    expect(part('.open').className).not.toContain('float');
    expect(part('.open').textContent).toBe('Tisch reservieren');
    document.documentElement.lang = '';
    document.body.innerHTML = '';
    for (const k of Object.keys(window))
      if (k.startsWith('durbyBooking:')) delete (window as never)[k];
    load({ 'data-slug': 'demo-bistro', 'data-label': 'Reserve now' });
    expect(part('.open').textContent).toBe('Reserve now');
  });

  it('refuses a bad slug and adds one button when loaded twice', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    load({ 'data-slug': '../admin' });
    expect(shadow()).toBeNull();
    expect(warn).toHaveBeenCalled();
    load({ 'data-slug': 'demo-bistro' });
    load({ 'data-slug': 'demo-bistro' });
    expect(document.querySelectorAll('[data-durby-booking]')).toHaveLength(1);
  });
});

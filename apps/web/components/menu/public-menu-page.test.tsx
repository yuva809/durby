// @vitest-environment jsdom
import type { PublicMenu } from '@durby/shared';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BrandProvider } from '../theme-provider';
import { PublicMenuPage } from './public-menu-page';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const Brand = ({ children }: { children: ReactNode }) => (
  <BrandProvider brand={{ productName: 'Product', logoUrl: null }}>{children}</BrandProvider>
);

const LINK = '0190a000-0000-7000-8000-0000000000a1.abcdefghijklmnopqrstuvwx';

const MENU: PublicMenu = {
  name: 'Bay Leaf',
  logo: null,
  tableName: 'T5',
  currency: 'EUR',
  locale: 'de',
  categories: [
    {
      name: 'Vorspeisen',
      products: [
        {
          name: 'Tomatensuppe',
          description: 'Mit Basilikum',
          price: '6.90',
          allergens: ['gluten', 'gluten.wheat', 'celery'],
          additives: ['preservative'],
          allergensChecked: true,
          image: 'soup-code',
        },
      ],
    },
    {
      name: 'Getränke',
      products: [
        {
          name: 'Mango Lassi',
          description: null,
          price: '4.50',
          allergens: [],
          additives: [],
          allergensChecked: false,
          image: null,
        },
      ],
    },
  ],
};

function serve(status: number, body: unknown) {
  const fetchMock = vi.fn(() => Promise.resolve(Response.json(body, { status })));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('PublicMenuPage', () => {
  it("shows the restaurant's menu in its language and currency, without signing in", async () => {
    const fetchMock = serve(200, MENU);
    render(<PublicMenuPage link={LINK} />, { wrapper: Brand });
    expect(await screen.findByRole('heading', { name: 'Bay Leaf' })).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/v1/public/menu/${LINK}`,
      expect.objectContaining({ credentials: 'omit' }),
    );
    expect(screen.getByTestId('menu-table').textContent).toBe('Tisch T5');
    expect(
      screen.getAllByTestId('menu-price').map((p) => p.textContent?.replace(/\s/g, ' ')),
    ).toEqual(['6,90 €', '4,50 €']);
    expect(screen.getByText('Powered by Product')).toBeTruthy();
  });

  it('tells guests the allergens and additives, and never passes "not recorded" off as "none"', async () => {
    serve(200, MENU);
    render(<PublicMenuPage link={LINK} />, { wrapper: Brand });
    await screen.findAllByTestId('menu-item');
    expect(screen.getAllByTestId('menu-allergens').map((p) => p.textContent)).toEqual([
      'Allergene: Glutenhaltiges Getreide (Weizen), Sellerie',
      'Zusatzstoffe: mit Konservierungsstoff',
      'Allergene und Zusatzstoffe: Bitte fragen Sie unser Personal.',
    ]);
  });

  it('filters by category chip and by search', async () => {
    serve(200, MENU);
    render(<PublicMenuPage link={LINK} />, { wrapper: Brand });
    await screen.findAllByTestId('menu-item');
    const chips = screen.getByRole('navigation', { name: 'Kategorien' });
    await userEvent.click(within(chips).getByRole('button', { name: 'Getränke' }));
    expect(screen.getAllByTestId('menu-category').map((c) => c.dataset.name)).toEqual(['Getränke']);
    await userEvent.click(within(chips).getByRole('button', { name: 'Alle' }));
    await userEvent.type(screen.getByLabelText('Karte durchsuchen'), 'basil');
    expect(screen.getAllByTestId('menu-item').map((i) => i.textContent)).toEqual([
      expect.stringContaining('Tomatensuppe'),
    ]);
    await userEvent.type(screen.getByLabelText('Karte durchsuchen'), 'xyz');
    expect(screen.getByText('Nichts passt zu Ihrer Suche.')).toBeTruthy();
  });

  it('shows a picture beside the products that have one, and large on a tap', async () => {
    serve(200, MENU);
    render(<PublicMenuPage link={LINK} />, { wrapper: Brand });
    const button = await screen.findByRole('button', { name: 'Bild von Tomatensuppe vergrößern' });
    expect(screen.getAllByTestId('menu-picture')).toEqual([button]);
    const small = button.querySelector('img')!;
    expect(small.getAttribute('src')).toBe(`/api/v1/public/menu/${LINK}/images/soup-code`);
    expect(small.getAttribute('loading')).toBe('lazy');
    await userEvent.click(button);
    const dialog = screen.getByRole('dialog', { name: 'Tomatensuppe' });
    expect(within(dialog).getByRole('img', { name: 'Tomatensuppe' })).toBeTruthy();
    await userEvent.click(screen.getByTestId('menu-picture-large'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('leaves out a picture that fails to load, and works with an older api', async () => {
    serve(200, MENU);
    render(<PublicMenuPage link={LINK} />, { wrapper: Brand });
    fireEvent.error((await screen.findByTestId('menu-picture')).querySelector('img')!);
    expect(screen.queryByTestId('menu-picture')).toBeNull();
    expect(screen.getAllByTestId('menu-item')).toHaveLength(2);
    cleanup();
    serve(
      200,
      JSON.parse(JSON.stringify(MENU, (k, v: unknown) => (k === 'image' ? undefined : v))),
    );
    render(<PublicMenuPage link={LINK} />, { wrapper: Brand });
    expect(await screen.findAllByTestId('menu-item')).toHaveLength(2);
    expect(screen.queryByTestId('menu-picture')).toBeNull();
  });

  it('explains a link that no longer works', async () => {
    serve(404, { code: 'pos.menu_not_found', message: 'x' });
    render(<PublicMenuPage link={LINK} />, { wrapper: Brand });
    expect((await screen.findByTestId('menu-error')).textContent).toMatch(/menu link/);
  });
});

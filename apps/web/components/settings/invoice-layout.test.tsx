// @vitest-environment jsdom
import { type SystemRole, systemRolePermissions } from '@durby/shared';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invoiceLogoDataUrl } from '../../lib/pos/bill-logo';
import { mockState, resetMocks } from '../../test/mocks';
import { sessionFixture } from '../../test/session-fixture';
import { InvoiceLayout } from './invoice-layout';

vi.mock('../../app/providers', async () => (await import('../../test/mocks')).providersMock());
vi.mock('../../app/labels-provider', async () => (await import('../../test/mocks')).labelsMock());
vi.mock('../../lib/pos/bill-logo', () => ({ invoiceLogoDataUrl: vi.fn() }));

const OLD = 'data:image/jpeg;base64,/9j/AAAA';
const NEW = 'data:image/jpeg;base64,/9j/BBBB';

const signInAs = (role: SystemRole, activeFeatures = ['billing']) => {
  mockState.session = sessionFixture({
    activeFeatures,
    activePermissions: [...systemRolePermissions(role)],
  });
};
const writes = () =>
  mockState.store.apiFetch.mock.calls
    .filter(([, init]) => init?.method === 'PUT')
    .map(([path, init]) => [
      path.replace('/api/v1/settings/', ''),
      (JSON.parse(init!.body as string) as { value: unknown }).value,
    ]);

beforeEach(() => {
  resetMocks();
  mockState.store.apiFetch.mockImplementation((path: string, init?: RequestInit) => {
    const rest = { source: 'organization', dataBound: false };
    if (init?.method === 'PUT') {
      const { value } = JSON.parse(init.body as string) as { value: unknown };
      return Promise.resolve(
        Response.json({ key: path.replace('/api/v1/settings/', ''), value, ...rest }),
      );
    }
    return Promise.resolve(
      Response.json({
        data: [
          { key: 'billing.invoiceLogo', value: { image: OLD }, ...rest },
          { key: 'billing.invoiceFooter', value: { lines: ['Danke!'] }, ...rest },
        ],
      }),
    );
  });
});
afterEach(cleanup);

const text = () => screen.getByTestId<HTMLTextAreaElement>('invoice-text');
const preview = () => screen.getByTestId<HTMLImageElement>('invoice-logo-preview');
const upload = () =>
  userEvent.upload(
    screen.getByTestId('invoice-logo-input'),
    new File(['x'], 'logo.png', { type: 'image/png' }),
  );

describe('InvoiceLayout', () => {
  it('replaces the logo, edits the text and saves both', async () => {
    signInAs('owner');
    vi.mocked(invoiceLogoDataUrl).mockResolvedValue(NEW);
    render(<InvoiceLayout />);
    expect((await screen.findByTestId<HTMLTextAreaElement>('invoice-text')).value).toBe('Danke!');
    await upload();
    await waitFor(() => expect(preview().src).toBe(NEW));
    await userEvent.type(text(), '{enter}{enter} Bis bald ');
    await userEvent.click(screen.getByTestId('invoice-layout-save'));
    expect(await screen.findByText('Saved.')).toBeTruthy();
    expect(writes()).toEqual([
      ['billing.invoiceLogo', { image: NEW }],
      ['billing.invoiceFooter', { lines: ['Danke!', 'Bis bald'] }],
    ]);
  });

  it('removes both, and refuses too many lines and unreadable images', async () => {
    signInAs('owner');
    vi.mocked(invoiceLogoDataUrl).mockResolvedValue(null);
    render(<InvoiceLayout />);
    await screen.findByTestId('invoice-text');
    await upload();
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(preview().src).toBe(OLD);
    await userEvent.type(text(), '{enter}2{enter}3{enter}4{enter}5');
    await userEvent.click(screen.getByTestId('invoice-layout-save'));
    expect(screen.getByRole('alert').textContent).toBe('At most 4 lines of 120 characters each.');
    expect(writes()).toEqual([]);

    await userEvent.click(screen.getByTestId('invoice-logo-remove'));
    await userEvent.clear(text());
    await userEvent.click(screen.getByTestId('invoice-layout-save'));
    await screen.findByText('Saved.');
    expect(writes()).toEqual([
      ['billing.invoiceLogo', { image: null }],
      ['billing.invoiceFooter', { lines: [] }],
    ]);
  });

  it('is read-only without the permission to change settings', async () => {
    signInAs('owner');
    mockState.session!.activePermissions = ['platform.settings.read'];
    render(<InvoiceLayout />);
    expect((await screen.findByTestId<HTMLTextAreaElement>('invoice-text')).disabled).toBe(true);
    expect(screen.queryByTestId('invoice-layout-save')).toBeNull();
    expect(screen.queryByTestId('invoice-logo-remove')).toBeNull();
  });

  it('needs the billing feature', () => {
    signInAs('owner', []);
    const { container } = render(<InvoiceLayout />);
    expect(container.innerHTML).toBe('');
  });
});

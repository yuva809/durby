import { describe, expect, it } from 'vitest';
import { FakeFiskaly } from './fake-fiskaly';
import { SecretBox } from './secret-box';

describe('FakeFiskaly (ADR 0090): the SIGN DE lifecycle', () => {
  async function ready() {
    const fiskaly = new FakeFiskaly();
    const org = await fiskaly.createOrganization({ name: 'Bistro' });
    const keys = await fiskaly.createApiKey(org._id);
    const as = { apiKey: keys.key, apiSecret: keys.secret };
    const created = await fiskaly.createTss(as, 'tss-1');
    await fiskaly.setTssState(as, 'tss-1', 'UNINITIALIZED');
    await fiskaly.changeAdminPin(as, 'tss-1', created.admin_puk!, '123456');
    await fiskaly.adminLogin(as, 'tss-1', '123456');
    await fiskaly.setTssState(as, 'tss-1', 'INITIALIZED');
    await fiskaly.createClient(as, 'tss-1', 'client-1', 'Till 1');
    await fiskaly.adminLogout(as, 'tss-1');
    return { fiskaly, as };
  }

  it('signs a finished transaction, counts signatures, and answers a retry the same', async () => {
    const { fiskaly, as } = await ready();
    await fiskaly.putTransaction(as, 'tss-1', 'tx-1', 1, {
      state: 'ACTIVE',
      client_id: 'client-1',
    });
    const body = {
      state: 'FINISHED' as const,
      client_id: 'client-1',
      schema: {
        standard_v1: {
          receipt: {
            receipt_type: 'RECEIPT' as const,
            amounts_per_vat_rate: [{ vat_rate: 'NORMAL' as const, amount: '10.00' }],
            amounts_per_payment_type: [{ payment_type: 'CASH' as const, amount: '10.00' }],
          },
        },
      },
    };
    const done = await fiskaly.putTransaction(as, 'tss-1', 'tx-1', 2, body);
    expect(done).toMatchObject({ state: 'FINISHED', number: 1, signature: { counter: 1 } });
    expect(done.qr_code_data).toContain('Kassenbeleg-V1');
    expect(await fiskaly.putTransaction(as, 'tss-1', 'tx-1', 2, body)).toEqual(done);
    await expect(fiskaly.putTransaction(as, 'tss-1', 'tx-1', 3, body)).rejects.toMatchObject({
      status: 422,
    });
  });

  it('refuses work before initialization, unknown keys, and anything while down', async () => {
    const fiskaly = new FakeFiskaly();
    const org = await fiskaly.createOrganization({ name: 'X' });
    const keys = await fiskaly.createApiKey(org._id);
    const as = { apiKey: keys.key, apiSecret: keys.secret };
    await fiskaly.createTss(as, 'tss-2');
    await expect(fiskaly.setTssState(as, 'tss-2', 'INITIALIZED')).rejects.toMatchObject({
      status: 400,
    });
    await expect(
      fiskaly.createTss({ apiKey: keys.key, apiSecret: 'wrong' }, 'tss-3'),
    ).rejects.toMatchObject({ status: 401 });
    fiskaly.down = true;
    await expect(fiskaly.createTss(as, 'tss-4')).rejects.toMatchObject({ retryable: true });
  });
});

describe('SecretBox', () => {
  const key = 'a'.repeat(64);
  it('seals and opens; another key or a changed value fails', () => {
    const box = new SecretBox(key);
    const sealed = box.seal('s3cret-pin');
    expect(sealed).toMatch(/^v1\./);
    expect(sealed).not.toContain('s3cret');
    expect(box.open(sealed)).toBe('s3cret-pin');
    expect(() => new SecretBox('b'.repeat(64)).open(sealed)).toThrow();
    expect(() => box.open(sealed.slice(0, -2) + 'AA')).toThrow();
    expect(() => new SecretBox('short')).toThrow();
  });
});

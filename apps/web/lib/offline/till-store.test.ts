import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it } from 'vitest';
import { sessionFixture } from '../../test/session-fixture';
import { indexedDbTill, type TillDb } from './till-db';
import { staticFiles } from './till-shell';
import { OPEN_FOR_MS, ownerKey, TillStore } from './till-store';

const TAKES = ['pos.orders.read', 'pos.orders.take', 'pos.payments.take'];
const anna = sessionFixture({
  activePermissions: TAKES,
  activeFeatures: ['pos', 'catalog', 'inventory'],
  accessToken: 'secret-access',
});
const ANNA = ownerKey(anna.user.id, anna.activeOrganizationId!);
const ben = { ...anna, user: { ...anna.user, id: '0190a000-0000-7000-8000-000000000002' } };

let db: TillDb;
let now: number;
let till: TillStore;
beforeEach(() => {
  db = indexedDbTill(new IDBFactory());
  now = 1_800_000_000_000;
  till = new TillStore(db, () => now);
});

describe('TillStore', () => {
  it('opens with the menu after a restart, without secrets or other rights', async () => {
    await till.saveSession(anna, 0);
    await till.saveAnswer(ANNA, 'menu', { products: [] });
    const saved = await new TillStore(db, () => now).open(0);
    expect(saved?.answers).toEqual([['menu', { products: [] }]]);
    expect(saved?.me).toMatchObject({
      user: anna.user,
      activePermissions: ['pos.orders.read', 'pos.orders.take'],
      activeFeatures: ['pos', 'catalog'],
    });
    expect(JSON.stringify(await db.all())).not.toContain('secret-access');
  });

  it('keeps tables without their orders, and only the settings amounts need', async () => {
    await till.saveSession(anna, 0);
    await till.saveAnswer(ANNA, 'floor|x', [
      { id: 't', name: 'T1', order: { gross: '99.00' }, seatedAt: 'x', lastOrderAt: 'x' },
    ]);
    await till.saveAnswer(ANNA, 'table|t', { order: { gross: '99.00' } });
    await till.saveAnswer(ANNA, 'settings', [
      { key: 'currency', value: 'EUR' },
      { key: 'taxNumber', value: '1' },
    ]);
    expect(Object.fromEntries((await till.open(0))!.answers)).toEqual({
      'floor|x': [
        { id: 't', name: 'T1', order: null, seatedAt: null, lastOrderAt: null, unknown: true },
      ],
      settings: [{ key: 'currency', value: 'EUR' }],
    });
  });

  it('is good for 12 hours after the last confirmed sign-in, then deleted', async () => {
    await till.saveSession(anna, 0);
    now += OPEN_FOR_MS;
    expect(await till.open(0)).not.toBeNull();
    now += 1;
    expect(await till.open(0)).toBeNull();
    expect(await db.all()).toEqual([]);
  });

  it('does not trust a clock set back', async () => {
    await till.saveSession(anna, 0);
    now -= 3_600_000;
    expect(await till.open(0)).toBeNull();
  });

  it('is deleted on sign-out, and a late answer writes nothing', async () => {
    await till.saveSession(anna, 0);
    await till.clear();
    await till.saveAnswer(ANNA, 'menu', {});
    expect(await db.all()).toEqual([]);
  });

  it('belongs to one person, in one account slot', async () => {
    await till.saveSession(anna, 0);
    await till.saveAnswer(ANNA, 'menu', {});
    await till.saveSession(ben, 1);
    expect((await till.open(1))?.answers).toEqual([]);
    expect(await till.open(0)).toBeNull();
  });

  it('keeps nothing for someone who takes no orders or must change the password', async () => {
    for (const session of [
      { ...anna, activePermissions: ['pos.orders.read'] },
      { ...anna, activeFeatures: [] },
      { ...anna, passwordChangeRequired: true },
    ]) {
      await till.saveSession(anna, 0);
      await till.saveSession(session, 0);
      expect(await db.all()).toEqual([]);
    }
  });
});

it('finds the files a page loads', () => {
  expect(
    staticFiles(
      '<script src="/_next/static/chunks/a-1.js"></script><script>f.push("[\\"static/chunks/b.js\\",\\"/_next/static/chunks/a-1.js\\"]")</script><link href="/_next/static/css/c.css">',
    ),
  ).toEqual([
    '/_next/static/chunks/a-1.js',
    '/_next/static/chunks/b.js',
    '/_next/static/css/c.css',
  ]);
});

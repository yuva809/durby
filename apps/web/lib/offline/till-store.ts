import {
  type FloorTable,
  type MeResponse,
  meResponseSchema,
  type SettingsResponse,
} from '@durby/shared';
import { browserTillDb, type TillDb } from './till-db';

/**
 * Keeps what the till needs to open without a connection (docs/modules/pos.md → Offline orders, ADR 0099): who took
 * orders here last, and the menu, prices, tables and ticket printers they saw. Never orders, bills or sign-in secrets. Good for 12
 * hours after the api last confirmed the sign-in; deleted on sign-out and when someone else signs in.
 */

export const OPEN_FOR_MS = 12 * 3_600_000;
/** A device clock may be corrected a little; set back further, the age can't be trusted. */
const CLOCK_SLACK_MS = 5 * 60_000;

/** Without a connection nothing else of the app works, so nothing else is kept. */
const KEPT_PERMISSIONS = ['pos.orders.read', 'pos.orders.take'];
const KEPT_FEATURES = ['catalog', 'pos'];
const KEPT_SETTINGS = ['currency', 'locale'];

/** A floor table restored from the device: whether guests sit there isn't known. */
export type TillTable = FloorTable & { unknown?: true };

export interface SavedTill {
  me: MeResponse;
  answers: [key: string, value: unknown][];
}

export const ownerKey = (userId: string, organizationId: string): string =>
  `${userId}|${organizationId}`;

/** The part of a session the till opens with; null for someone who doesn't take orders. */
export function tillSession(me: MeResponse): Omit<MeResponse, 'passwordChangeRequired'> | null {
  if (
    !me.activeOrganizationId ||
    me.passwordChangeRequired ||
    !me.activeFeatures.includes('pos') ||
    !KEPT_PERMISSIONS.every((key) => me.activePermissions.includes(key))
  ) {
    return null;
  }
  return {
    user: { id: me.user.id, email: me.user.email, locale: me.user.locale },
    organizations: me.organizations.filter((o) => o.id === me.activeOrganizationId),
    activeOrganizationId: me.activeOrganizationId,
    activeRole: me.activeRole,
    activePermissions: KEPT_PERMISSIONS,
    activeFeatures: me.activeFeatures.filter((key) => KEPT_FEATURES.includes(key)),
  };
}

/** What of an answer is kept; undefined: nothing. */
function keep(key: string, value: unknown): unknown {
  const [kind] = key.split('|');
  switch (kind) {
    // ticketPrinting: the location's ticket printers, so this device prints tickets without a connection (ADR 0104).
    case 'menu':
    case 'prices':
    case 'plans':
    case 'locations':
    case 'ticketPrinting':
      return value;
    case 'floor':
      return (value as FloorTable[]).map((table): TillTable => ({
        ...table,
        order: null,
        seatedAt: null,
        lastOrderAt: null,
        unknown: true,
      }));
    case 'settings':
      return (value as SettingsResponse['data']).filter((s) => KEPT_SETTINGS.includes(s.key));
    default:
      return undefined;
  }
}

const SESSION = 'session';

export class TillStore {
  private tail: Promise<unknown> = Promise.resolve();
  /** What was written last, so a floor that polls doesn't write the same again. */
  private written = new Map<string, string>();

  constructor(
    private readonly db: TillDb,
    private readonly now: () => number = Date.now,
  ) {}

  /** The api just confirmed this sign-in. */
  saveSession(session: MeResponse, slot: number): Promise<void> {
    const me = tillSession(session);
    if (!me) return this.clear();
    const owner = ownerKey(me.user.id, me.activeOrganizationId!);
    return this.queue(async () => {
      if ((await this.db.all()).some((row) => row.owner !== owner)) {
        await this.db.clear();
        this.written.clear();
      }
      await this.db.put({ key: SESSION, owner, savedAt: this.now(), value: { slot, me } });
    });
  }

  saveAnswer(owner: string, key: string, value: unknown): Promise<void> {
    const kept = keep(key, value);
    if (kept === undefined) return Promise.resolve();
    const id = `${owner}|${key}`;
    const text = JSON.stringify(kept);
    return this.queue(async () => {
      if (this.written.get(id) === text) return;
      // After a sign-out nothing is written any more, however late the answer came.
      const session = (await this.db.all()).find((row) => row.key === SESSION);
      if (session?.owner !== owner) return;
      await this.db.put({ key, owner, savedAt: this.now(), value: kept });
      this.written.set(id, text);
    });
  }

  clear(): Promise<void> {
    return this.queue(async () => {
      this.written.clear();
      await this.db.clear();
    });
  }

  /** What was kept for the account in `slot`, or null when nothing is or it is too old. */
  async open(slot: number): Promise<SavedTill | null> {
    try {
      const rows = await this.db.all();
      const session = rows.find((row) => row.key === SESSION);
      if (!session) return null;
      const age = this.now() - session.savedAt;
      if (age > OPEN_FOR_MS || age < -CLOCK_SLACK_MS) {
        await this.clear();
        return null;
      }
      const value = session.value as { slot: number; me: unknown };
      const me = meResponseSchema.safeParse(value.me);
      if (!me.success || value.slot !== slot) return null;
      return {
        me: me.data,
        answers: rows
          .filter((row) => row.key !== SESSION && row.owner === session.owner)
          .map((row) => [row.key, row.value]),
      };
    } catch {
      return null;
    }
  }

  /** One after the other; a device that can't store just doesn't open offline. */
  private queue(run: () => Promise<void>): Promise<void> {
    const next = this.tail.then(run).catch(() => undefined);
    this.tail = next;
    return next;
  }
}

let shared: TillStore | null = null;

/** This browser's, or null where nothing can be kept. */
export function tillStore(): TillStore | null {
  if (shared) return shared;
  const db = browserTillDb();
  shared = db && new TillStore(db);
  return shared;
}

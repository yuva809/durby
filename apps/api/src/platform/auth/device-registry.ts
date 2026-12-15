import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Device } from '@durby/shared';
import { PinoLogger } from 'nestjs-pino';
import { auditActor, AuditService, snapshot } from '../audit';
import { PrismaService } from '../database';
import { ApiError } from '../http';
import { TENANT_PRISMA, TenantContext, type TenantPrismaClient } from '../tenancy';
import type { AuthContextValue } from './auth-context';
import { authErrors } from './auth-errors';
import { Clock } from './clock';
import { deviceKind } from './device-kind';
import { RefreshTokenStore } from './refresh-token.store';
import { RevocationService } from './revocation.service';
import { SecurityLog } from './security-log';
import { UserDirectory } from './user-directory';

/** Not used for this long: forgotten (data protection). */
export const DEVICE_KEPT_MS = 90 * 24 * 60 * 60 * 1000;
/** "Last seen" is written at most this often. */
export const DEVICE_SEEN_EVERY_MS = 5 * 60 * 1000;

const notFound = () => new ApiError(HttpStatus.NOT_FOUND, 'devices.not_found', 'Device not found.');

/**
 * The devices an organization's people sign in on (docs/platform/auth.md → Devices, ADR 0100). A device is a browser
 * with our device cookie; each organization has its own row of it and never learns of the others.
 */
@Injectable()
export class DeviceRegistry {
  constructor(
    private readonly raw: PrismaService,
    @Inject(TENANT_PRISMA) private readonly db: TenantPrismaClient,
    private readonly tenantContext: TenantContext,
    private readonly audit: AuditService,
    private readonly users: UserDirectory,
    private readonly refreshTokens: RefreshTokenStore,
    private readonly revocations: RevocationService,
    private readonly security: SecurityLog,
    private readonly clock: Clock,
    private readonly logger: PinoLogger,
  ) {}

  /** Records that `userId` (just authenticated) uses the device in `tenantId`. Never fails a sign-in. */
  async seen(
    tenantId: string,
    userId: string,
    keyHash: string,
    userAgent: string | undefined,
  ): Promise<void> {
    try {
      await this.tenantContext.run({ tenantId, userId }, () =>
        this.record(tenantId, userId, keyHash, userAgent),
      );
    } catch (error) {
      this.logger.warn({ err: error, organizationId: tenantId }, 'device not recorded');
    }
  }

  private async record(
    tenantId: string,
    userId: string,
    keyHash: string,
    userAgent: string | undefined,
  ): Promise<void> {
    const now = this.clock.now();
    const known = await this.db.device.findUnique({
      where: { tenantId_keyHash: { tenantId, keyHash } },
    });
    if (
      known?.lastUserId === userId &&
      now.getTime() - known.lastSeenAt.getTime() < DEVICE_SEEN_EVERY_MS
    ) {
      return;
    }
    const use = { ...deviceKind(userAgent), lastUserId: userId, lastSeenAt: now };
    if (known) {
      await this.db.device.updateMany({ where: { id: known.id }, data: use });
      return;
    }
    await this.db.$transaction(async (tx) => {
      const device = await tx.device.create({ data: { tenantId, keyHash, ...use } });
      await this.audit.record(tx, {
        action: 'platform.device.registered',
        actor: auditActor.user(userId),
        entityId: device.id,
        after: snapshot('device', device),
      });
      // A good moment to forget unused ones: no job has to visit every organization.
      await tx.device.deleteMany({ where: { lastSeenAt: { lt: this.keptSince(now) } } });
    });
  }

  async list(auth: Readonly<AuthContextValue>): Promise<Device[]> {
    const { tenantId } = this.tenantContext.require();
    const now = this.clock.now();
    const rows = await this.db.device.findMany({
      where: { lastSeenAt: { gte: this.keptSince(now) } },
      orderBy: [{ lastSeenAt: 'desc' }, { id: 'asc' }],
    });
    const [emails, own, live] = await Promise.all([
      this.users.emails([...new Set(rows.map((row) => row.lastUserId))]),
      this.raw.refreshToken.findFirst({
        where: { familyId: auth.sessionId, deviceKeyHash: { not: null } },
        select: { deviceKeyHash: true },
      }),
      this.raw.refreshToken.findMany({
        where: {
          deviceKeyHash: { in: rows.map((row) => row.keyHash) },
          organizationId: tenantId,
          usedAt: null,
          revokedAt: null,
          expiresAt: { gt: now },
        },
        select: { deviceKeyHash: true },
        distinct: ['deviceKeyHash'],
      }),
    ]);
    const signedIn = new Set(live.map((token) => token.deviceKeyHash));
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      browser: row.browser as Device['browser'],
      system: row.system as Device['system'],
      lastSeenAt: row.lastSeenAt.toISOString(),
      lastUser: emails.get(row.lastUserId) ?? null,
      signedIn: signedIn.has(row.keyHash),
      current: row.keyHash === own?.deviceKeyHash,
    }));
  }

  /** The same name again writes nothing. */
  async rename(id: string, name: string | null): Promise<void> {
    const { userId } = this.tenantContext.require();
    await this.db.$transaction(async (tx) => {
      const before = await tx.device.findUnique({ where: { id } });
      if (!before) throw notFound();
      if (before.name === name) return;
      const after = await tx.device.update({ where: { id }, data: { name } });
      await this.audit.record(tx, {
        action: 'platform.device.renamed',
        actor: auditActor.user(userId),
        entityId: id,
        before: snapshot('device', before),
        after: snapshot('device', after),
      });
    });
  }

  /**
   * Ends every sign-in of the device that was ever active in this organization: switching to another organization
   * must not keep one alive. Doing it again is harmless.
   */
  async signOut(id: string): Promise<void> {
    const { tenantId, userId } = this.tenantContext.require();
    const device = await this.db.device.findUnique({ where: { id } });
    if (!device) throw notFound();
    const families = await this.raw.refreshToken.findMany({
      where: {
        deviceKeyHash: device.keyHash,
        organizationId: tenantId,
        familyExpiresAt: { gt: this.clock.now() },
      },
      select: { familyId: true, userId: true },
      distinct: ['familyId'],
    });
    // First, so a device that just got its last token doesn't outlive a failure further down.
    await this.db.$transaction((tx) =>
      this.audit.record(tx, {
        action: 'platform.device.signed_out',
        actor: auditActor.user(userId),
        entityId: id,
        after: snapshot('device', device),
      }),
    );
    for (const family of families) {
      await this.refreshTokens.revokeFamily(family.familyId, 'device_signed_out');
      // Again: a renewal running meanwhile may have issued a token the first pass couldn't see.
      await this.refreshTokens.revokeFamily(family.familyId, 'device_signed_out');
      try {
        await this.revocations.revokeSession(family.familyId);
      } catch {
        throw authErrors.unavailable();
      }
      this.security.event('auth.device.signed_out', {
        userId: family.userId,
        sessionId: family.familyId,
      });
    }
  }

  private keptSince(now: Date): Date {
    return new Date(now.getTime() - DEVICE_KEPT_MS);
  }
}

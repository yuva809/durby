import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Receipt, ReceiptLink } from '@durby/shared';
import { auditActor, AuditService, snapshot } from '../../platform/audit';
import { AuthRateLimits, Clock, generateToken, hashToken } from '../../platform/auth';
import { ApiError } from '../../platform/http';
import { AccessService } from '../../platform/rbac';
import { TENANT_PRISMA, TenantContext, type TenantPrismaClient } from '../../platform/tenancy';
import { CheckoutService, checkoutErrors } from './checkout.service';

/** How long a digital receipt link works. */
export const RECEIPT_LINK_DAYS = 90;
const ANONYMOUS = '00000000-0000-0000-0000-000000000000';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SECRET = /^[A-Za-z0-9_-]{43}$/;

const linkNotFound = () =>
  new ApiError(HttpStatus.NOT_FOUND, 'fiscal.receipt_link_not_found', 'Receipt link not found.');

/**
 * Digital receipt (ADR 0093): the counter makes a link (shown as a QR code), the guest opens the receipt without
 * logging in. The token is `<organizationId>.<secret>`; only the secret's hash is stored.
 */
@Injectable()
export class ReceiptLinkService {
  constructor(
    @Inject(TENANT_PRISMA) private readonly db: TenantPrismaClient,
    private readonly tenantContext: TenantContext,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly limits: AuthRateLimits,
    private readonly clock: Clock,
    private readonly checkout: CheckoutService,
  ) {}

  async create(receiptId: string): Promise<ReceiptLink> {
    const { tenantId, userId } = this.tenantContext.require();
    const receipt = await this.db.posReceipt.findUnique({
      where: { id: receiptId },
      select: { id: true, locationId: true, number: true },
    });
    if (!receipt) throw checkoutErrors.receiptNotFound();
    await this.access.assert('pos.bills.print', { locationId: receipt.locationId });
    const secret = generateToken();
    const expiresAt = new Date(this.clock.now().getTime() + RECEIPT_LINK_DAYS * 86_400_000);
    await this.db.$transaction(async (tx) => {
      await tx.posReceiptLink.create({
        data: {
          tenantId,
          receiptId,
          tokenHash: hashToken(secret),
          expiresAt,
          createdByUserId: userId,
        },
      });
      await this.audit.record(tx, {
        action: 'pos.receipt.link_created',
        actor: auditActor.user(userId),
        entityId: receiptId,
        after: snapshot('pos_receipt', {
          id: receiptId,
          number: receipt.number,
          expiresAt: expiresAt.toISOString(),
        }),
      });
    });
    return { token: `${tenantId}.${secret}`, expiresAt: expiresAt.toISOString() };
  }

  async view(token: string, ip: string): Promise<Receipt> {
    await this.limits.enforce([this.limits.rules.publicReceiptIp, ip]);
    const dot = token.indexOf('.');
    const organizationId = dot < 0 ? '' : token.slice(0, dot);
    const secret = dot < 0 ? '' : token.slice(dot + 1);
    if (!UUID.test(organizationId) || !SECRET.test(secret)) throw linkNotFound();
    return this.tenantContext.run(
      { tenantId: organizationId.toLowerCase(), userId: ANONYMOUS },
      async () => {
        const link = await this.db.posReceiptLink.findUnique({
          where: { tokenHash: hashToken(secret) },
          select: { receiptId: true, expiresAt: true },
        });
        if (!link || link.expiresAt <= this.clock.now()) throw linkNotFound();
        return this.checkout.read(this.db, link.receiptId);
      },
    );
  }
}

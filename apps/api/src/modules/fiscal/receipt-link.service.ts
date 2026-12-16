import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { DEFAULT_LOCALE, isLocale } from '@durby/i18n';
import type {
  AuditAction,
  EmailReceiptRequest,
  EmailReceiptResponse,
  Receipt,
  ReceiptLink,
} from '@durby/shared';
import { auditActor, AuditService, snapshot } from '../../platform/audit';
import {
  AuthRateLimits,
  Clock,
  generateToken,
  hashToken,
  inviteLinkBase,
} from '../../platform/auth';
import { APP_CONFIG, type AppConfig } from '../../platform/config';
import { SettingsService } from '../../platform/config/settings';
import { ApiError } from '../../platform/http';
import { LabelService } from '../../platform/labels';
import { MailDispatcher, MAILER, type Mailer } from '../../platform/mail';
import { AccessService } from '../../platform/rbac';
import {
  PLATFORM_PRISMA,
  type PlatformPrismaClient,
  TENANT_PRISMA,
  TenantContext,
  type TenantPrismaClient,
} from '../../platform/tenancy';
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
  private readonly logger = new Logger(ReceiptLinkService.name);

  constructor(
    @Inject(TENANT_PRISMA) private readonly db: TenantPrismaClient,
    private readonly tenantContext: TenantContext,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly limits: AuthRateLimits,
    private readonly clock: Clock,
    private readonly checkout: CheckoutService,
    @Inject(PLATFORM_PRISMA) private readonly platform: PlatformPrismaClient,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(MAILER) private readonly mailer: Mailer,
    private readonly dispatcher: MailDispatcher,
    private readonly labels: LabelService,
    private readonly settings: SettingsService,
  ) {}

  create(receiptId: string): Promise<ReceiptLink> {
    return this.newLink(receiptId, 'pos.receipt.link_created');
  }

  /**
   * Emails a new link to the guest. The address is used for this mail only: not stored, not audited, not logged.
   * A failed or slow send does not fail the request; the counter can send again.
   */
  async email(receiptId: string, body: EmailReceiptRequest): Promise<EmailReceiptResponse> {
    const { userId } = this.tenantContext.require();
    await this.limits.enforce([this.limits.rules.receiptMailUser, userId]);
    const link = await this.newLink(receiptId, 'pos.receipt.emailed');
    const receipt = await this.checkout.read(this.db, receiptId);
    const lang = body.locale && isLocale(body.locale) ? body.locale : DEFAULT_LOCALE;
    const t = await this.labels.translator(lang);
    const currency = await this.settings.get('currency', { locationId: receipt.locationId });
    const branches = await this.db.location.count({
      where: { archivedAt: null, isWarehouseSite: false },
    });
    const params = {
      restaurant:
        branches > 1 ? `${receipt.operatorName} (${receipt.locationName})` : receipt.operatorName,
      number: receipt.number,
      when: new Intl.DateTimeFormat(lang, {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: receipt.timeZone,
      }).format(new Date(receipt.createdAt)),
      total: new Intl.NumberFormat(lang, { style: 'currency', currency }).format(
        Number(receipt.gross),
      ),
      link: `${await this.linkBase()}/r#${encodeURIComponent(link.token)}`,
      until: new Intl.DateTimeFormat(lang, {
        dateStyle: 'medium',
        timeZone: receipt.timeZone,
      }).format(new Date(link.expiresAt)),
    };
    const outcome = await this.dispatcher.dispatch('pos.receipt_mail_failed', async () => {
      const { messageId } = await this.mailer.send({
        to: body.email,
        subject: t('fiscal.email.receipt.subject', params),
        text: t('fiscal.email.receipt.body', params),
      });
      this.logger.log({ template: 'fiscal.receipt', messageId }, 'receipt mail sent');
    });
    return { outcome, expiresAt: link.expiresAt };
  }

  private async newLink(
    receiptId: string,
    action: Extract<AuditAction, 'pos.receipt.link_created' | 'pos.receipt.emailed'>,
  ): Promise<ReceiptLink> {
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
        action,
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

  /** The organization's partner domain when the web runs there, else WEB_BASE_URL (as booking mails). */
  private async linkBase(): Promise<string> {
    const { tenantId } = this.tenantContext.require();
    const { partnerId } = await this.platform.organization.findUniqueOrThrow({
      where: { id: tenantId },
      select: { partnerId: true },
    });
    const domains = await this.platform.partnerDomain.findMany({
      where: { partnerId },
      select: { hostname: true },
    });
    return inviteLinkBase(
      this.config.WEB_ORIGINS,
      this.config.WEB_BASE_URL,
      domains.map((d) => d.hostname),
    ).replace(/\/$/, '');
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

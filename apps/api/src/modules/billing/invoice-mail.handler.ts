import { Inject, Injectable, Logger } from '@nestjs/common';
import { DEFAULT_LOCALE, isLocale } from '@durby/i18n';
import type { EventPayload } from '@durby/shared';
import { LabelService } from '../../platform/labels';
import { MAILER, type Mailer } from '../../platform/mail';
import { OnEvent, type OutboxEvent } from '../../platform/outbox';
import type { TenantTransactionClient } from '../../platform/tenancy';
import type { InvoiceSeller } from './invoice-pdf';
import { pdfName, xmlName } from './invoices.service';

/** Sends an invoice or credit note by email with its PDF (and XRechnung) (docs/modules/billing.md → Email). A failure is retried. */
@Injectable()
export class InvoiceMailHandler {
  private readonly logger = new Logger(InvoiceMailHandler.name);

  constructor(
    @Inject(MAILER) private readonly mailer: Mailer,
    private readonly labels: LabelService,
  ) {}

  @OnEvent('billing.invoice.send_requested', { handler: 'billing.sendInvoice' })
  async send(event: OutboxEvent, tx: TenantTransactionClient): Promise<void> {
    const { sendId } = event.payload as EventPayload<'billing.invoice.send_requested'>;
    const send = await tx.billingInvoiceSend.findUnique({
      where: { id: sendId },
      select: {
        email: true,
        sentAt: true,
        invoice: {
          select: {
            kind: true,
            number: true,
            language: true,
            seller: true,
            file: { select: { data: true, xml: true } },
          },
        },
      },
    });
    // Redelivered after it was sent.
    if (!send || send.sentAt !== null || !send.invoice.file) return;
    const { kind, language, seller, file } = send.invoice;
    const number = send.invoice.number!;
    const t = await this.labels.translator(isLocale(language) ? language : DEFAULT_LOCALE);
    const params = { number, seller: (seller as unknown as InvoiceSeller).legalName };
    const template = kind === 'invoice' ? 'invoice' : 'creditNote';
    const { messageId } = await this.mailer.send({
      to: send.email,
      subject: t(`billing.email.${template}.subject`, params),
      text: t(`billing.email.${template}.body`, params),
      attachments: [
        {
          filename: pdfName(number),
          content: Buffer.from(file.data),
          contentType: 'application/pdf',
        },
        // The XRechnung, for public bodies.
        ...(file.xml
          ? [
              {
                filename: xmlName(number),
                content: Buffer.from(file.xml),
                contentType: 'application/xml',
              },
            ]
          : []),
      ],
    });
    await tx.billingInvoiceSend.update({ where: { id: sendId }, data: { sentAt: new Date() } });
    this.logger.log({ template: `billing.${template}`, messageId }, 'invoice mail sent');
  }
}

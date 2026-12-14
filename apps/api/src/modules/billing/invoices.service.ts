import { Inject, Injectable } from '@nestjs/common';
import Decimal from 'decimal.js';
import {
  addDays,
  type CreateCreditNoteRequest,
  type CreditableLine,
  type EinvoiceFormat,
  type Invoice,
  type InvoiceLanguage,
  type InvoiceListResponse,
  type InvoiceState,
  type InvoiceSummary,
  type InvoiceUnit,
  type InvoiceVat,
  type ListInvoicesQuery,
  missingBusinessDetails,
  missingEinvoiceDetails,
  owedOf,
  paymentState,
  type RecordPaymentRequest,
  type ReversePaymentRequest,
  type SaveInvoiceRequest,
  sumCredit,
  sumInvoice,
  zonedParts,
} from '@durby/shared';
import { auditActor, AuditService, snapshot } from '../../platform/audit';
import { Clock } from '../../platform/auth';
import { EntitlementService } from '../../platform/config/entitlements';
import { SettingsService } from '../../platform/config/settings';
import { IdempotencyService } from '../../platform/idempotency';
import { LabelService } from '../../platform/labels';
import { NumberingService } from '../../platform/numbering';
import { BusinessProfileService } from '../../platform/organization';
import { OutboxService } from '../../platform/outbox';
import {
  TENANT_PRISMA,
  TenantContext,
  type TenantPrismaClient,
  type TenantTransactionClient as Tx,
} from '../../platform/tenancy';
import { billingErrors } from './billing-errors';
import { einvoiceXml } from './einvoice-xml';
import {
  type InvoiceBuyer,
  type InvoiceDocument,
  invoicePdf,
  type InvoiceSeller,
} from './invoice-pdf';

const SUMMARY = {
  id: true,
  kind: true,
  status: true,
  number: true,
  issueDate: true,
  dueDate: true,
  currency: true,
  gross: true,
  creditedGross: true,
  paidGross: true,
  owedGross: true,
  buyer: true,
  customer: { select: { id: true, name: true, email: true } },
} as const;

const DETAIL = {
  ...SUMMARY,
  language: true,
  serviceFrom: true,
  serviceTo: true,
  note: true,
  smallBusiness: true,
  net: true,
  vat: true,
  vatBreakdown: true,
  seller: true,
  customerId: true,
  lines: {
    orderBy: { position: 'asc' },
    select: {
      id: true,
      position: true,
      description: true,
      quantity: true,
      unit: true,
      unitPrice: true,
      taxRate: true,
      net: true,
      correctedBy: { select: { quantity: true, net: true } },
    },
  },
  corrects: { select: { id: true, number: true } },
  corrections: {
    orderBy: { id: 'asc' },
    select: { id: true, number: true, issueDate: true, gross: true, vatBreakdown: true },
  },
  sends: { orderBy: { id: 'asc' }, select: { email: true, createdAt: true, sentAt: true } },
  payments: {
    where: { reversesId: null },
    orderBy: { id: 'asc' },
    select: {
      id: true,
      amount: true,
      paidOn: true,
      note: true,
      createdAt: true,
      reversedBy: { select: { createdAt: true, note: true } },
    },
  },
} as const;

type Row = NonNullable<Awaited<ReturnType<typeof find>>>;
const find = (tx: Tx, id: string) =>
  tx.billingInvoice.findUnique({ where: { id }, select: DETAIL });

type SummaryRow = Pick<Row, keyof typeof SUMMARY>;

/**
 * Invoices and credit notes (docs/modules/billing.md → Invoices, ADR 0102). A draft can be changed; issuing gives it
 * its number, copies of seller and buyer and its PDF, and from then on the database refuses any change. Corrections
 * are credit notes.
 */
@Injectable()
export class InvoicesService {
  constructor(
    @Inject(TENANT_PRISMA) private readonly db: TenantPrismaClient,
    private readonly tenantContext: TenantContext,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
    private readonly numbering: NumberingService,
    private readonly settings: SettingsService,
    private readonly labels: LabelService,
    private readonly profiles: BusinessProfileService,
    private readonly outbox: OutboxService,
    private readonly clock: Clock,
    private readonly entitlements: EntitlementService,
  ) {}

  /** Newest first. */
  async list(query: ListInvoicesQuery): Promise<InvoiceListResponse> {
    const cancelled = {
      kind: 'invoice' as const,
      status: 'issued' as const,
      gross: { gt: 0, equals: this.db.billingInvoice.fields.creditedGross },
    };
    const state =
      query.state === undefined
        ? {}
        : query.state === 'draft'
          ? { status: 'draft' as const }
          : query.state === 'cancelled'
            ? cancelled
            : { status: 'issued' as const, NOT: cancelled };
    const today = await this.today();
    const owed = { owedGross: { gt: 0 } };
    const notDue = { OR: [{ dueDate: null }, { dueDate: { gte: dateOf(today) } }] };
    const payment =
      query.payment === undefined
        ? {}
        : {
            kind: 'invoice' as const,
            status: 'issued' as const,
            NOT: cancelled,
            ...(query.payment === 'paid'
              ? { owedGross: 0 }
              : query.payment === 'overdue'
                ? { ...owed, dueDate: { lt: dateOf(today) } }
                : { ...owed, ...notDue, paidGross: query.payment === 'open' ? 0 : { gt: 0 } }),
          };
    const contains = { contains: query.search, mode: 'insensitive' as const };
    const rows = await this.db.billingInvoice.findMany({
      where: {
        AND: [state, payment],
        ...(query.search && { OR: [{ number: contains }, { customer: { name: contains } }] }),
      },
      select: SUMMARY,
      orderBy: { id: 'desc' },
      take: query.limit + 1,
      ...(query.cursor && { cursor: { id: query.cursor }, skip: 1 }),
    });
    const page = rows.slice(0, query.limit);
    return {
      data: page.map((row) => summary(row, today)),
      nextCursor: rows.length > page.length ? page[page.length - 1]!.id : null,
    };
  }

  get(id: string): Promise<Invoice> {
    return this.db.$transaction(async (tx) => this.view(tx, await required(tx, id)));
  }

  async pdf(id: string): Promise<{ name: string; data: Uint8Array }> {
    const file = await this.db.billingInvoiceFile.findFirst({
      where: { invoiceId: id },
      select: { data: true, invoice: { select: { number: true } } },
    });
    if (!file) throw billingErrors.invoiceNotFound();
    return { name: pdfName(file.invoice.number!), data: file.data };
  }

  /** The XRechnung; only of invoices made for a customer who wants one. */
  async xml(id: string): Promise<{ name: string; data: Uint8Array }> {
    const file = await this.db.billingInvoiceFile.findFirst({
      where: { invoiceId: id, xml: { not: null } },
      select: { xml: true, invoice: { select: { number: true } } },
    });
    if (!file) throw billingErrors.invoiceNotFound();
    return { name: xmlName(file.invoice.number!), data: file.xml! };
  }

  create(body: SaveInvoiceRequest): Promise<Invoice> {
    const { tenantId, userId } = this.tenantContext.require();
    return this.db.$transaction(async (tx) => {
      const { id } = await tx.billingInvoice.create({
        data: {
          tenantId,
          createdByUserId: userId,
          currency: await this.settings.get('currency', {}, tx),
          ...(await this.draft(tx, body)),
        },
        select: { id: true },
      });
      await this.writeLines(tx, id, body);
      const row = await required(tx, id);
      await this.record(tx, 'billing.invoice.created', row);
      const response = await this.view(tx, row);
      await this.idempotency.completeInTransaction(tx, response);
      return response;
    });
  }

  update(id: string, body: SaveInvoiceRequest): Promise<Invoice> {
    return this.db.$transaction(async (tx) => {
      const before = await lockedDraft(tx, id);
      await tx.billingInvoice.update({ where: { id }, data: await this.draft(tx, body, before) });
      await tx.billingInvoiceLine.deleteMany({ where: { invoiceId: id } });
      await this.writeLines(tx, id, body);
      const row = await required(tx, id);
      await this.record(tx, 'billing.invoice.updated', row, before);
      return this.view(tx, row);
    });
  }

  remove(id: string): Promise<void> {
    return this.db.$transaction(async (tx) => {
      const before = await lockedDraft(tx, id);
      await tx.billingInvoice.delete({ where: { id } });
      await this.record(tx, 'billing.invoice.deleted', null, before);
    });
  }

  /** Gives a draft its number and PDF and locks it for good. */
  async issue(id: string): Promise<Invoice> {
    const translators = await this.translators();
    const { tenantId } = this.tenantContext.require();
    return this.db.$transaction(async (tx) => {
      const before = await lockedDraft(tx, id);
      const profile = await this.profiles.get(tx);
      const customer = await tx.billingCustomer.findUniqueOrThrow({
        where: { id: before.customerId },
      });
      const einvoice = await this.entitlements.isEnabled('billing.einvoice', tx);
      const format = customer.einvoiceFormat as EinvoiceFormat;
      const missing = [
        ...(missingBusinessDetails(profile).length > 0 ? ['businessDetails'] : []),
        ...(before.serviceFrom === null ? ['serviceDate'] : []),
        ...(before.lines.length === 0 ? ['lines'] : []),
        ...(einvoice
          ? missingEinvoiceDetails({
              format,
              smallBusiness: profile.smallBusiness,
              seller: profile,
              customer,
              taxRates: before.lines.map((line) => line.taxRate.toFixed(2)),
              note: before.note,
            })
          : []),
      ];
      if (missing.length > 0) throw billingErrors.invoiceIncomplete(missing);

      // §19 UStG as it is today, not when the draft was written.
      const { smallBusiness, ...seller } = profile;
      if (smallBusiness)
        await tx.billingInvoiceLine.updateMany({ where: { invoiceId: id }, data: { taxRate: 0 } });
      const sums = sumInvoice(
        before.lines.map((line) => ({
          quantity: line.quantity.toString(),
          unitPrice: line.unitPrice.toString(),
          taxRate: smallBusiness ? '0.00' : line.taxRate.toFixed(2),
        })),
      );
      const buyer: InvoiceBuyer = {
        number: customer.number,
        name: customer.name,
        contact: customer.contact,
        street: customer.street,
        postalCode: customer.postalCode,
        city: customer.city,
        country: customer.country,
        vatId: customer.vatId,
        buyerReference: customer.buyerReference,
        email: customer.email,
        // Only when it is an e-invoice: what was made, for good.
        ...(einvoice && { einvoiceFormat: format }),
      };
      const today = await this.today(tx);
      const { number } = await this.numbering.next('billing.invoice', tx);
      await tx.billingInvoice.update({
        where: { id },
        data: {
          status: 'issued',
          number,
          issueDate: dateOf(today),
          dueDate: dateOf(addDays(today, customer.paymentDays)),
          smallBusiness,
          net: sums.net,
          vat: sums.vat,
          gross: sums.gross,
          vatBreakdown: json(sums.byRate),
          seller: json(seller),
          buyer: json(buyer),
        },
      });
      const row = await required(tx, id);
      await this.writePdf(tx, tenantId, row, null, translators);
      await this.record(tx, 'billing.invoice.issued', row, before);
      const response = await this.view(tx, row);
      await this.idempotency.completeInTransaction(tx, response);
      return response;
    });
  }

  /** Corrects an issued invoice, all of it or some lines, never more than is left. Issued at once. */
  async credit(id: string, body: CreateCreditNoteRequest): Promise<Invoice> {
    const translators = await this.translators();
    const { tenantId, userId } = this.tenantContext.require();
    return this.db.$transaction(async (tx) => {
      const invoice = await locked(tx, id);
      const einvoice = await this.entitlements.isEnabled('billing.einvoice', tx);
      if (invoice.kind !== 'invoice' || invoice.status !== 'issued')
        throw billingErrors.invoiceNotIssued();
      const creditedVat = new Map<string, string>();
      for (const { vatBreakdown } of invoice.corrections)
        for (const r of vatBreakdown as unknown as InvoiceVat[])
          creditedVat.set(
            r.taxRate,
            new Decimal(creditedVat.get(r.taxRate) ?? 0).plus(r.vat).toFixed(2),
          );
      const sums = sumCredit(
        {
          lines: invoice.lines.map(creditable),
          byRate: invoice.vatBreakdown as unknown as InvoiceVat[],
        },
        creditedVat,
        body.lines && new Map(body.lines.map((l) => [l.lineId, l.quantity])),
      );
      if (!sums) throw billingErrors.creditExceeds();

      const { id: noteId } = await tx.billingInvoice.create({
        data: {
          tenantId,
          kind: 'credit_note',
          correctsId: id,
          customerId: invoice.customerId,
          language: invoice.language,
          currency: invoice.currency,
          serviceFrom: invoice.serviceFrom,
          serviceTo: invoice.serviceTo,
          note: body.reason,
          smallBusiness: invoice.smallBusiness,
          net: sums.net,
          vat: sums.vat,
          gross: sums.gross,
          vatBreakdown: json(sums.byRate),
          createdByUserId: userId,
        },
        select: { id: true },
      });
      await tx.billingInvoiceLine.createMany({
        data: sums.lines.map(({ lineId, quantity, net }, i) => {
          const line = invoice.lines.find((l) => l.id === lineId)!;
          return {
            tenantId,
            invoiceId: noteId,
            correctsLineId: lineId,
            position: i + 1,
            description: line.description,
            quantity,
            unit: line.unit,
            unitPrice: line.unitPrice,
            taxRate: line.taxRate,
            net,
          };
        }),
      });
      await tx.billingInvoice.update({
        where: { id },
        data: { creditedGross: invoice.creditedGross.plus(sums.gross) },
      });
      const today = await this.today(tx);
      const { number } = await this.numbering.next('billing.creditNote', tx);
      await tx.billingInvoice.update({
        where: { id: noteId },
        data: {
          status: 'issued',
          number,
          issueDate: dateOf(today),
          // Both sides as on the invoice it corrects; an e-invoice in its format when it is one now.
          seller: json(invoice.seller),
          buyer: json(creditBuyer(invoice.buyer as unknown as InvoiceBuyer, einvoice)),
        },
      });
      const row = await required(tx, noteId);
      await this.writePdf(tx, tenantId, row, invoice, translators);
      await this.record(tx, 'billing.credit_note.issued', row);
      const response = await this.view(tx, row);
      await this.idempotency.completeInTransaction(tx, response);
      return response;
    });
  }

  /** Queues the email with the PDF; the worker sends it. */
  send(id: string, email: string): Promise<Invoice> {
    const { tenantId, userId } = this.tenantContext.require();
    return this.db.$transaction(async (tx) => {
      const invoice = await required(tx, id);
      if (invoice.status !== 'issued') throw billingErrors.invoiceNotIssued();
      const { id: sendId } = await tx.billingInvoiceSend.create({
        data: { tenantId, invoiceId: id, email, requestedByUserId: userId },
        select: { id: true },
      });
      await this.outbox.add(tx, { type: 'billing.invoice.send_requested', payload: { sendId } });
      await this.record(tx, 'billing.invoice.sent', invoice);
      const response = await this.view(tx, await required(tx, id));
      await this.idempotency.completeInTransaction(tx, response);
      return response;
    });
  }

  /** Money received for an issued invoice; never more than is owed. */
  recordPayment(id: string, body: RecordPaymentRequest): Promise<Invoice> {
    const { tenantId, userId } = this.tenantContext.require();
    return this.db.$transaction(async (tx) => {
      const before = await locked(tx, id);
      if (before.kind !== 'invoice' || before.status !== 'issued')
        throw billingErrors.invoiceNotPayable();
      const amount = new Decimal(body.amount);
      if (amount.gt(owedOf(before.gross, before.creditedGross, before.paidGross)))
        throw billingErrors.paymentTooLarge();
      await tx.billingInvoicePayment.create({
        data: {
          tenantId,
          invoiceId: id,
          amount: amount.toFixed(2),
          paidOn: dateOf(body.paidOn),
          note: body.note,
          createdByUserId: userId,
        },
      });
      await tx.billingInvoice.update({
        where: { id },
        data: { paidGross: before.paidGross.plus(amount).toFixed(2) },
      });
      const row = await required(tx, id);
      await this.record(tx, 'billing.invoice.payment_recorded', row, before);
      const response = await this.view(tx, row);
      await this.idempotency.completeInTransaction(tx, response);
      return response;
    });
  }

  /** Undoes a payment entered by mistake with a reversing entry; both stay. */
  reversePayment(id: string, paymentId: string, body: ReversePaymentRequest): Promise<Invoice> {
    const { tenantId, userId } = this.tenantContext.require();
    return this.db.$transaction(async (tx) => {
      const before = await locked(tx, id);
      const payment = before.payments.find((p) => p.id === paymentId);
      if (!payment) throw billingErrors.paymentNotFound();
      if (payment.reversedBy.length > 0) throw billingErrors.paymentReversed();
      // The unique (tenant_id, reverses_id) index is the backstop against a second reversal.
      await tx.billingInvoicePayment.create({
        data: {
          tenantId,
          invoiceId: id,
          amount: payment.amount.negated().toFixed(2),
          paidOn: dateOf(await this.today(tx)),
          note: body.reason,
          reversesId: paymentId,
          createdByUserId: userId,
        },
      });
      await tx.billingInvoice.update({
        where: { id },
        data: { paidGross: before.paidGross.minus(payment.amount).toFixed(2) },
      });
      const row = await required(tx, id);
      await this.record(tx, 'billing.invoice.payment_reversed', row, before);
      const response = await this.view(tx, row);
      await this.idempotency.completeInTransaction(tx, response);
      return response;
    });
  }

  /** What the routes answer, with the payment state as of today. */
  private async view(tx: Tx, row: Row): Promise<Invoice> {
    return detail(row, await this.today(tx));
  }

  /** A draft's columns; an archived customer is only kept, not newly chosen. */
  private async draft(tx: Tx, body: SaveInvoiceRequest, before?: Row) {
    const customer = await tx.billingCustomer.findUnique({
      where: { id: body.customerId },
      select: { archivedAt: true },
    });
    if (!customer || (customer.archivedAt !== null && before?.customerId !== body.customerId))
      throw billingErrors.customerNotFound();
    const { smallBusiness } = await this.profiles.get(tx);
    const sums = sumInvoice(
      body.lines.map((line) => (smallBusiness ? { ...line, taxRate: '0.00' } : line)),
    );
    return {
      customerId: body.customerId,
      language: body.language,
      serviceFrom: dateOf(body.serviceFrom),
      serviceTo: dateOf(body.serviceTo),
      note: body.note,
      smallBusiness,
      net: sums.net,
      vat: sums.vat,
      gross: sums.gross,
      vatBreakdown: json(sums.byRate),
    };
  }

  private async writeLines(tx: Tx, invoiceId: string, body: SaveInvoiceRequest): Promise<void> {
    const { tenantId } = this.tenantContext.require();
    const { lineNets } = sumInvoice(body.lines);
    await tx.billingInvoiceLine.createMany({
      data: body.lines.map((line, i) => ({
        tenantId,
        invoiceId,
        position: i + 1,
        ...line,
        net: lineNets[i]!,
      })),
    });
  }

  private async writePdf(
    tx: Tx,
    tenantId: string,
    row: Row,
    corrected: Row | null,
    translators: Awaited<ReturnType<InvoicesService['translators']>>,
  ): Promise<void> {
    const language = row.language as InvoiceLanguage;
    const document: InvoiceDocument = {
      kind: row.kind,
      number: row.number!,
      language,
      currency: row.currency,
      issueDate: dayOf(row.issueDate)!,
      dueDate: dayOf(row.dueDate),
      serviceFrom: dayOf(row.serviceFrom)!,
      serviceTo: dayOf(row.serviceTo),
      note: row.note,
      smallBusiness: row.smallBusiness,
      seller: row.seller as unknown as InvoiceSeller,
      buyer: row.buyer as unknown as InvoiceBuyer,
      corrects: corrected && {
        number: corrected.number!,
        issueDate: dayOf(corrected.issueDate)!,
      },
      lines: row.lines.map((line) => ({
        description: line.description,
        quantity: line.quantity.toString(),
        unit: line.unit as InvoiceUnit,
        unitPrice: line.unitPrice.toFixed(2),
        taxRate: line.taxRate.toFixed(2),
        net: line.net.toFixed(2),
      })),
      byRate: row.vatBreakdown as unknown as InvoiceVat[],
      net: row.net.toFixed(2),
      vat: row.vat.toFixed(2),
      gross: row.gross.toFixed(2),
    };
    const t = translators[language];
    // An e-invoice when the buyer snapshot says in which format (ADR 0103).
    const format = document.buyer.einvoiceFormat;
    const texts = {
      exempt: t('billing.einvoice.exempt'),
      smallBusiness: t('billing.pdf.smallBusiness'),
    };
    const facturX = format && einvoiceXml(document, 'en16931', texts);
    const xml = format === 'xrechnung' ? einvoiceXml(document, 'xrechnung', texts) : null;
    const data = new Uint8Array(await invoicePdf(document, t, facturX));
    await tx.billingInvoiceFile.create({
      data: {
        tenantId,
        invoiceId: row.id,
        data,
        xml: xml === null ? null : new Uint8Array(Buffer.from(xml, 'utf8')),
      },
    });
  }

  /** Read before the transaction: labels use a connection of their own. */
  private async translators() {
    const [de, en] = await Promise.all([
      this.labels.translator('de'),
      this.labels.translator('en'),
    ]);
    return { de, en };
  }

  /** Today on the organization's calendar. */
  private async today(tx?: Tx): Promise<string> {
    return zonedParts(this.clock.now(), await this.settings.get('timezone', {}, tx)).date;
  }

  private record(
    tx: Tx,
    action:
      | 'billing.invoice.created'
      | 'billing.invoice.updated'
      | 'billing.invoice.deleted'
      | 'billing.invoice.issued'
      | 'billing.invoice.sent'
      | 'billing.credit_note.issued'
      | 'billing.invoice.payment_recorded'
      | 'billing.invoice.payment_reversed',
    after: Row | null,
    before: Row | null = null,
  ): Promise<void> {
    return this.audit.record(tx, {
      action,
      actor: auditActor.user(this.tenantContext.require().userId),
      entityId: (after ?? before)!.id,
      ...(before && { before: auditFields(before) }),
      ...(after && { after: auditFields(after) }),
    });
  }
}

const fileName = (number: string) => number.replace(/[^A-Za-z0-9._-]/g, '_');
export const pdfName = (number: string) => `${fileName(number)}.pdf`;
export const xmlName = (number: string) => `${fileName(number)}.xml`;

/** A credit note is an e-invoice when the feature is on now, in its invoice's format (ZUGFeRD if it had none). */
function creditBuyer(buyer: InvoiceBuyer, einvoice: boolean): InvoiceBuyer {
  const { einvoiceFormat, ...rest } = buyer;
  return einvoice ? { ...rest, einvoiceFormat: einvoiceFormat ?? 'zugferd' } : rest;
}

const auditFields = (row: Row) =>
  snapshot('billing_invoice', {
    id: row.id,
    number: row.number,
    kind: row.kind,
    status: row.status,
    customerId: row.customerId,
    lineCount: row.lines.length,
    gross: row.gross.toFixed(2),
    paidGross: row.paidGross.toFixed(2),
  });

async function required(tx: Tx, id: string): Promise<Row> {
  const row = await find(tx, id);
  if (!row) throw billingErrors.invoiceNotFound();
  return row;
}

/** The invoice, locked until the transaction ends. */
async function locked(tx: Tx, id: string): Promise<Row> {
  await tx.$queryRaw`SELECT id FROM billing_invoices WHERE id = ${id}::uuid FOR UPDATE`;
  return required(tx, id);
}

async function lockedDraft(tx: Tx, id: string): Promise<Row> {
  const row = await locked(tx, id);
  if (row.status !== 'draft') throw billingErrors.invoiceNotDraft();
  return row;
}

const sum = (values: readonly Decimal.Value[]) =>
  values.reduce<Decimal>((total, value) => total.plus(value), new Decimal(0));

const creditable = (line: Row['lines'][number]): CreditableLine => ({
  id: line.id,
  quantity: line.quantity.toString(),
  unitPrice: line.unitPrice.toString(),
  taxRate: line.taxRate.toFixed(2),
  net: line.net.toFixed(2),
  creditedQuantity: sum(line.correctedBy.map((c) => c.quantity.toString())).toString(),
  creditedNet: sum(line.correctedBy.map((c) => c.net.toString())).toFixed(2),
});

const dateOf = <T extends string | null>(day: T) =>
  (day === null ? null : new Date(`${day}T00:00:00Z`)) as T extends string ? Date : Date | null;
const dayOf = (date: Date | null) => date?.toISOString().slice(0, 10) ?? null;

function stateOf(row: SummaryRow): InvoiceState {
  if (row.status === 'draft') return 'draft';
  return row.kind === 'invoice' && row.gross.gt(0) && row.creditedGross.equals(row.gross)
    ? 'cancelled'
    : 'issued';
}

function summary(row: SummaryRow, today: string): InvoiceSummary {
  // Once issued, the name it was issued to.
  const buyer = row.buyer as unknown as InvoiceBuyer | null;
  const base = {
    kind: row.kind,
    state: stateOf(row),
    dueDate: dayOf(row.dueDate),
    paidGross: row.paidGross.toFixed(2),
    owed: row.kind === 'invoice' && row.status === 'issued' ? row.owedGross.toFixed(2) : '0.00',
  };
  return {
    ...base,
    paymentState: paymentState(base, today),
    id: row.id,
    number: row.number,
    customer: { id: row.customer.id, name: buyer?.name ?? row.customer.name },
    issueDate: dayOf(row.issueDate),
    currency: row.currency,
    gross: row.gross.toFixed(2),
    creditedGross: row.creditedGross.toFixed(2),
  };
}

function detail(row: Row, today: string): Invoice {
  const base = summary(row, today);
  return {
    ...base,
    customer: { ...base.customer, email: row.customer.email },
    language: row.language as InvoiceLanguage,
    serviceFrom: dayOf(row.serviceFrom),
    serviceTo: dayOf(row.serviceTo),
    note: row.note,
    smallBusiness: row.smallBusiness,
    xml: (row.buyer as unknown as InvoiceBuyer | null)?.einvoiceFormat === 'xrechnung',
    net: row.net.toFixed(2),
    vat: row.vat.toFixed(2),
    byRate: row.vatBreakdown as unknown as InvoiceVat[],
    lines: row.lines.map((line) => ({
      id: line.id,
      description: line.description,
      quantity: line.quantity.toString(),
      unit: line.unit as InvoiceUnit,
      unitPrice: line.unitPrice.toFixed(2),
      taxRate: line.taxRate.toFixed(2),
      net: line.net.toFixed(2),
      creditedQuantity: creditable(line).creditedQuantity,
    })),
    corrects: row.corrects && { id: row.corrects.id, number: row.corrects.number! },
    creditNotes: row.corrections.map((note) => ({
      id: note.id,
      number: note.number!,
      issueDate: dayOf(note.issueDate)!,
      gross: note.gross.toFixed(2),
    })),
    sends: row.sends.map((send) => ({
      email: send.email,
      requestedAt: send.createdAt.toISOString(),
      sentAt: send.sentAt?.toISOString() ?? null,
    })),
    payments: row.payments.map((p) => ({
      id: p.id,
      amount: p.amount.toFixed(2),
      paidOn: dayOf(p.paidOn)!,
      note: p.note,
      createdAt: p.createdAt.toISOString(),
      reversedAt: p.reversedBy[0]?.createdAt.toISOString() ?? null,
      reversalReason: p.reversedBy[0]?.note ?? null,
    })),
  };
}

/** Plain data for a JSON column. */
const json = (value: unknown) => value as object;

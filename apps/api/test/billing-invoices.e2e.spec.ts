import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  billingCustomerSchema,
  type Invoice,
  invoiceListResponseSchema,
  invoiceSchema,
  type SystemRole,
} from '@durby/shared';
import request from 'supertest';
import type { App } from 'supertest/types';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { EntitlementsAdmin } from '../src/platform/config/entitlements';
import { InMemoryMailer, MAILER } from '../src/platform/mail';
import { OutboxEventRunner } from '../src/platform/outbox';
import { withIdempotencyKey } from './support/idempotency';
import { pdfAttachments, pdfText } from './support/pdf-text';
import { RbacSeed, type SeededOrg } from './support/rbac';

/** docs/modules/billing.md → Invoices and E-invoices (ADR 0102, 0103). */

const INVOICES = '/billing/invoices';
const YEAR = new Date().getUTCFullYear();
const PROFILE = {
  legalName: 'Bistro Möhre GmbH',
  street: 'Ring 2',
  postalCode: '50667',
  city: 'Köln',
  taxNumber: '214/5678/0001',
  iban: 'DE89370400440532013000',
};
const CUSTOMER = {
  name: 'Acme GmbH',
  street: 'Hauptstr. 1',
  postalCode: '80331',
  city: 'München',
  email: 'rechnung@acme.test',
};
/** 8 × 4 pixels of red. */
const LOGO =
  'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABALDA4MChAODQ4SERATGCgaGBYWGDEjJR0oOjM9PDkzODdASFxOQERXRTc4UG1RV19iZ2hnPk1xeXBkeFxlZ2P/2wBDARESEhgVGC8aGi9jQjhCY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2P/wAARCAAEAAgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDHooorhPoT/9k=';
const LINES = [
  { description: 'Catering', quantity: '30', unit: 'person', unitPrice: '25.50', taxRate: '7.00' },
  { description: 'Getränke', quantity: '1', unit: 'flat', unitPrice: '100', taxRate: '19.00' },
];

describe('invoices (ADR 0102)', () => {
  let app: INestApplication;
  let server: App;
  let seed: RbacSeed;
  let entitlements: EntitlementsAdmin;
  let org: SeededOrg;
  let owner: string;
  let customerId: string;
  const mailer = new InMemoryMailer();

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MAILER)
      .useValue(mailer)
      .compile();
    app = configureApp(moduleRef.createNestApplication());
    await app.init();
    server = app.getHttpServer() as App;
    seed = new RbacSeed(app);
    entitlements = app.get(EntitlementsAdmin);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    mailer.clear();
    mailer.failWith = null;
    org = await newOrg('full');
    owner = await as(org, 'owner');
    await send('patch', owner, '/organization/business-profile', PROFILE).expect(200);
    const res = await send('post', owner, '/billing/customers', CUSTOMER).expect(201);
    customerId = billingCustomerSchema.parse(res.body).id;
  });

  async function newOrg(plan: 'inventory' | 'full') {
    const o = await seed.org();
    await entitlements.setPlan(o.id, plan, 'cli.entitlements');
    return o;
  }

  async function as(o: SeededOrg, role: SystemRole, locations?: string[]) {
    const userId = await seed.user();
    await seed.member(o.id, userId, o.roles[role], { locations });
    return seed.token(userId, o.id);
  }

  const get = (token: string, path: string) =>
    request(server).get(`/api/v1${path}`).auth(token, { type: 'bearer' });
  const send = (
    method: 'post' | 'patch' | 'delete',
    token: string,
    path: string,
    body: object = {},
    key = uuidv7(),
  ) =>
    withIdempotencyKey(
      request(server)[method](`/api/v1${path}`).auth(token, { type: 'bearer' }),
      key,
    ).send(body);

  const body = (over: object = {}) => ({
    customerId,
    language: 'de',
    serviceFrom: '2026-12-01',
    serviceTo: null,
    note: null,
    lines: LINES,
    ...over,
  });
  const draft = async (over: object = {}, key?: string): Promise<Invoice> =>
    invoiceSchema.parse((await send('post', owner, INVOICES, body(over), key).expect(201)).body);
  const issue = async (id: string, key?: string): Promise<Invoice> =>
    invoiceSchema.parse(
      (await send('post', owner, `${INVOICES}/${id}/issue`, {}, key).expect(200)).body,
    );
  const issued = async (over: object = {}) => issue((await draft(over)).id);
  const read = async (id: string) =>
    invoiceSchema.parse((await get(owner, `${INVOICES}/${id}`).expect(200)).body);
  const list = async (query = '', token = owner) =>
    invoiceListResponseSchema.parse((await get(token, `${INVOICES}${query}`).expect(200)).body);
  const credit = (id: string, lines: object[] | null = null, token = owner) =>
    send('post', token, `${INVOICES}/${id}/credit-notes`, { reason: 'Falsch', lines });
  const file = async (id: string, kind: 'pdf' | 'xml' = 'pdf') => {
    const res = await get(owner, `${INVOICES}/${id}/${kind}`)
      .buffer()
      .parse((r, done) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => done(null, Buffer.concat(chunks)));
      });
    expect(res.status).toBe(200);
    return res.body as Buffer;
  };
  const pdf = (id: string) => file(id);
  const xml = async (id: string) => (await file(id, 'xml')).toString('utf8');
  const facturX = async (id: string) => (await pdfAttachments(await pdf(id)))['factur-x.xml'];
  const tag = (doc: string, name: string) =>
    [...doc.matchAll(new RegExp(`<ram:${name}[^>]*>([^<]*)<`, 'g'))].map((m) => m[1]);

  it('a draft has no number, adds up, and can be changed and deleted', async () => {
    const first = await draft();
    expect(first).toMatchObject({
      state: 'draft',
      number: null,
      issueDate: null,
      net: '865.00',
      vat: '72.55',
      gross: '937.55',
      byRate: [
        { taxRate: '19.00', net: '100.00', vat: '19.00' },
        { taxRate: '7.00', net: '765.00', vat: '53.55' },
      ],
    });
    await send('patch', owner, `${INVOICES}/${first.id}`, body({ lines: [LINES[1]] })).expect(200);
    expect(await read(first.id)).toMatchObject({ gross: '119.00', lines: [{ quantity: '1' }] });
    await get(owner, `${INVOICES}/${first.id}/pdf`).expect(404);
    await send('delete', owner, `${INVOICES}/${first.id}`).expect(204);
    await get(owner, `${INVOICES}/${first.id}`).expect(404);
  });

  it('refuses nonsense', async () => {
    for (const over of [
      { lines: [{ ...LINES[0], quantity: '0' }] },
      { lines: [{ ...LINES[0], unitPrice: '-1' }] },
      { lines: [{ ...LINES[0], taxRate: '16.00' }] },
      { serviceTo: '2026-11-01' },
      { serviceFrom: null, serviceTo: '2026-12-01' },
      { language: 'fr' },
    ])
      await send('post', owner, INVOICES, body(over)).expect(400);
    await send('post', owner, INVOICES, body({ customerId: uuidv7() })).expect(404);
  });

  it('issuing numbers and locks it; a replay does not issue twice', async () => {
    const { id } = await draft();
    const key = uuidv7();
    const invoice = await issue(id, key);
    expect(invoice).toMatchObject({ state: 'issued', number: `INV-${YEAR}-000001` });
    expect(Date.parse(invoice.dueDate!) - Date.parse(invoice.issueDate!)).toBe(14 * 86_400_000);
    expect(await issue(id, key)).toEqual(invoice);
    for (const res of [
      await send('post', owner, `${INVOICES}/${id}/issue`),
      await send('patch', owner, `${INVOICES}/${id}`, body()),
      await send('delete', owner, `${INVOICES}/${id}`),
    ]) {
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ code: 'billing.invoice_not_draft' });
    }
  });

  it('is not issued while something is missing, and that leaves no gap', async () => {
    const { id } = await draft({ serviceFrom: null, lines: [] });
    await send('patch', owner, '/organization/business-profile', { city: null }).expect(200);
    const res = await send('post', owner, `${INVOICES}/${id}/issue`).expect(409);
    expect(res.body).toMatchObject({
      code: 'billing.invoice_incomplete',
      details: { missing: ['businessDetails', 'serviceDate', 'lines'] },
    });
    await send('patch', owner, '/organization/business-profile', { city: 'Köln' }).expect(200);
    await send('patch', owner, `${INVOICES}/${id}`, body()).expect(200);
    expect((await issue(id)).number).toBe(`INV-${YEAR}-000001`);
  });

  it('ten issued at once get ten numbers without a gap; one issued twice at once gets one', async () => {
    const drafts = await Promise.all(Array.from({ length: 10 }, () => draft()));
    const numbers = (await Promise.all(drafts.map((d) => issue(d.id)))).map((i) => i.number);
    expect(numbers.sort()).toEqual(
      Array.from({ length: 10 }, (_, i) => `INV-${YEAR}-${String(i + 1).padStart(6, '0')}`),
    );
    const { id } = await draft();
    const both = await Promise.all(
      [1, 2].map(() => send('post', owner, `${INVOICES}/${id}/issue`)),
    );
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await issued()).number).toBe(`INV-${YEAR}-000012`);
  });

  it('the database refuses changes to what was issued', async () => {
    const { id } = await issued();
    const line = {
      tenantId: org.id,
      invoiceId: id,
      position: 9,
      description: 'x',
      quantity: 1,
      unit: 'piece',
      unitPrice: 1,
      taxRate: 0,
      net: 1,
    };
    for (const attempt of [
      () =>
        seed.as(org.id, (db) => db.billingInvoice.update({ where: { id }, data: { gross: 1 } })),
      () =>
        seed.as(org.id, (db) =>
          db.billingInvoice.update({ where: { id }, data: { status: 'draft', number: null } }),
        ),
      () => seed.as(org.id, (db) => db.billingInvoice.delete({ where: { id } })),
      () => seed.as(org.id, (db) => db.billingInvoiceLine.create({ data: line })),
      () => seed.as(org.id, (db) => db.billingInvoiceLine.deleteMany({ where: { invoiceId: id } })),
      () => seed.as(org.id, (db) => db.billingInvoiceLine.updateMany({ data: { net: 1 } })),
      () => seed.as(org.id, (db) => db.billingInvoiceFile.deleteMany({})),
    ])
      await expect(attempt()).rejects.toThrow();
    expect((await read(id)).gross).toBe('937.55');
  });

  it('the PDF says everything §14 UStG asks for, and later edits never change it', async () => {
    const invoice = await issued({ note: 'Danke!' });
    const before = await pdf(invoice.id);
    const text = (await pdfText(before)).join(' ');
    for (const part of [
      'Rechnung',
      `INV-${YEAR}-000001`,
      'Bistro Möhre GmbH',
      'Ring 2',
      '50667 Köln',
      '214/5678/0001',
      'Acme GmbH',
      'Hauptstr. 1',
      '80331 München',
      'Leistungsdatum',
      '01.12.2026',
      'C-000001',
      'Catering',
      '30 Pers.',
      '25,50 €',
      '765,00 €',
      'USt. 19 % auf 100,00 €',
      'USt. 7 % auf 765,00 €',
      '865,00 €',
      '937,55 €',
      'DE89 3704 0044 0532 0130 00',
      'Danke!',
    ])
      expect(text).toContain(part);
    await send('patch', owner, '/organization/business-profile', { legalName: 'Neu' }).expect(200);
    await send('patch', owner, `/billing/customers/${customerId}`, { name: 'Neu' }).expect(200);
    expect((await pdf(invoice.id)).equals(before)).toBe(true);
    expect((await read(invoice.id)).customer.name).toBe('Acme GmbH');
  });

  it('carries the logo and closing text of the day it is issued; a broken logo stops nothing', async () => {
    const put = (key: string, value: object) =>
      withIdempotencyKey(
        request(server).put(`/api/v1/settings/${key}`).auth(owner, { type: 'bearer' }),
        uuidv7(),
      ).send({ value });
    const hasImage = (data: Buffer) => data.includes('/DCTDecode');
    const plain = await issued();
    const before = await pdf(plain.id);
    expect(hasImage(before)).toBe(false);

    await put('billing.invoiceLogo', { image: LOGO }).expect(200);
    await put('billing.invoiceFooter', { lines: ['Vielen Dank!', 'Bis bald'] }).expect(200);
    const invoice = await issued({ language: 'en' });
    const note = invoiceSchema.parse((await credit(invoice.id).expect(201)).body);
    for (const id of [invoice.id, note.id]) {
      const data = await pdf(id);
      expect(hasImage(data)).toBe(true);
      expect((await pdfText(data)).join(' ')).toContain('Vielen Dank! Bis bald');
      expect(await facturX(id)).toContain('CrossIndustryInvoice');
    }
    expect((await pdf(plain.id)).equals(before)).toBe(true);

    await put('billing.invoiceLogo', { image: 'data:image/jpeg;base64,/9j/AAAAAAAA' }).expect(200);
    expect(hasImage(await pdf((await issued()).id))).toBe(false);
  });

  it('speaks English, and fills several pages', async () => {
    const lines = Array.from({ length: 80 }, (_, i) => ({
      ...LINES[0],
      description: `Item ${i + 1} ${'with a long text '.repeat(5)}`,
    }));
    const invoice = await issued({ language: 'en', lines });
    const pages = await pdfText(await pdf(invoice.id));
    expect(pages.length).toBeGreaterThan(3);
    expect(pages[0]).toContain('Invoice');
    pages.forEach((page, i) => {
      expect(page).toContain(`Page ${i + 1} of ${pages.length}`);
      expect(page).toContain('214/5678/0001');
    });
    for (let i = 1; i <= 80; i++) expect(pages.join(' ')).toContain(`Item ${i} with`);
  });

  it('small businesses charge no VAT, as of the day of issue', async () => {
    const { id } = await draft();
    await send('patch', owner, '/organization/business-profile', { smallBusiness: true }).expect(
      200,
    );
    expect(await issue(id)).toMatchObject({ net: '865.00', vat: '0.00', gross: '865.00' });
    const text = (await pdfText(await pdf(id))).join(' ');
    expect(text).toContain('§19 UStG');
    expect(text).not.toContain('19 %');
  });

  describe('e-invoices (ADR 0103)', () => {
    const XRECHNUNG = { einvoiceFormat: 'xrechnung', buyerReference: '05315000-12345-67' };

    it('every invoice PDF carries ZUGFeRD data with the sums of the invoice', async () => {
      const invoice = await issued();
      const data = (await facturX(invoice.id))!;
      expect(tag(data, 'ID')).toContain('urn:cen.eu:en16931:2017');
      expect(data).toContain(`<ram:ID>${invoice.number}</ram:ID><ram:TypeCode>380<`);
      expect(tag(data, 'GrandTotalAmount')).toEqual([invoice.gross]);
      expect(tag(data, 'TaxTotalAmount')).toEqual([invoice.vat]);
      expect(tag(data, 'LineTotalAmount')).toEqual(['765.00', '100.00', invoice.net]);
      expect(tag(data, 'CategoryCode')).toEqual(['S', 'S', 'S', 'S']);
      expect(invoice.xml).toBe(false);
      await get(owner, `${INVOICES}/${invoice.id}/xml`).expect(404);
    });

    it('XRechnung names what is missing, then comes as a file, by email and for credit notes', async () => {
      await send('patch', owner, `/billing/customers/${customerId}`, {
        einvoiceFormat: 'xrechnung',
        email: null,
      }).expect(200);
      const { id } = await draft();
      const res = await send('post', owner, `${INVOICES}/${id}/issue`).expect(409);
      expect(res.body).toMatchObject({
        code: 'billing.invoice_incomplete',
        details: {
          missing: ['sellerEmail', 'sellerPhone', 'customerEmail', 'buyerReference'],
        },
      });
      await send('patch', owner, '/organization/business-profile', {
        email: 'rechnung@moehre.test',
        phone: '+49 221 123456',
      }).expect(200);
      await send('patch', owner, `/billing/customers/${customerId}`, {
        ...XRECHNUNG,
        email: 'e-rechnung@acme.test',
      }).expect(200);
      const invoice = await issue(id);
      expect(invoice.xml).toBe(true);
      const data = await xml(id);
      expect(data).toContain('urn:xeinkauf.de:kosit:xrechnung_3.0');
      expect(tag(data, 'BuyerReference')).toEqual(['05315000-12345-67']);
      expect(tag(data, 'GrandTotalAmount')).toEqual([invoice.gross]);
      expect(tag(data, 'IBANID')).toEqual([PROFILE.iban]);
      // The PDF stays ZUGFeRD; the format is the one it was issued in, whatever changes later.
      expect(await facturX(id)).toContain('urn:cen.eu:en16931:2017<');
      await send('patch', owner, `/billing/customers/${customerId}`, {
        einvoiceFormat: 'zugferd',
      }).expect(200);
      expect(await xml(id)).toBe(data);

      const note = invoiceSchema.parse(
        (await credit(id, [{ lineId: invoice.lines[0]!.id, quantity: '10' }]).expect(201)).body,
      );
      const noteData = await xml(note.id);
      expect(noteData).toContain(`<ram:ID>${note.number}</ram:ID><ram:TypeCode>384<`);
      expect(tag(noteData, 'IssuerAssignedID')).toEqual([invoice.number]);
      expect(tag(noteData, 'BilledQuantity')).toEqual(['-10']);
      expect(tag(noteData, 'GrandTotalAmount')).toEqual([`-${note.gross}`]);

      await send('post', owner, `${INVOICES}/${id}/send`, { email: 'e-rechnung@acme.test' }).expect(
        200,
      );
      const events = await seed.as(org.id, (db) =>
        db.outboxEvent.findMany({ where: { type: 'billing.invoice.send_requested' } }),
      );
      await app.get(OutboxEventRunner).run({
        eventId: events[0]!.id,
        tenantId: org.id,
        type: 'billing.invoice.send_requested',
        version: events[0]!.version,
        payload: events[0]!.payload as Record<string, unknown>,
        occurredAt: events[0]!.occurredAt.toISOString(),
        handler: 'billing.sendInvoice',
      });
      expect(mailer.sent[0]!.attachments!.map((a) => a.filename)).toEqual([
        `INV-${YEAR}-000001.pdf`,
        `INV-${YEAR}-000001.xml`,
      ]);
      expect(String(mailer.sent[0]!.attachments![1]!.content)).toBe(data);
    });

    it('0 % needs its reason in the text; §19 UStG is exempt with its own', async () => {
      const zero = [{ ...LINES[0], taxRate: '0.00' }];
      const { id } = await draft({ lines: zero });
      expect((await send('post', owner, `${INVOICES}/${id}/issue`).expect(409)).body).toMatchObject(
        { details: { missing: ['zeroRateReason'] } },
      );
      await send(
        'patch',
        owner,
        `${INVOICES}/${id}`,
        body({ lines: zero, note: 'Steuerfrei nach § 4 Nr. 21 UStG' }),
      ).expect(200);
      const data = (await facturX((await issue(id)).id))!;
      expect(tag(data, 'CategoryCode')).toEqual(['E', 'E']);
      expect(tag(data, 'Content')).toEqual(['Steuerfrei nach § 4 Nr. 21 UStG']);

      await send('patch', owner, '/organization/business-profile', { smallBusiness: true }).expect(
        200,
      );
      const small = (await facturX((await issued()).id))!;
      expect(tag(small, 'ExemptionReason')[0]).toContain('§19 UStG');
      expect(tag(small, 'TaxTotalAmount')).toEqual(['0.00']);
    });

    it('without the feature, plain PDFs and nothing more is asked', async () => {
      await entitlements.setOverride(org.id, 'billing.einvoice', false, null, 'cli.entitlements');
      await send('patch', owner, `/billing/customers/${customerId}`, XRECHNUNG).expect(200);
      const invoice = await issued({ lines: [{ ...LINES[0], taxRate: '0.00' }] });
      expect(invoice.xml).toBe(false);
      expect(await pdfAttachments(await pdf(invoice.id))).toEqual({});
      await get(owner, `${INVOICES}/${invoice.id}/xml`).expect(404);
      const note = invoiceSchema.parse((await credit(invoice.id).expect(201)).body);
      expect(await pdfAttachments(await pdf(note.id))).toEqual({});
    });
  });

  describe('credit notes', () => {
    it('take back some, then the rest; then it is cancelled', async () => {
      const { id, lines } = await issued();
      const res = await credit(id, [{ lineId: lines[0]!.id, quantity: '10' }]).expect(201);
      const note = invoiceSchema.parse(res.body);
      expect(note).toMatchObject({
        kind: 'credit_note',
        number: `CN-${YEAR}-000001`,
        net: '255.00',
        vat: '17.85',
        gross: '272.85',
        corrects: { id, number: `INV-${YEAR}-000001` },
      });
      const text = (await pdfText(await pdf(note.id))).join(' ');
      for (const part of ['Rechnungskorrektur', `INV-${YEAR}-000001`, 'Falsch', '-272,85 €'])
        expect(text).toContain(part);
      expect(await read(id)).toMatchObject({
        state: 'issued',
        creditedGross: '272.85',
        lines: [{ creditedQuantity: '10' }, { creditedQuantity: '0' }],
        creditNotes: [{ number: `CN-${YEAR}-000001` }],
      });

      await credit(id).expect(201);
      expect(await read(id)).toMatchObject({ state: 'cancelled', creditedGross: '937.55' });
      const again = await credit(id).expect(409);
      expect(again.body).toMatchObject({ code: 'billing.credit_exceeds' });
      expect((await list('?state=cancelled')).data.map((i) => i.id)).toEqual([id]);
      expect((await list('?state=issued')).data.map((i) => i.kind)).toEqual([
        'credit_note',
        'credit_note',
      ]);
    });

    it('never exceed the invoice, also two at once; only issued invoices', async () => {
      const { id } = await issued();
      const both = await Promise.all([credit(id), credit(id)]);
      expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
      const noteId = (both.find((r) => r.status === 201)!.body as Invoice).id;
      for (const other of [noteId, (await draft()).id])
        expect((await credit(other).expect(409)).body).toMatchObject({
          code: 'billing.invoice_not_issued',
        });
    });
  });

  describe('email', () => {
    async function deliver() {
      const events = await seed.as(org.id, (db) =>
        db.outboxEvent.findMany({ where: { type: 'billing.invoice.send_requested' } }),
      );
      for (const e of events)
        await app.get(OutboxEventRunner).run({
          eventId: e.id,
          tenantId: org.id,
          type: 'billing.invoice.send_requested',
          version: e.version,
          payload: e.payload as Record<string, unknown>,
          occurredAt: e.occurredAt.toISOString(),
          handler: 'billing.sendInvoice',
        });
    }

    it('carries the PDF, is retried after a failure and not sent twice', async () => {
      const { id } = await issued();
      const path = `${INVOICES}/${id}/send`;
      const key = uuidv7();
      for (let i = 0; i < 2; i++)
        await send('post', owner, path, { email: 'rechnung@acme.test' }, key).expect(200);
      mailer.failWith = new Error('down');
      await expect(deliver()).rejects.toThrow();
      expect((await read(id)).sends).toMatchObject([{ sentAt: null }]);
      mailer.failWith = null;
      await deliver();
      await deliver();
      expect(mailer.sent).toHaveLength(1);
      const [mail] = mailer.sent;
      expect(mail).toMatchObject({
        to: 'rechnung@acme.test',
        subject: `Rechnung INV-${YEAR}-000001 von Bistro Möhre GmbH`,
      });
      expect(mail!.attachments![0]!.filename).toBe(`INV-${YEAR}-000001.pdf`);
      expect((await pdf(id)).equals(mail!.attachments![0]!.content as Buffer)).toBe(true);
      expect((await read(id)).sends[0]!.sentAt).not.toBeNull();
    });

    it('only of what was issued', async () => {
      const { id } = await draft();
      await send('post', owner, `${INVOICES}/${id}/send`, { email: 'a@b.test' }).expect(409);
      await send('post', owner, `${INVOICES}/${(await issued()).id}/send`, { email: 'x' }).expect(
        400,
      );
    });
  });

  it('lists newest first, in pages, by state and search', async () => {
    const a = await draft();
    const b = await issued();
    const c = await draft();
    const first = await list('?limit=2');
    expect(first.data.map((i) => i.id)).toEqual([c.id, b.id]);
    expect((await list(`?limit=2&cursor=${first.nextCursor}`)).data.map((i) => i.id)).toEqual([
      a.id,
    ]);
    expect((await list('?state=draft')).data).toHaveLength(2);
    expect((await list('?search=inv-')).data.map((i) => i.id)).toEqual([b.id]);
    expect((await list('?search=acme')).data).toHaveLength(3);
    expect((await list('?search=nobody')).data).toEqual([]);
  });

  it('keeps an archived customer on its draft but takes it for no new one', async () => {
    const { id } = await draft();
    await send('patch', owner, `/billing/customers/${customerId}`, { archived: true }).expect(200);
    await send('post', owner, INVOICES, body()).expect(404);
    await send('patch', owner, `${INVOICES}/${id}`, body()).expect(200);
    await issue(id);
  });

  it('a replayed draft is written once; the audit log holds numbers, no names', async () => {
    const key = uuidv7();
    expect((await draft({}, key)).id).toBe((await draft({}, key)).id);
    const [{ id }] = (await list()).data as [Invoice];
    await issue(id);
    await credit(id).expect(201);
    const rows = await seed.as(org.id, (db) =>
      db.auditLog.findMany({ where: { entityType: 'billing_invoice' }, orderBy: { id: 'asc' } }),
    );
    expect(rows.map((r) => r.action)).toEqual([
      'billing.invoice.created',
      'billing.invoice.issued',
      'billing.credit_note.issued',
    ]);
    expect(JSON.stringify(rows.map((r) => [r.before, r.after]))).not.toContain('Acme');
  });

  it('managers do all but credit notes; waiters and one-branch managers see nothing', async () => {
    const manager = await as(org, 'manager');
    const { id } = invoiceSchema.parse(
      (await send('post', manager, INVOICES, body()).expect(201)).body,
    );
    await send('post', manager, `${INVOICES}/${id}/issue`).expect(200);
    await send('post', manager, `${INVOICES}/${id}/send`, { email: 'a@b.test' }).expect(200);
    await credit(id, null, manager).expect(403);
    await get(await as(org, 'waiter'), INVOICES).expect(403);
    await get(await as(org, 'manager', [org.locations[0]]), INVOICES).expect(403);
  });

  it('belong to one organization, and need the feature', async () => {
    const { id } = await issued();
    const other = await as(await newOrg('full'), 'owner');
    expect((await list('', other)).data).toEqual([]);
    for (const path of [id, `${id}/pdf`, `${id}/xml`, 'nonsense'])
      await get(other, `${INVOICES}/${path}`).expect(404);
    await credit(id, null, other).expect(404);
    await send('post', other, INVOICES, body()).expect(404);
    const res = await get(await as(await newOrg('inventory'), 'owner'), INVOICES).expect(403);
    expect(res.body).toMatchObject({ code: 'entitlements.feature_disabled' });
  });
});

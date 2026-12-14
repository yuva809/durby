import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type CreditableLine, sumCredit, sumInvoice } from '@durby/shared';
import { describe, expect, it } from 'vitest';
import type { Translator } from '@durby/i18n';
import { einvoiceXml, type EinvoiceProfile } from './einvoice-xml';
import { type InvoiceDocument, invoicePdf } from './invoice-pdf';

/**
 * docs/modules/billing.md → E-invoices (ADR 0103). With EINVOICE_SAMPLES=<dir> the cases are also written there,
 * for the KoSIT validator and Mustang.
 */

const TEXTS = {
  exempt: 'Steuerfrei; den Grund nennt der Rechnungstext.',
  smallBusiness: 'Gemäß § 19 UStG wird keine Umsatzsteuer berechnet.',
};

const SELLER: InvoiceDocument['seller'] = {
  legalName: 'Bistro Möhre GmbH',
  street: 'Ring 2',
  postalCode: '50667',
  city: 'Köln',
  country: 'DE',
  vatId: 'DE123456789',
  taxNumber: '214/5678/0001',
  register: 'Amtsgericht Köln, HRB 12345',
  directors: 'Eva Muster',
  email: 'rechnung@moehre.test',
  phone: '+49 221 123456',
  bankHolder: 'Bistro Möhre GmbH',
  iban: 'DE89370400440532013000',
  bic: 'COBADEFFXXX',
};

const BUYER: InvoiceDocument['buyer'] = {
  number: 'C-000001',
  name: 'Stadt Köln – Amt für Kultur',
  contact: 'Herr Beispiel',
  street: 'Willy-Brandt-Platz 2',
  postalCode: '50679',
  city: 'Köln',
  country: 'DE',
  vatId: null,
  buyerReference: '05315000-12345-67',
  email: 'e-rechnung@stadt-koeln.test',
};

type Line = InvoiceDocument['lines'][number];
const line = (
  description: string,
  quantity: string,
  unit: Line['unit'],
  unitPrice: string,
  taxRate: string,
) => ({ description, quantity, unit, unitPrice, taxRate });

function invoice(lines: Omit<Line, 'net'>[], over: Partial<InvoiceDocument> = {}): InvoiceDocument {
  const small = over.smallBusiness ?? false;
  const priced = lines.map((l) => (small ? { ...l, taxRate: '0.00' } : l));
  const sums = sumInvoice(priced);
  return {
    kind: 'invoice',
    number: 'INV-2026-000001',
    language: 'de',
    currency: 'EUR',
    issueDate: '2026-12-14',
    dueDate: '2026-12-28',
    serviceFrom: '2026-12-01',
    serviceTo: null,
    note: null,
    smallBusiness: small,
    seller: SELLER,
    buyer: BUYER,
    corrects: null,
    lines: priced.map((l, i) => ({ ...l, net: sums.lineNets[i]! })),
    byRate: sums.byRate,
    net: sums.net,
    vat: sums.vat,
    gross: sums.gross,
    ...over,
  };
}

/** A credit note over `wanted` (line index → quantity; null: all), after `before` earlier ones. */
function creditNote(
  of: InvoiceDocument,
  wanted: Map<number, string> | null,
  before: InvoiceDocument[] = [],
): InvoiceDocument {
  const credited = (i: number, key: 'quantity' | 'net') =>
    before
      .flatMap((note) => note.lines.filter((l) => l.description === of.lines[i]!.description))
      .reduce((sum, l) => sum + Number(l[key]), 0);
  const lines: CreditableLine[] = of.lines.map((l, i) => ({
    id: String(i),
    quantity: l.quantity,
    unitPrice: l.unitPrice,
    taxRate: l.taxRate,
    net: l.net,
    creditedQuantity: String(credited(i, 'quantity')),
    creditedNet: credited(i, 'net').toFixed(2),
  }));
  const creditedVat = new Map<string, string>();
  for (const note of before)
    for (const r of note.byRate)
      creditedVat.set(
        r.taxRate,
        (Number(creditedVat.get(r.taxRate) ?? 0) + Number(r.vat)).toFixed(2),
      );
  const sums = sumCredit(
    { lines, byRate: of.byRate },
    creditedVat,
    wanted && new Map([...wanted].map(([i, q]) => [String(i), q])),
  )!;
  return {
    ...of,
    kind: 'credit_note',
    number: `CN-2026-00000${before.length + 1}`,
    dueDate: null,
    note: 'Zehn Gäste weniger als bestellt',
    corrects: { number: of.number, issueDate: of.issueDate },
    lines: sums.lines.map((l) => ({
      ...of.lines[Number(l.lineId)]!,
      quantity: l.quantity,
      net: l.net,
    })),
    byRate: sums.byRate,
    net: sums.net,
    vat: sums.vat,
    gross: sums.gross,
  };
}

const catering = invoice(
  [
    line('Catering Empfang', '30', 'person', '25.50', '7.00'),
    line('Getränke pauschal', '1', 'flat', '100.00', '19.00'),
    line('Servicekraft', '4.5', 'hour', '38.00', '19.00'),
    line('Wein', '12.5', 'litre', '9.99', '19.00'),
  ],
  { serviceFrom: '2026-12-01', serviceTo: '2026-12-03', note: 'Danke für Ihren Auftrag!' },
);

const CASES: Record<string, [InvoiceDocument, EinvoiceProfile]> = {
  'xrechnung-invoice': [catering, 'xrechnung'],
  'xrechnung-credit-partial': [
    creditNote(
      catering,
      new Map([
        [0, '10'],
        [3, '0.333'],
      ]),
    ),
    'xrechnung',
  ],
  'xrechnung-credit-rest': [
    creditNote(catering, null, [
      creditNote(
        catering,
        new Map([
          [0, '10'],
          [3, '0.333'],
        ]),
      ),
    ]),
    'xrechnung',
  ],
  'zugferd-invoice': [catering, 'en16931'],
  'zugferd-tax-number-only': [
    invoice([line('Menü <Spezial> & "Wein"', '3', 'piece', '19.90', '19.00')], {
      seller: {
        ...SELLER,
        vatId: null,
        register: null,
        iban: null,
        bic: null,
        email: null,
        phone: null,
      },
      buyer: { ...BUYER, buyerReference: null, email: null, contact: null },
      dueDate: null,
    }),
    'en16931',
  ],
  'zugferd-small-business': [
    invoice([line('Kuchenbuffet', '2', 'kg', '18.00', '7.00')], {
      smallBusiness: true,
      seller: { ...SELLER, vatId: null },
    }),
    'en16931',
  ],
  'zugferd-zero-rate': [
    invoice(
      [
        line('Kochkurs (Unterricht)', '2', 'day', '300.00', '0.00'),
        line('Zutaten', '1', 'flat', '80.00', '7.00'),
      ],
      { note: 'Der Kochkurs ist nach § 4 Nr. 21 UStG steuerfrei.' },
    ),
    'en16931',
  ],
  'zugferd-foreign-buyer': [
    invoice([line('Catering', '20', 'person', '30.00', '7.00')], {
      language: 'en',
      buyer: { ...BUYER, country: 'AT', postalCode: '1010', city: 'Wien', vatId: 'ATU12345678' },
    }),
    'en16931',
  ],
  'zugferd-credit-full': [creditNote(catering, null), 'en16931'],
};

const xmlOf = (name: string) => einvoiceXml(...CASES[name]!, TEXTS);
const all = (xml: string, tag: string) =>
  [...xml.matchAll(new RegExp(`<${tag}[^>]*>([^<]*)</${tag}>`, 'g'))].map((m) => m[1]!);
const one = (xml: string, tag: string) => {
  const found = all(xml, tag);
  expect(found, tag).toHaveLength(1);
  return found[0]!;
};

const typeOf = (xml: string) =>
  /<rsm:ExchangedDocument><ram:ID>[^<]*<\/ram:ID><ram:TypeCode>(\d+)</.exec(xml)?.[1];

describe('einvoiceXml', () => {
  it('writes the samples for the validators', async () => {
    const dir = process.env.EINVOICE_SAMPLES;
    if (!dir) return;
    mkdirSync(dir, { recursive: true });
    const t = ((key: string) => key) as Translator;
    for (const [name, [doc, profile]] of Object.entries(CASES)) {
      writeFileSync(join(dir, `${name}.xml`), xmlOf(name));
      if (profile === 'en16931')
        writeFileSync(join(dir, `${name}.pdf`), await invoicePdf(doc, t, xmlOf(name)));
    }
  });

  it('names the profile, the type and the sums of the invoice', () => {
    const xml = xmlOf('xrechnung-invoice');
    expect(xml).toContain('urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0');
    expect(typeOf(xml)).toBe('380');
    expect(one(xml, 'ram:GrandTotalAmount')).toBe(catering.gross);
    expect(one(xml, 'ram:TaxTotalAmount')).toBe(catering.vat);
    expect(one(xml, 'ram:BuyerReference')).toBe('05315000-12345-67');
    expect(one(xml, 'ram:IBANID')).toBe(SELLER.iban);
    expect(xml).toContain('<ram:StartDateTime><udt:DateTimeString format="102">20261201<');
    expect(all(xml, 'ram:BilledQuantity')).toEqual(['30', '1', '4.5', '12.5']);
    expect(xml).toContain('unitCode="IE"');
    expect(xmlOf('zugferd-invoice')).toContain(
      '<ram:GuidelineSpecifiedDocumentContextParameter><ram:ID>urn:cen.eu:en16931:2017</ram:ID>',
    );
  });

  it('a credit note is a corrected invoice with negative amounts, naming the invoice', () => {
    const xml = xmlOf('xrechnung-credit-partial');
    expect(typeOf(xml)).toBe('384');
    expect(one(xml, 'ram:IssuerAssignedID')).toBe('INV-2026-000001');
    expect(Number(one(xml, 'ram:GrandTotalAmount'))).toBeLessThan(0);
    expect(all(xml, 'ram:BilledQuantity')).toEqual(['-10', '-0.333']);
    // Prices stay positive (BR-27).
    expect(all(xml, 'ram:ChargeAmount').every((p) => Number(p) > 0)).toBe(true);
    expect(xml).not.toContain('DueDateDateTime');
  });

  it('the parts of credit notes add up to the invoice', () => {
    const gross = (name: string) => Number(one(xmlOf(name), 'ram:GrandTotalAmount'));
    expect(gross('xrechnung-credit-partial') + gross('xrechnung-credit-rest')).toBeCloseTo(
      -Number(catering.gross),
      2,
    );
  });

  it('0 % and §19 UStG are exempt, with a reason', () => {
    const zero = xmlOf('zugferd-zero-rate');
    expect(all(zero, 'ram:CategoryCode')).toEqual(['E', 'S', 'S', 'E']);
    expect(one(zero, 'ram:ExemptionReason')).toBe(TEXTS.exempt);
    const small = xmlOf('zugferd-small-business');
    expect(new Set(all(small, 'ram:CategoryCode'))).toEqual(new Set(['E']));
    expect(one(small, 'ram:ExemptionReason')).toBe(TEXTS.smallBusiness);
    expect(one(small, 'ram:TaxTotalAmount')).toBe('0.00');
  });

  it('escapes text and identifies a seller without VAT ID by the tax number', () => {
    const xml = xmlOf('zugferd-tax-number-only');
    expect(xml).toContain('Menü &lt;Spezial&gt; &amp; &quot;Wein&quot;');
    expect(xml).toContain('<ram:ID schemeID="FC">214/5678/0001</ram:ID>');
    expect(xml).not.toContain('schemeID="VA"');
    expect(xml).not.toContain('PaymentMeans');
    expect(
      einvoiceXml({ ...CASES['zugferd-invoice']![0], note: 'a\u0000b\u0007c' }, 'en16931', TEXTS),
    ).toContain('<ram:Content>abc</ram:Content>');
  });

  it('is the same for the same invoice', () => {
    expect(xmlOf('xrechnung-invoice')).toBe(xmlOf('xrechnung-invoice'));
  });
});

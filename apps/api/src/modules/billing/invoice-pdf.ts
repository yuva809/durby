import { createRequire } from 'node:module';
import type { Translator } from '@durby/i18n';
import { Logger } from '@nestjs/common';
import type { EinvoiceFormat, InvoiceLanguage, InvoiceUnit, InvoiceVat } from '@durby/shared';
import PDFDocument from 'pdfkit';

/** The seller as copied into an issued invoice. */
export interface InvoiceSeller {
  legalName: string;
  street: string;
  postalCode: string;
  city: string;
  country: string;
  vatId: string | null;
  taxNumber: string | null;
  register: string | null;
  directors: string | null;
  email: string | null;
  phone: string | null;
  bankHolder: string | null;
  iban: string | null;
  bic: string | null;
}

/** The customer as copied into an issued invoice. */
export interface InvoiceBuyer {
  number: string;
  name: string;
  contact: string | null;
  street: string;
  postalCode: string;
  city: string;
  country: string;
  vatId: string | null;
  buyerReference: string | null;
  /** Missing in invoices issued before e-invoices (ADR 0103). */
  email?: string | null;
  /** Missing before e-invoices: ZUGFeRD. */
  einvoiceFormat?: EinvoiceFormat;
}

/** Everything the PDF of an issued invoice or credit note says; amounts are decimal strings. */
export interface InvoiceDocument {
  kind: 'invoice' | 'credit_note';
  number: string;
  language: InvoiceLanguage;
  currency: string;
  issueDate: string;
  dueDate: string | null;
  serviceFrom: string;
  serviceTo: string | null;
  note: string | null;
  smallBusiness: boolean;
  seller: InvoiceSeller;
  buyer: InvoiceBuyer;
  corrects: { number: string; issueDate: string } | null;
  lines: {
    description: string;
    quantity: string;
    unit: InvoiceUnit;
    unitPrice: string;
    taxRate: string;
    net: string;
  }[];
  byRate: InvoiceVat[];
  net: string;
  vat: string;
  gross: string;
}

/** The organization's own part of the page (`billing.invoiceLogo`, `billing.invoiceFooter`). */
export interface InvoiceLayout {
  /** A JPEG data URL. */
  logo: string | null;
  lines: readonly string[];
}
const NO_LAYOUT: InvoiceLayout = { logo: null, lines: [] };
const LOGO = { width: 170, height: 64, top: 40 };

/** Latin, Greek and Cyrillic; embedded, so the PDF looks the same everywhere. */
const { resolve } = createRequire(__filename);
const REGULAR = resolve('dejavu-fonts-ttf/ttf/DejaVuSans.ttf');
const BOLD = resolve('dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf');

const LEFT = 56;
const RIGHT = 539;
const WIDTH = RIGHT - LEFT;
/** Where a page's content ends; the footer is below. */
const BOTTOM = 728;
const FOOTER = 748;
const SIZE = 9;

interface Column {
  key: 'position' | 'description' | 'quantity' | 'unitPrice' | 'taxRate' | 'net';
  x: number;
  width: number;
  align: 'left' | 'right';
}

const COLUMNS: readonly Column[] = [
  { key: 'position', x: LEFT, width: 22, align: 'left' },
  { key: 'description', x: LEFT + 26, width: 190, align: 'left' },
  { key: 'quantity', x: LEFT + 220, width: 82, align: 'right' },
  { key: 'unitPrice', x: LEFT + 306, width: 70, align: 'right' },
  { key: 'taxRate', x: LEFT + 380, width: 36, align: 'right' },
  { key: 'net', x: LEFT + 420, width: WIDTH - 420, align: 'right' },
];

/**
 * The PDF of an issued document (docs/modules/billing.md → PDF). `t` speaks the document's language. With
 * `facturX` (CII, profile EN 16931) a ZUGFeRD e-invoice: PDF/A-3b carrying it as factur-x.xml (ADR 0103).
 */
export function invoicePdf(
  doc: InvoiceDocument,
  t: Translator,
  facturX?: string,
  layout: InvoiceLayout = NO_LAYOUT,
): Promise<Buffer> {
  const title = t(doc.kind === 'invoice' ? 'billing.pdf.invoice' : 'billing.pdf.creditNote');
  const pdf = new PDFDocument({
    size: 'A4',
    margins: { top: 48, bottom: 0, left: LEFT, right: 595 - RIGHT },
    bufferPages: true,
    font: REGULAR,
    lang: doc.language,
    info: { Title: `${title} ${doc.number}`, Author: doc.seller.legalName },
    ...(facturX && { subset: 'PDF/A-3b' as const, pdfVersion: '1.7' as const }),
  });
  if (facturX) {
    // pdfkit writes /AFRelationship from `relationship`; its type definitions don't know it yet.
    const attachment = {
      name: FACTUR_X_NAME,
      type: 'text/xml',
      relationship: 'Alternative',
      description: 'Factur-X/ZUGFeRD',
      creationDate: new Date(),
      modifiedDate: new Date(),
    };
    pdf.file(Buffer.from(facturX, 'utf8'), attachment);
    pdf.appendXML(FACTUR_X_XMP);
  }
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    pdf.on('data', (chunk: Buffer) => chunks.push(chunk));
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.on('error', reject);
  });

  const locale = doc.language === 'de' ? 'de-DE' : 'en-GB';
  const moneyFormat = new Intl.NumberFormat(locale, { style: 'currency', currency: doc.currency });
  const quantityFormat = new Intl.NumberFormat(locale, { maximumFractionDigits: 3 });
  // Decimal strings are formatted exactly, without becoming floats.
  const exact = (value: string) => value as Intl.StringNumericLiteral;
  /** Credit notes print what is taken back as negative. */
  const money = (value: string) =>
    moneyFormat.format(
      exact(doc.kind === 'credit_note' && Number(value) !== 0 ? `-${value}` : value),
    );
  const date = (value: string) =>
    new Intl.DateTimeFormat(locale, {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(`${value}T00:00:00Z`));
  const countries = new Intl.DisplayNames([locale], { type: 'region' });
  const rate = (value: string) => `${quantityFormat.format(exact(value))} %`;

  const regular = (size = SIZE) => pdf.font(REGULAR).fontSize(size).fillColor('#000000');
  const bold = (size = SIZE) => pdf.font(BOLD).fontSize(size).fillColor('#000000');
  const rule = (y: number, color = '#bbbbbb') =>
    pdf.moveTo(LEFT, y).lineTo(RIGHT, y).lineWidth(0.6).strokeColor(color).stroke();
  /** Room for `height` more, on a new page if need be. */
  const room = (height: number) => {
    if (pdf.y + height <= BOTTOM) return false;
    pdf.addPage();
    pdf.y = 56;
    return true;
  };

  const { seller, buyer } = doc;
  const foreign = buyer.country !== seller.country;

  // Seller, then the address where a window envelope shows it.
  bold(15).text(seller.legalName, LEFT, 52, {
    width: layout.logo ? WIDTH - LOGO.width - 16 : WIDTH,
  });
  if (layout.logo) {
    try {
      const image = Buffer.from(layout.logo.slice(layout.logo.indexOf(',') + 1), 'base64');
      pdf.image(image, RIGHT - LOGO.width, LOGO.top, {
        fit: [LOGO.width, LOGO.height],
        align: 'right',
      });
    } catch (error) {
      // The invoice matters more than its logo.
      new Logger('InvoicePdf').warn(`Logo left out of ${doc.number}: ${String(error)}`);
    }
  }
  regular(7).text(
    `${seller.legalName} · ${seller.street} · ${seller.postalCode} ${seller.city}`,
    LEFT,
    128,
    { width: 250 },
  );
  regular(10).text(
    [
      buyer.name,
      buyer.contact,
      buyer.street,
      `${buyer.postalCode} ${buyer.city}`,
      foreign ? countries.of(buyer.country) : null,
    ]
      .filter(Boolean)
      .join('\n'),
    LEFT,
    pdf.y + 4,
    { width: 250, lineGap: 1 },
  );
  const addressEnd = pdf.y;

  const meta: [string, string][] = [
    [t('billing.pdf.number'), doc.number],
    [t('billing.pdf.date'), date(doc.issueDate)],
    [
      t('billing.pdf.service'),
      doc.serviceTo && doc.serviceTo !== doc.serviceFrom
        ? `${date(doc.serviceFrom)} – ${date(doc.serviceTo)}`
        : date(doc.serviceFrom),
    ],
    [t('billing.pdf.customerNumber'), buyer.number],
  ];
  if (doc.corrects)
    meta.push([
      t('billing.pdf.corrects'),
      t('billing.pdf.correctsValue', {
        number: doc.corrects.number,
        date: date(doc.corrects.issueDate),
      }),
    ]);
  if (buyer.vatId) meta.push([t('billing.pdf.customerVatId'), buyer.vatId]);
  if (buyer.buyerReference) meta.push([t('billing.pdf.buyerReference'), buyer.buyerReference]);
  if (doc.dueDate) meta.push([t('billing.pdf.due'), date(doc.dueDate)]);
  let y = 128;
  for (const [label, value] of meta) {
    regular(8).fillColor('#555555').text(label, 330, y, { width: 88 });
    const labelEnd = pdf.y;
    regular(8).text(value, 420, y, { width: RIGHT - 420, align: 'right' });
    y = Math.max(labelEnd, pdf.y) + 3;
  }

  pdf.y = Math.max(addressEnd, y, 230) + 20;
  bold(14).text(`${title} ${doc.number}`, LEFT, pdf.y, { width: WIDTH });
  pdf.y += 8;
  if (doc.kind === 'credit_note' && doc.note) {
    regular().text(t('billing.pdf.reason', { reason: doc.note }), LEFT, pdf.y, { width: WIDTH });
    pdf.y += 8;
  }

  const columns = doc.smallBusiness ? COLUMNS.filter((c) => c.key !== 'taxRate') : COLUMNS;
  const header = () => {
    const top = pdf.y;
    for (const c of columns)
      bold(8).text(t(`billing.pdf.columns.${c.key}`), c.x, top, { width: c.width, align: c.align });
    pdf.y = top + 14;
    rule(pdf.y, '#000000');
    pdf.y += 5;
  };
  header();
  doc.lines.forEach((line, i) => {
    const cells: Record<Column['key'], string> = {
      position: String(i + 1),
      description: line.description,
      quantity: `${quantityFormat.format(exact(line.quantity))} ${t(`billing.units.${line.unit}`)}`,
      unitPrice: moneyFormat.format(exact(line.unitPrice)),
      taxRate: rate(line.taxRate),
      net: money(line.net),
    };
    regular();
    const height = Math.max(
      ...columns.map((c) => pdf.heightOfString(cells[c.key], { width: c.width })),
    );
    if (room(height + 6)) {
      header();
      regular();
    }
    const top = pdf.y;
    for (const c of columns) pdf.text(cells[c.key], c.x, top, { width: c.width, align: c.align });
    pdf.y = top + height + 4;
    rule(pdf.y);
    pdf.y += 4;
  });

  room(40 + doc.byRate.length * 14);
  pdf.y += 4;
  const total = (label: string, value: string, strong = false) => {
    const top = pdf.y;
    const font = strong ? bold : regular;
    const size = strong ? 11 : SIZE;
    font(size).text(label, 250, top, { width: 180, align: 'right' });
    font(size).text(value, 434, top, { width: RIGHT - 434, align: 'right' });
    pdf.y = top + size + 5;
  };
  if (!doc.smallBusiness) {
    total(t('billing.pdf.net'), money(doc.net));
    for (const r of doc.byRate)
      total(t('billing.pdf.vat', { rate: rate(r.taxRate), net: money(r.net) }), money(r.vat));
  }
  total(t('billing.pdf.gross'), money(doc.gross), true);

  const paragraph = (text: string) => {
    regular();
    room(pdf.heightOfString(text, { width: WIDTH }));
    pdf.text(text, LEFT, pdf.y, { width: WIDTH, lineGap: 1.5 });
    pdf.y += 8;
  };
  pdf.y += 10;
  if (doc.smallBusiness) paragraph(t('billing.pdf.smallBusiness'));
  if (doc.kind === 'invoice') {
    if (doc.note) paragraph(doc.note);
    if (doc.dueDate)
      paragraph(
        t('billing.pdf.pay', {
          amount: money(doc.gross),
          date: date(doc.dueDate),
          number: doc.number,
        }),
      );
  }

  if (layout.lines.length > 0) paragraph(layout.lines.join('\n'));

  // The footer and the page number on every page.
  const bankName = seller.bankHolder ?? seller.legalName;
  const footer = [
    [
      seller.legalName,
      seller.street,
      `${seller.postalCode} ${seller.city}`,
      foreign ? countries.of(seller.country) : null,
    ],
    [
      seller.email,
      seller.phone,
      seller.vatId && t('billing.pdf.sellerVatId', { id: seller.vatId }),
      seller.taxNumber && t('billing.pdf.sellerTaxNumber', { number: seller.taxNumber }),
      seller.register,
      seller.directors && t('billing.pdf.directors', { names: seller.directors }),
    ],
    seller.iban
      ? [bankName, `IBAN ${grouped(seller.iban)}`, seller.bic && `BIC ${seller.bic}`]
      : [],
  ];
  const { start, count } = pdf.bufferedPageRange();
  for (let page = 0; page < count; page++) {
    pdf.switchToPage(start + page);
    rule(FOOTER - 6);
    footer.forEach((part, i) => {
      regular(6.5)
        .fillColor('#444444')
        .text(part.filter(Boolean).join('\n'), LEFT + i * 165, FOOTER, {
          width: 153,
          height: 66,
          ellipsis: true,
        });
    });
    if (count > 1)
      regular(7)
        .fillColor('#444444')
        .text(t('billing.pdf.page', { page: page + 1, count }), LEFT, 820, {
          width: WIDTH,
          align: 'right',
          lineBreak: false,
        });
  }
  pdf.end();
  return done;
}

const grouped = (iban: string) => iban.replace(/(.{4})(?=.)/g, '$1 ');

export const FACTUR_X_NAME = 'factur-x.xml';

const fxProperty = (name: string, description: string) =>
  `<rdf:li rdf:parseType="Resource"><pdfaProperty:name>${name}</pdfaProperty:name>` +
  `<pdfaProperty:valueType>Text</pdfaProperty:valueType><pdfaProperty:category>external</pdfaProperty:category>` +
  `<pdfaProperty:description>${description}</pdfaProperty:description></rdf:li>`;

/** What Factur-X 1.0 / ZUGFeRD 2 readers look for, with the extension schema PDF/A asks for. */
const FACTUR_X_XMP =
  `<rdf:Description rdf:about="" xmlns:fx="urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#">` +
  `<fx:DocumentType>INVOICE</fx:DocumentType><fx:DocumentFileName>${FACTUR_X_NAME}</fx:DocumentFileName>` +
  `<fx:Version>1.0</fx:Version><fx:ConformanceLevel>EN 16931</fx:ConformanceLevel></rdf:Description>` +
  `<rdf:Description rdf:about="" xmlns:pdfaExtension="http://www.aiim.org/pdfa/ns/extension/"` +
  ` xmlns:pdfaSchema="http://www.aiim.org/pdfa/ns/schema#" xmlns:pdfaProperty="http://www.aiim.org/pdfa/ns/property#">` +
  `<pdfaExtension:schemas><rdf:Bag><rdf:li rdf:parseType="Resource">` +
  `<pdfaSchema:schema>Factur-X PDFA Extension Schema</pdfaSchema:schema>` +
  `<pdfaSchema:namespaceURI>urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#</pdfaSchema:namespaceURI>` +
  `<pdfaSchema:prefix>fx</pdfaSchema:prefix><pdfaSchema:property><rdf:Seq>` +
  fxProperty('DocumentFileName', 'The name of the embedded XML document') +
  fxProperty(
    'DocumentType',
    'The type of the hybrid document in capital letters, e.g. INVOICE or ORDER',
  ) +
  fxProperty(
    'Version',
    'The actual version of the standard applying to the embedded XML document',
  ) +
  fxProperty('ConformanceLevel', 'The conformance level of the embedded XML document') +
  `</rdf:Seq></pdfaSchema:property></rdf:li></rdf:Bag></pdfaExtension:schemas></rdf:Description>`;

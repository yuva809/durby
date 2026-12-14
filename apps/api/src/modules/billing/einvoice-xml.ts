import Decimal from 'decimal.js';
import type { InvoiceUnit } from '@durby/shared';
import type { InvoiceDocument } from './invoice-pdf';

/**
 * An issued invoice or credit note as UN/CEFACT CII (EN 16931; docs/modules/billing.md → E-invoices, ADR 0103).
 * `en16931`: ZUGFeRD / Factur-X, embedded in the PDF. `xrechnung`: XRechnung 3.0 for public bodies. A pure
 * function of the frozen snapshot, so the same invoice always gives the same file.
 */
export type EinvoiceProfile = 'en16931' | 'xrechnung';

/** Texts in the invoice's language. */
export interface EinvoiceTexts {
  /** The VAT exemption reason of a 0 % line; the details are in the note. */
  exempt: string;
  /** §19 UStG. */
  smallBusiness: string;
}

const GUIDELINE: Record<EinvoiceProfile, string> = {
  en16931: 'urn:cen.eu:en16931:2017',
  xrechnung: 'urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0',
};

/** UN/ECE Recommendation 20/21. */
const UNIT: Record<InvoiceUnit, string> = {
  piece: 'H87',
  person: 'IE',
  hour: 'HUR',
  day: 'DAY',
  kg: 'KGM',
  litre: 'LTR',
  flat: 'LS',
};

/** 380 commercial invoice; 384 corrected invoice (the BMF letter of 15 Oct 2026, Rn. 20 f.). */
const TYPE = { invoice: '380', credit_note: '384' } as const;

export function einvoiceXml(
  doc: InvoiceDocument,
  profile: EinvoiceProfile,
  texts: EinvoiceTexts,
): string {
  const { seller, buyer } = doc;
  const credit = doc.kind === 'credit_note';
  /** A credit note takes back: its quantities and amounts are negative. */
  const signed = (value: string) => {
    const d = new Decimal(value);
    return (credit && !d.isZero() ? d.negated() : d).toFixed(2);
  };
  const quantity = (value: string) => {
    const d = new Decimal(value);
    return (credit ? d.negated() : d).toString();
  };
  const exempt = (rate: string) => doc.smallBusiness || new Decimal(rate).isZero();
  const reason = doc.smallBusiness ? texts.smallBusiness : texts.exempt;
  const category = (rate: string) => (exempt(rate) ? 'E' : 'S');

  const notes = [
    doc.note,
    // Readers of the data alone learn why there is no VAT.
    doc.smallBusiness ? texts.smallBusiness : null,
  ].filter((n): n is string => !!n);

  const address = (a: { street: string; postalCode: string; city: string; country: string }) =>
    wrap(
      'ram:PostalTradeAddress',
      el('ram:PostcodeCode', a.postalCode) +
        el('ram:LineOne', a.street) +
        el('ram:CityName', a.city) +
        el('ram:CountryID', a.country),
    );
  const email = (value: string | null | undefined) =>
    value ? wrap('ram:URIUniversalCommunication', el('ram:URIID', value, { schemeID: 'EM' })) : '';
  const registration = (id: string | null | undefined, scheme: 'VA' | 'FC') =>
    id ? wrap('ram:SpecifiedTaxRegistration', el('ram:ID', id, { schemeID: scheme })) : '';

  // The seller: without a VAT ID, EN 16931 (BR-CO-26) still wants an identifier; the tax number serves.
  const sellerParty = wrap(
    'ram:SellerTradeParty',
    (seller.vatId || !seller.taxNumber ? '' : el('ram:ID', seller.taxNumber)) +
      el('ram:Name', seller.legalName) +
      (seller.email || seller.phone
        ? wrap(
            'ram:DefinedTradeContact',
            el('ram:PersonName', seller.legalName) +
              (seller.phone
                ? wrap(
                    'ram:TelephoneUniversalCommunication',
                    el('ram:CompleteNumber', seller.phone),
                  )
                : '') +
              (seller.email
                ? wrap('ram:EmailURIUniversalCommunication', el('ram:URIID', seller.email))
                : ''),
          )
        : '') +
      address(seller) +
      email(seller.email) +
      registration(seller.vatId, 'VA') +
      registration(seller.taxNumber, 'FC'),
  );
  const buyerParty = wrap(
    'ram:BuyerTradeParty',
    el('ram:ID', buyer.number) +
      el('ram:Name', buyer.name) +
      (buyer.contact ? wrap('ram:DefinedTradeContact', el('ram:PersonName', buyer.contact)) : '') +
      address(buyer) +
      email(buyer.email) +
      registration(buyer.vatId, 'VA'),
  );

  const lines = doc.lines
    .map((line, i) =>
      wrap(
        'ram:IncludedSupplyChainTradeLineItem',
        wrap('ram:AssociatedDocumentLineDocument', el('ram:LineID', String(i + 1))) +
          wrap('ram:SpecifiedTradeProduct', el('ram:Name', line.description)) +
          wrap(
            'ram:SpecifiedLineTradeAgreement',
            wrap(
              'ram:NetPriceProductTradePrice',
              el('ram:ChargeAmount', new Decimal(line.unitPrice).toFixed(2)),
            ),
          ) +
          wrap(
            'ram:SpecifiedLineTradeDelivery',
            el('ram:BilledQuantity', quantity(line.quantity), { unitCode: UNIT[line.unit] }),
          ) +
          wrap(
            'ram:SpecifiedLineTradeSettlement',
            wrap(
              'ram:ApplicableTradeTax',
              el('ram:TypeCode', 'VAT') +
                el('ram:CategoryCode', category(line.taxRate)) +
                el('ram:RateApplicablePercent', new Decimal(line.taxRate).toFixed(2)),
            ) +
              wrap(
                'ram:SpecifiedTradeSettlementLineMonetarySummation',
                el('ram:LineTotalAmount', signed(line.net)),
              ),
          ),
      ),
    )
    .join('');

  // One breakdown per rate; exempt rates (one: 0 %) as category E with the reason.
  const taxes = doc.byRate
    .map((r) =>
      wrap(
        'ram:ApplicableTradeTax',
        el('ram:CalculatedAmount', signed(r.vat)) +
          el('ram:TypeCode', 'VAT') +
          (exempt(r.taxRate) ? el('ram:ExemptionReason', reason) : '') +
          el('ram:BasisAmount', signed(r.net)) +
          el('ram:CategoryCode', category(r.taxRate)) +
          el('ram:RateApplicablePercent', new Decimal(r.taxRate).toFixed(2)),
      ),
    )
    .join('');

  const day = (value: string) =>
    el('udt:DateTimeString', value.replaceAll('-', ''), { format: '102' });
  const period = doc.serviceTo !== null && doc.serviceTo !== doc.serviceFrom;
  const delivery = wrap(
    'ram:ApplicableHeaderTradeDelivery',
    period
      ? ''
      : wrap(
          'ram:ActualDeliverySupplyChainEvent',
          wrap('ram:OccurrenceDateTime', day(doc.serviceFrom)),
        ),
  );

  const payment = seller.iban
    ? wrap(
        'ram:SpecifiedTradeSettlementPaymentMeans',
        el('ram:TypeCode', '58') +
          wrap(
            'ram:PayeePartyCreditorFinancialAccount',
            el('ram:IBANID', seller.iban) +
              (seller.bankHolder ? el('ram:AccountName', seller.bankHolder) : ''),
          ) +
          (seller.bic
            ? wrap('ram:PayeeSpecifiedCreditorFinancialInstitution', el('ram:BICID', seller.bic))
            : ''),
      )
    : '';

  const settlement = wrap(
    'ram:ApplicableHeaderTradeSettlement',
    (seller.iban ? el('ram:PaymentReference', doc.number) : '') +
      el('ram:InvoiceCurrencyCode', doc.currency) +
      payment +
      taxes +
      (period
        ? wrap(
            'ram:BillingSpecifiedPeriod',
            wrap('ram:StartDateTime', day(doc.serviceFrom)) +
              wrap('ram:EndDateTime', day(doc.serviceTo!)),
          )
        : '') +
      (doc.dueDate
        ? wrap('ram:SpecifiedTradePaymentTerms', wrap('ram:DueDateDateTime', day(doc.dueDate)))
        : '') +
      wrap(
        'ram:SpecifiedTradeSettlementHeaderMonetarySummation',
        el('ram:LineTotalAmount', signed(doc.net)) +
          el('ram:TaxBasisTotalAmount', signed(doc.net)) +
          el('ram:TaxTotalAmount', signed(doc.vat), { currencyID: doc.currency }) +
          el('ram:GrandTotalAmount', signed(doc.gross)) +
          el('ram:DuePayableAmount', signed(doc.gross)),
      ) +
      (doc.corrects
        ? wrap(
            'ram:InvoiceReferencedDocument',
            el('ram:IssuerAssignedID', doc.corrects.number) +
              wrap('ram:FormattedIssueDateTime', qdt(doc.corrects.issueDate)),
          )
        : ''),
  );

  const body =
    wrap(
      'rsm:ExchangedDocumentContext',
      (profile === 'xrechnung'
        ? wrap(
            'ram:BusinessProcessSpecifiedDocumentContextParameter',
            el('ram:ID', 'urn:fdc:peppol.eu:2017:poacc:billing:01:1.0'),
          )
        : '') +
        wrap('ram:GuidelineSpecifiedDocumentContextParameter', el('ram:ID', GUIDELINE[profile])),
    ) +
    wrap(
      'rsm:ExchangedDocument',
      el('ram:ID', doc.number) +
        el('ram:TypeCode', TYPE[doc.kind]) +
        wrap('ram:IssueDateTime', day(doc.issueDate)) +
        notes.map((n) => wrap('ram:IncludedNote', el('ram:Content', n))).join(''),
    ) +
    wrap(
      'rsm:SupplyChainTradeTransaction',
      lines +
        wrap(
          'ram:ApplicableHeaderTradeAgreement',
          (buyer.buyerReference ? el('ram:BuyerReference', buyer.buyerReference) : '') +
            sellerParty +
            buyerParty,
        ) +
        delivery +
        settlement,
    );

  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<rsm:CrossIndustryInvoice' +
    ' xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100"' +
    ' xmlns:qdt="urn:un:unece:uncefact:data:standard:QualifiedDataType:100"' +
    ' xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100"' +
    ' xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100">' +
    body +
    '</rsm:CrossIndustryInvoice>\n'
  );
}

const qdt = (value: string) =>
  el('qdt:DateTimeString', value.replaceAll('-', ''), { format: '102' });

/** An element holding text: escaped, and characters XML can't hold dropped. */
function el(name: string, text: string, attributes: Record<string, string> = {}): string {
  return wrap(name, escape(text), attributes);
}

/** An element holding elements. */
function wrap(name: string, inner: string, attributes: Record<string, string> = {}): string {
  const attrs = Object.entries(attributes)
    .map(([key, value]) => ` ${key}="${escape(value)}"`)
    .join('');
  return `<${name}${attrs}>${inner}</${name}>`;
}

/** What XML 1.0 can't hold. */
// eslint-disable-next-line no-control-regex -- the point: drop the control characters XML 1.0 forbids.
const XML_UNSAFE = /[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu;

function escape(value: string): string {
  return value
    .replace(XML_UNSAFE, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

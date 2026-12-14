# ADR 0103: E-invoices (ZUGFeRD and XRechnung)

- Status: accepted (2026-12-14)
- Builds on: [ADR 0102](0102-invoices-and-credit-notes.md)

## Context

Step 3 of [billing](../modules/billing.md). From 1 January 2027 businesses above €800,000 yearly turnover must issue
e-invoices to other German businesses, from 2028 everyone (§14 UStG, §27 (38) UStG). An e-invoice is structured data
after EN 16931; a PDF alone is not one. Public bodies have wanted XRechnung for longer (ERechV). The BMF letter of
15 October 2026 adds: corrections of a mandatory e-invoice must be e-invoices with a correction type, but which type
is not fixed yet, so any practical one is accepted (Rn. 20 f.); a business-rule error still leaves an e-invoice in
the sense of the VAT law, a format error does not (Rn. 22 f.).

## Decisions

1. **One CII builder, two profiles.** `einvoice-xml.ts` turns the frozen snapshot that also draws the PDF into
   UN/CEFACT CII: EN 16931 (ZUGFeRD / Factur-X) or XRechnung 3.0. A pure function, no dependency.
2. **ZUGFeRD for everyone.** Every PDF issued with `billing.einvoice` is PDF/A-3b and carries `factur-x.xml` with the
   Factur-X XMP metadata (pdfkit). People read the PDF, software the data; one file.
3. **XRechnung per customer** (`einvoice_format`), for public bodies: the XML next to the PDF, in the email and at
   `:id/xml`. It needs more (BR-DE-*): both email addresses, the seller's phone and IBAN, the Leitweg-ID. Issuing
   names what is missing instead of making a file that would be rejected.
4. **Credit notes are type 384** (corrected invoice) with negative quantities and amounts, naming the invoice (BG-3).
   381 would also do; 384 says what it is, and the letter accepts it for now. To be confirmed by the tax adviser.
5. **0 % is category E** with a fixed reason pointing to the note, which must say why (issuing checks); §19 UStG is E
   with the small-business sentence. Reverse charge (AE), intra-EU (K) and export (G) are not offered yet.
6. **The format is part of the buyer snapshot**, written only when an e-invoice is made. So the file can always be
   explained from what was stored, a later change of the customer changes nothing, and a credit note follows its
   invoice. Invoices issued before stay plain PDFs: issued files never change.
7. **Checked with the official tools**, run locally: the KoSIT validator 1.6.3 with the XRechnung configuration of
   2026-08-31 (all samples: no errors, no warnings) and Mustang 2.27 with veraPDF (PDF/A-3b compliant, ZUGFeRD valid).
   The api tests check structure and sums; the validators are not part of CI (Java, large downloads).

## Consequences

- Nothing is sent through Peppol or government portals; users upload an XRechnung there themselves.
- Receiving e-invoices is not built: an email inbox is enough for that by law.
- For a service over several days the delivery element stays empty (BillingSpecifiedPeriod carries the dates); Mustang
  warns about that (PEPPOL-EN16931-R008), KoSIT does not.
- XRechnung 3.0 is valid until at least 31 July 2027; 4.0 (expected spring 2027) will need an update.
- The tax adviser should open one invoice, one credit note and one XRechnung in their software before real use.

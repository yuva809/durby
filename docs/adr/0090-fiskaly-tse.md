# ADR 0090: Fiscal signing with fiskaly SIGN DE (cloud TSE), step 1

- Status: accepted (step 1 of 3; no live use in Germany before a tax advisor signs off)
- Date: 2026-12-02
- Spec: [fiscal](../modules/fiscal.md). Follows [ADR 0016](0016-table-service-before-tse.md) (guest checks are not
  receipts until the TSE exists). Requirements: docs/meroims/docs/pos/08-german-compliance-workstream.md.

## Context

German tills must sign every business transaction with a certified TSE and print receipts with the §6 KassenSichV
fields (§146a AO). Durby had table service and guest checks but no payment, receipt or TSE.

## Decisions

1. **fiskaly SIGN DE v2 (cloud TSE), on Durby's own fiskaly account.** Each location gets a managed fiskaly
   organization with its own API key (Management API v0), one TSS, and one client (its till). Restaurants never
   deal with fiskaly. Several tills per location come with a till concept later.
2. **Setup is resumable**: every step is saved as it succeeds (organization, key, TSS, admin PIN, initialization,
   client); calling it again continues. TSS and client ids are chosen by Durby, so retries create nothing twice.
   The location's fiskaly secret and the TSS admin PIN are sealed with AES-256-GCM under `FISCAL_ENCRYPTION_KEY`.
3. **Signing points**: a kitchen/bar ticket is signed as an order (`standard_v1.order`) by an outbox handler, never
   blocking the waiter; checkout signs the receipt (`standard_v1.receipt`, amounts per VAT rate and per payment type)
   synchronously so the printout carries the signature. A transaction row is written first with the exact payload
   and Durby's tx id; start (revision 1) and finish (revision 2) follow. Network errors keep it pending and queue a
   delayed retry (1, 2, 4 … minutes, at most an hour); the receipt then prints "TSE ausgefallen" and is signed later.
4. **Immutability**: receipts and payments are append-only (no UPDATE/DELETE for the app role, statement triggers);
   a fiscal transaction can be updated only until it is signed, then a row trigger refuses any change; never deleted.
5. **Permissions without new keys**: switching on uses `platform.settings.manage`; checkout `pos.bills.print`.
6. **Off unless configured**: without `FISKALY_API_KEY`, `FISKALY_API_SECRET` and `FISCAL_ENCRYPTION_KEY` the module
   answers `fiscal.not_configured`. Tests and local work use an in-memory fake with the same lifecycle rules.

## Open (VERIFY against the fiskaly test environment / tax advisor)

- SIGN DE names beyond the documented examples: `REDUCED_1` (7 %), `NON_CASH` (card); time and signature formats are
  normalised in code.
- Receipt layout and wording (§6 KassenSichV), the QR code layout, ELSTER registration data.

## Next steps

- Step 2 (done, [ADR 0091](0091-fiscal-storno-cash-training.md)): storno receipts, cash in/out, training, outage view.
- Step 3: daily closing (Kassenabschluss) and DSFinV-K export via fiskaly.

# ADR 0114: A slow TSE never holds up or repeats a booking

- Status: accepted (2027-01-02)
- Date: 2027-01-02
- Spec: [fiscal](../modules/fiscal.md) → Slow TSE. Extends [ADR 0090](0090-fiskaly-tse.md) §3,
  [ADR 0014](0014-idempotency.md) §6 and [ADR 0013](0013-outbox.md) §5.

## Context

A booking at the till (sale, storno, refund, voucher, cash in/out) committed first and was then signed inside a second
database transaction that waited for fiskaly. A transaction ends after 5 s, one fiskaly call may take 15 s. With a slow TSE
the request ended in `503 platform.busy` although the booking was made, and the same limit applied in the background.

fiskaly's guidance (workspace.fiskaly.com, Error and Timeout Handling): 3 to 5 s for transaction calls, adjustable by the
operator; checkout must go on without a signature, with a note on the receipt.

## Decisions

1. **No database transaction while fiskaly is asked at the till.** The booking commits; signing reads, asks, and writes in
   short steps of their own. Two tries at once are safe: fiskaly answers both the same, the first answer is stored.
2. **After the commit the answer is always the booking.** Slow, down or refused only means `tseFailed: true`.
3. **The wait is a setting**, `pos.tseWaitSeconds` (default 5, 2 to 15, all scopes), for start and finish together.
4. **The answer is stored with the booking** (`completion: 'transaction'`, CLAUDE.md rule 8), as a _provisional_ one the
   interceptor replaces by the signed receipt.
5. **Background tries get 30 s in a 40 s transaction** (`@OnEvent` `timeoutMs`), so a TSE too slow for the till still signs.
6. **A refusal is checked before it counts.** fiskaly may have finished the transaction while its answer was lost: Durby
   reads it back and keeps that signature. Only a transaction the TSE has not finished is marked failed.

_Rejected:_ a longer transaction limit at the till: every waiting payment would hold one of the api's few connections, and a
slow TSE would slow down everything else. _Rejected:_ never signing at the till: the printed receipt should carry the signature.

## Consequences

- With a TSE often slower than the setting, more receipts print "TSE ausgefallen"; the owner can raise it.
- A slow TSE can keep worker slots busy for up to 30 s each.
- No migration. Bookings made twice before this change are not touched.
- Open: checked with the fake only; the behaviours marked VERIFY in the spec need fiskaly's test environment.

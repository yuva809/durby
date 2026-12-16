# ADR 0094: Backup retention for fiscal records

- Status: accepted
- Date: 2026-12-04

## Context

With the TSE (ADR 0090–0093) Durby holds records that must be kept 10 years from the end of the calendar year
(§147 AO, GoBD): receipts, payments, cash movements, closings, TSE transactions. The nightly backup
(ADR 0004, `infra/staging/bin/backup.sh`) kept only 7 days.

## Decision

- The first successful backup of each month is also copied to an archive folder on the Storage Box
  (`BACKUP_ARCHIVE_REMOTE`, default `<BACKUP_RCLONE_REMOTE>-archive`). If the 1st fails, the next success that month
  is archived.
- The archive is a sibling of the daily folder, not inside it, because the daily 7-day retention deletes recursively.
- Archived dumps are deleted after 11 years (4018 days), which covers 10 years from the end of any calendar year.
- Same encryption (age). The private key must be kept, offline and in two places, for as long as the archive.
- `restore.sh` fetches names from the archive too; the monthly `restore.sh verify` stays the restore test.

## Consequences

- About 12 dumps a year per stack on the Storage Box; size grows with the data.
- Deleting a tenant (`scripts/wipe`) does not remove it from archived dumps; that is intended for fiscal data and
  must be said in the privacy terms.
- Recommended, outside the repo: Storage Box snapshots so the server's key cannot delete the archive.
- The DSFinV-K and TSE exports remain the primary audit data; the archive keeps them reproducible.

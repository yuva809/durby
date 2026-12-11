-- Tickets printed by the ordering device (ADR 0104): while the api couldn't be reached, the device that took an order
-- printed its kitchen and bar tickets itself. At sync the api stores one row per printer that device printed on, as
-- printed (or needs check when it may have printed), claimed by the sender, and queues no job for that printer. This
-- column tells those rows from jobs a till claimed and printed. Expand only: a new column with a default, which the
-- previous release ignores (it never writes it, and reads such rows as ordinary printed or needs-check jobs). No new
-- CHECK: those rows already satisfy pos_print_jobs_lifecycle_check (claimed_at, claimed_by_user_id, completed_at set).

-- AlterTable
ALTER TABLE "pos_print_jobs" ADD COLUMN "printed_on_device" BOOLEAN NOT NULL DEFAULT false;

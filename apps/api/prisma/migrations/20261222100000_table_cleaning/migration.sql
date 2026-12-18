-- Table states (docs/modules/pos.md → Table states): a closed table waits for Cleaned while
-- pos.tableCleaning is on. Expand-only: older releases ignore the column (ADR 0004).
ALTER TABLE "dining_tables" ADD COLUMN "needs_cleaning_since" TIMESTAMPTZ(6);

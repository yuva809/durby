-- Bookings from other channels (ADR 0109). Expand only: both columns are nullable, the previous release ignores them.
ALTER TABLE "reservations"
  ADD COLUMN "channel" TEXT,
  ADD COLUMN "external_ref" TEXT;

-- A reference belongs to a channel.
ALTER TABLE "reservations"
  ADD CONSTRAINT "reservations_channel_check" CHECK (
    ("channel" IS NULL OR char_length("channel") BETWEEN 1 AND 30)
    AND ("external_ref" IS NULL OR ("channel" IS NOT NULL AND char_length("external_ref") BETWEEN 1 AND 60))
  );

-- One booking per confirmation number of a channel at a location; bookings without one never collide (NULLs).
CREATE UNIQUE INDEX "reservations_channel_external_ref_key"
  ON "reservations"("tenant_id", "location_id", "channel", "external_ref");

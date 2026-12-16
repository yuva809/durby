-- Device registry (ADR 0100). Expand only.

ALTER TYPE "refresh_token_revoke_reason" ADD VALUE 'device_signed_out';

ALTER TABLE "refresh_tokens" ADD COLUMN "device_key_hash" TEXT;
CREATE INDEX "refresh_tokens_device_key_hash_idx" ON "refresh_tokens"("device_key_hash");

CREATE TABLE "devices" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "key_hash" TEXT NOT NULL,
    "name" TEXT,
    "browser" TEXT NOT NULL,
    "system" TEXT NOT NULL,
    "last_user_id" UUID NOT NULL,
    "last_seen_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "devices_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "devices_tenant_id_id_key" ON "devices"("tenant_id", "id");
CREATE UNIQUE INDEX "devices_tenant_id_key_hash_key" ON "devices"("tenant_id", "key_hash");
CREATE INDEX "devices_tenant_id_last_seen_at_idx" ON "devices"("tenant_id", "last_seen_at");

ALTER TABLE "devices" ADD CONSTRAINT "devices_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Row-level security (ADR 0005).
ALTER TABLE "devices" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "devices" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "devices"
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

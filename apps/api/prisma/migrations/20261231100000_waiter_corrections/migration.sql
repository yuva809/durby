-- ADR 0110: a reason for cancelled items, and refunding paid receipts as its own permission.
--
-- Expand only (ADR 0004): one nullable column and added rows (ON CONFLICT DO NOTHING), so running the data part again
-- changes nothing, and the previous release ignores both after a rollback.

ALTER TABLE "pos_kitchen_tickets" ADD COLUMN "reason" TEXT;
ALTER TABLE "pos_kitchen_tickets" ADD CONSTRAINT "pos_kitchen_tickets_reason_check"
  CHECK ("reason" IS NULL OR ("kind" = 'void' AND char_length("reason") BETWEEN 1 AND 40));

-- Until now pos.bills.cancel also allowed storno and refund of a paid receipt. Whoever holds it in a custom role, or
-- was given or refused it personally, gets the same for pos.receipts.refund. Built-in roles get theirs from
-- SYSTEM_ROLE_GRANTS (packages/shared). Per tenant with app.tenant_id set, so FORCE ROW LEVEL SECURITY stays on. One
-- audit row per organization that got rows (actor `migration`), with the count only: no personal data.
DO $$
DECLARE
  org RECORD;
  added INTEGER;
  total INTEGER;
BEGIN
  FOR org IN SELECT "id" FROM "organizations" ORDER BY "id" LOOP
    PERFORM set_config('app.tenant_id', org."id"::text, true);

    INSERT INTO "role_permissions" ("tenant_id", "role_id", "permission_key")
    SELECT "tenant_id", "role_id", 'pos.receipts.refund'
    FROM "role_permissions"
    WHERE "tenant_id" = org."id" AND "permission_key" = 'pos.bills.cancel'
    ON CONFLICT ("tenant_id", "role_id", "permission_key") DO NOTHING;
    GET DIAGNOSTICS total = ROW_COUNT;

    INSERT INTO "membership_permissions" ("tenant_id", "membership_id", "permission_key", "effect")
    SELECT "tenant_id", "membership_id", 'pos.receipts.refund', "effect"
    FROM "membership_permissions"
    WHERE "tenant_id" = org."id" AND "permission_key" = 'pos.bills.cancel'
    ON CONFLICT ("tenant_id", "membership_id", "permission_key") DO NOTHING;
    GET DIAGNOSTICS added = ROW_COUNT;
    total := total + added;

    INSERT INTO "invitation_permissions" ("tenant_id", "invitation_id", "permission_key", "effect")
    SELECT "tenant_id", "invitation_id", 'pos.receipts.refund', "effect"
    FROM "invitation_permissions"
    WHERE "tenant_id" = org."id" AND "permission_key" = 'pos.bills.cancel'
    ON CONFLICT ("tenant_id", "invitation_id", "permission_key") DO NOTHING;
    GET DIAGNOSTICS added = ROW_COUNT;
    total := total + added;

    CONTINUE WHEN total = 0;
    INSERT INTO "audit_logs"
      ("tenant_id", "actor_type", "actor_system", "action", "entity_type", "entity_id", "before", "after")
    VALUES
      (org."id", 'system', 'migration', 'platform.permission_keys.added', 'organization', org."id",
       NULL, jsonb_build_object('id', org."id", 'rowsAdded', total));
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END
$$;

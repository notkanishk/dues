-- The templates a Claim's form was made with (tasks 4.8f, owner Q9). Additive and nullable: no backfill (a Claim attached
-- before this has none), and it re-runs harmlessly.
ALTER TABLE "claims" ADD COLUMN IF NOT EXISTS "template_copy" jsonb;

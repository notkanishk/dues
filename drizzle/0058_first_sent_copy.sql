-- The template copy a Claim was first sent with (tasks 4.8f, owner 29 Dec 2026). Additive and nullable: no backfill (prod held no
-- claims when it shipped), and it re-runs harmlessly. Its one writer is the ClaimSubmitted fold.
ALTER TABLE "claims" ADD COLUMN IF NOT EXISTS "first_sent_copy" jsonb;

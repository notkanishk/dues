-- The form's digest for stale_form (tasks 4.8m). bills.landed_by_move stays (unused since owner Q6, gone from the schema):
-- the old worker and a rolled-back build still select it, so its DROP waits for a later migration (tasks 8.7).
ALTER TABLE "claims" ADD COLUMN IF NOT EXISTS "form_digest" text;

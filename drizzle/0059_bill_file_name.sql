-- The file name a Bill's Claimant gives on the claim page (tasks 4.8i/4.8j, NameBillFile), stored as typed. Additive and
-- nullable, no default, no backfill (prod held no claims when it shipped; null is the usual name), and it re-runs harmlessly.
-- File names join the lines' digest (linesDigest), so a form made before this ships no longer matches its draft: make it again.
ALTER TABLE "bills" ADD COLUMN IF NOT EXISTS "file_name" text;--> statement-breakpoint
ALTER TABLE "bills" DROP CONSTRAINT IF EXISTS "bills_file_name";--> statement-breakpoint
ALTER TABLE "bills" ADD CONSTRAINT "bills_file_name" CHECK ("bills"."file_name" is null or (btrim("bills"."file_name") <> '' and char_length("bills"."file_name") <= 500));

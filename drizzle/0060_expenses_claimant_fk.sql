-- Task 2.7 (owner, 29 Dec 2026): every Payment names a real person, and a person with Payments is never deleted (RESTRICT,
-- never cascade). Checked before it shipped: no Payment without its person, on prod or dev. Re-runs harmlessly.
ALTER TABLE "expenses" DROP CONSTRAINT IF EXISTS "expenses_claimant_id_claimants_id_fk";--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_claimant_id_claimants_id_fk" FOREIGN KEY ("claimant_id") REFERENCES "public"."claimants"("id") ON DELETE restrict ON UPDATE no action;

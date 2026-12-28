-- The form's digest for stale_form (tasks 4.8m), and the contract half of landed_by_move, unused since owner Q6 (tasks 8.7).
ALTER TABLE "claims" ADD COLUMN IF NOT EXISTS "form_digest" text;--> statement-breakpoint
ALTER TABLE "bills" DROP COLUMN IF EXISTS "landed_by_move";

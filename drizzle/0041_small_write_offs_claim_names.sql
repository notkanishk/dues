-- Additive. claim_names: every name ever given to a Claimant's Claim, so {n} never gives one again whatever deleted its Claim;
-- filled from the names Claims hold now. write_offs.small_write_off: a "Close the order?" write-off under ₹10, its Undo's.
CREATE TABLE "claim_names" (
	"claimant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"month" text NOT NULL,
	"given_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "claim_names_claimant_id_name_pk" PRIMARY KEY("claimant_id","name")
);
--> statement-breakpoint
ALTER TABLE "write_offs" ADD COLUMN "small_write_off" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "write_offs" ADD CONSTRAINT "write_offs_small_write_off" CHECK (not "write_offs"."small_write_off" or "write_offs"."close_reason" = 'written_off');--> statement-breakpoint
INSERT INTO "claim_names" ("claimant_id", "name", "month", "given_at") SELECT "claimant_id", "name", "name_month", "created_at" FROM "claims" WHERE "name" IS NOT NULL ON CONFLICT DO NOTHING;

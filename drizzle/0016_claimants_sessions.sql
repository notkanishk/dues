-- Additive. Claimants keyed on the Zitadel subject, and server-side sessions holding only a token hash (ADR 0010).
-- New tables only; no existing claimant_id column gains a foreign key yet (see the note in src/db/schema.ts).
CREATE TABLE "claimants" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"sub" text NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"time_zone" text DEFAULT 'Asia/Kolkata' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "claimants_sub_unique" UNIQUE("sub")
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"claimant_id" uuid NOT NULL,
	"roles" text[] NOT NULL,
	"source" text NOT NULL,
	"zitadel_expires_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	CONSTRAINT "sessions_source" CHECK (("sessions"."source" = 'zitadel' and "sessions"."zitadel_expires_at" is not null) or ("sessions"."source" = 'demo' and "sessions"."zitadel_expires_at" is null))
);
--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_claimant_id_claimants_id_fk" FOREIGN KEY ("claimant_id") REFERENCES "public"."claimants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sessions_claimant_id_idx" ON "sessions" USING btree ("claimant_id");
CREATE TABLE "push_subscriptions" (
	"endpoint" text PRIMARY KEY NOT NULL,
	"claimant_id" uuid NOT NULL,
	"p256dh" text NOT NULL,
	"auth" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "claimants" ADD COLUMN "nudge_at" text DEFAULT '09:00' NOT NULL;--> statement-breakpoint
ALTER TABLE "claimants" ADD COLUMN "nudged_on" date;--> statement-breakpoint
ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscriptions_claimant_id_claimants_id_fk" FOREIGN KEY ("claimant_id") REFERENCES "public"."claimants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "push_subscriptions_claimant_id_idx" ON "push_subscriptions" USING btree ("claimant_id");--> statement-breakpoint
ALTER TABLE "claimants" ADD CONSTRAINT "claimants_nudge_at" CHECK ("claimants"."nudge_at" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
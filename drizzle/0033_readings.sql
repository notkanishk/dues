CREATE TABLE "readings" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"paperless_id" integer NOT NULL,
	"checksum" text NOT NULL,
	"extractor" text NOT NULL,
	"model" text NOT NULL,
	"version" text NOT NULL,
	"family" text NOT NULL,
	"by" text NOT NULL,
	"claimant_id" uuid NOT NULL,
	"extraction" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "readings_one_per_reader" UNIQUE("paperless_id","extractor","model","version"),
	CONSTRAINT "readings_by" CHECK ("readings"."by" in ('provider', 'claude_code'))
);
--> statement-breakpoint
ALTER TABLE "bills" ADD COLUMN "vendor" text;--> statement-breakpoint
ALTER TABLE "bills" ADD COLUMN "gstin" text;--> statement-breakpoint
ALTER TABLE "bills" ADD COLUMN "confirmed_fields" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "bills" ADD CONSTRAINT "bills_confirmed_fields" CHECK ("bills"."confirmed_fields" <@ array['total', 'date', 'billNo', 'vendor', 'gstin']::text[]);
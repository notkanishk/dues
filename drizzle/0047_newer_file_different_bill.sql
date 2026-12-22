-- Additive (22 Dec 2026): a newer file for a Bill's document (owner P13, N11) and an admin's "It's a different bill"
-- (owner P5a). New nullable columns and false defaults only; no existing row changes. The readings key widens to the
-- file, so a newer file of a document is read on its own (every existing row stays unique).
ALTER TABLE "readings" DROP CONSTRAINT "readings_one_per_reader";--> statement-breakpoint
ALTER TABLE "bills" ADD COLUMN "different_by" uuid;--> statement-breakpoint
ALTER TABLE "bills" ADD COLUMN "different_for" jsonb;--> statement-breakpoint
ALTER TABLE "bills" ADD COLUMN "different_notice" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "document_problems" ADD COLUMN "different_by" uuid;--> statement-breakpoint
ALTER TABLE "document_problems" ADD COLUMN "different_for" jsonb;--> statement-breakpoint
ALTER TABLE "document_problems" ADD COLUMN "claimant_id" uuid;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "version" integer;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "newer" jsonb;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "set_aside" text;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "reread" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "readings" ADD CONSTRAINT "readings_one_per_reader" UNIQUE("paperless_id","checksum","extractor","model","version");

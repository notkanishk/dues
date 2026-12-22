-- Additive (owner P13, N11; 22 Dec 2026): a newer file for a Bill's document. No existing row changes; the readings key
-- widens to the file, so a newer file of a document is read on its own (every existing row stays unique).
ALTER TABLE "readings" DROP CONSTRAINT "readings_one_per_reader";--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "version" integer;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "newer" jsonb;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "kept_first" text;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "reread" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "readings" ADD CONSTRAINT "readings_one_per_reader" UNIQUE("paperless_id","checksum","extractor","model","version");
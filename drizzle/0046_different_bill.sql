-- Additive (owner P5a, 22 Dec 2026): "It's a different bill: add it". New nullable columns and a false default only.
ALTER TABLE "bills" ADD COLUMN "different_by" uuid;--> statement-breakpoint
ALTER TABLE "bills" ADD COLUMN "different_notice" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "document_problems" ADD COLUMN "different_by" uuid;
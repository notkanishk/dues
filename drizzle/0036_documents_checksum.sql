-- Additive. paperless's SHA-256 of each taken document (ADR 0002), for the duplicate guard's same-file rule; null before this.
ALTER TABLE "documents" ADD COLUMN "checksum" text;--> statement-breakpoint
CREATE INDEX "documents_checksum_idx" ON "documents" USING btree ("checksum");
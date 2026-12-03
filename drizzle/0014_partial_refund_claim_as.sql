-- Additive. How a partial Refund's Bill is claimed (owner decision O4): net of it (the default) or in full.
-- A partial Refund recorded before this migration is claimed net, the default; then the check holds for every row.
-- Touches refunds only, never audit_log.
ALTER TABLE "refunds" ADD COLUMN "claim_as" text;--> statement-breakpoint
UPDATE "refunds" SET "claim_as" = 'net' WHERE "reason" = 'partial';--> statement-breakpoint
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_claim_as" CHECK (("refunds"."reason" = 'partial') = ("refunds"."claim_as" is not null) and "refunds"."claim_as" in ('net', 'full'));

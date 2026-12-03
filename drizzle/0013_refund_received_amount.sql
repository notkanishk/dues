-- Additive. A Refund's amount actually received (owner decision A3), beside amount_paise, which stays what was expected.
-- A Refund received before this migration received what was expected: back-filled so, then the check holds for every row.
-- Touches refunds only, never audit_log.
ALTER TABLE "refunds" ADD COLUMN "received_paise" bigint;--> statement-breakpoint
UPDATE "refunds" SET "received_paise" = "amount_paise" WHERE "refunded_on" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_received" CHECK (("refunds"."refunded_on" is null) = ("refunds"."received_paise" is null) and "refunds"."received_paise" > 0);

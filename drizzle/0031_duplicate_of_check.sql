ALTER TABLE "expenses" DROP CONSTRAINT "expenses_duplicate_of";--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "duplicate_kept_paise" bigint;--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "duplicate_moved" integer;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_duplicate_of" CHECK ("expenses"."duplicate_of" is null or "expenses"."closed_reason" is not distinct from 'duplicate');
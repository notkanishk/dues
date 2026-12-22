ALTER TABLE "bills" ADD COLUMN "sent_cover_paise" bigint;--> statement-breakpoint
ALTER TABLE "bills" ADD COLUMN "entry_taken_paise" bigint;--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "removed_by_move_of" uuid;--> statement-breakpoint
ALTER TABLE "bills" ADD CONSTRAINT "bills_sent_cover" CHECK ("bills"."sent_cover_paise" is null or "bills"."sent_cover_paise" > 0);--> statement-breakpoint
ALTER TABLE "bills" ADD CONSTRAINT "bills_entry_taken" CHECK ("bills"."entry_taken_paise" is null or "bills"."entry_taken_paise" >= 0);
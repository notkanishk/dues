ALTER TABLE "bills" ADD COLUMN "paid_more_reason" text;--> statement-breakpoint
ALTER TABLE "bills" ADD COLUMN "paid_more_for_paise" bigint;--> statement-breakpoint
ALTER TABLE "bills" ADD COLUMN "sent_paid_more_paise" bigint;--> statement-breakpoint
ALTER TABLE "bills" ADD CONSTRAINT "bills_paid_more_reason" CHECK (char_length("bills"."paid_more_reason") between 1 and 80);--> statement-breakpoint
ALTER TABLE "bills" ADD CONSTRAINT "bills_paid_more_for" CHECK ("bills"."paid_more_for_paise" is null or ("bills"."paid_more_for_paise" > 0 and "bills"."paid_more_reason" is not null));--> statement-breakpoint
ALTER TABLE "bills" ADD CONSTRAINT "bills_sent_paid_more" CHECK ("bills"."sent_paid_more_paise" is null or ("bills"."sent_paid_more_paise" > 0 and "bills"."paid_more_reason" is not null));
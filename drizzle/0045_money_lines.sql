-- Additive (PR #83, money lines, 15-22 Dec 2026): what a sent line covers (sent_cover_paise, owner N17), an own line
-- Claimed without a bill moved off its entry and its home (home_expense_id, owner P6), the amount a person gave such a
-- line as its ceiling (person_amount_paise, fix round 4), and the bill whose Move removed an Expense (removed_by_move_of,
-- owner N8). Replaces the branch's 0044_money_lines_sent_and_moved and 0045_money_line_home, made again after main's
-- 0044_reader_signed_out: no database outside scratch ever ran those two except dev, which held 0 bills.
-- The one backfill: an entry's own No bill already below its Payment keeps that amount as its ceiling, so no later
-- derivation raises an amount a person gave it before this column existed. No other existing row changes.
ALTER TABLE "bills" ADD COLUMN "sent_cover_paise" bigint;--> statement-breakpoint
ALTER TABLE "bills" ADD COLUMN "home_expense_id" uuid;--> statement-breakpoint
ALTER TABLE "bills" ADD COLUMN "person_amount_paise" bigint;--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "removed_by_move_of" uuid;--> statement-breakpoint
ALTER TABLE "bills" ADD CONSTRAINT "bills_home_expense_id_expenses_id_fk" FOREIGN KEY ("home_expense_id") REFERENCES "public"."expenses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bills" ADD CONSTRAINT "bills_sent_cover" CHECK ("bills"."sent_cover_paise" is null or "bills"."sent_cover_paise" > 0);--> statement-breakpoint
ALTER TABLE "bills" ADD CONSTRAINT "bills_person_amount" CHECK ("bills"."person_amount_paise" is null or "bills"."person_amount_paise" > 0);--> statement-breakpoint
UPDATE "bills" SET "person_amount_paise" = "bills"."amount_paise" FROM "expenses"
WHERE "bills"."expense_id" = "expenses"."id" AND "bills"."kind" = 'no_bill' AND "bills"."from_bill_id" IS NULL AND "bills"."from_refund_id" IS NULL
  AND "bills"."cancelled_at" IS NULL AND "bills"."amount_paise" > 0 AND "bills"."amount_paise" < "expenses"."amount_paise";
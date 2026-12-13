-- Additive. The Expense a Move took a Bill's document off, so the duplicate guard pairs that Bill with a leftover No bill claimed there;
-- and a Bill cancelled as used up (an invoice or a moved Bill covered it), which money given back reopens.
ALTER TABLE "bills" DROP CONSTRAINT "bills_cancel_reason";--> statement-breakpoint
ALTER TABLE "bills" ADD COLUMN "moved_off" uuid;--> statement-breakpoint
ALTER TABLE "bills" ADD CONSTRAINT "bills_moved_off_expenses_id_fk" FOREIGN KEY ("moved_off") REFERENCES "public"."expenses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bills" ADD CONSTRAINT "bills_cancel_reason" CHECK ("bills"."cancel_reason" in ('cancelled', 'returned', 'used_up'));
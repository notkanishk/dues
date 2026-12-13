-- Additive. The Expense a Move took a Bill's document off, so the duplicate guard pairs that Bill with a leftover No bill claimed there.
ALTER TABLE "bills" ADD COLUMN "moved_off" uuid;--> statement-breakpoint
ALTER TABLE "bills" ADD CONSTRAINT "bills_moved_off_expenses_id_fk" FOREIGN KEY ("moved_off") REFERENCES "public"."expenses"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "bills" DROP CONSTRAINT "bills_entry_taken";--> statement-breakpoint
ALTER TABLE "bills" DROP COLUMN "entry_taken_paise";--> statement-breakpoint
ALTER TABLE "bills" ADD COLUMN "home_expense_id" uuid;--> statement-breakpoint
ALTER TABLE "bills" ADD CONSTRAINT "bills_home_expense_id_expenses_id_fk" FOREIGN KEY ("home_expense_id") REFERENCES "public"."expenses"("id") ON DELETE no action ON UPDATE no action;
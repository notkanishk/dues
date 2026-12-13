ALTER TABLE "bills" ADD COLUMN "moved_from" uuid;--> statement-breakpoint
ALTER TABLE "bills" ADD COLUMN "merged_into" uuid;--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "duplicate_of" uuid;--> statement-breakpoint
ALTER TABLE "bills" ADD CONSTRAINT "bills_moved_from_expenses_id_fk" FOREIGN KEY ("moved_from") REFERENCES "public"."expenses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bills" ADD CONSTRAINT "bills_merged_into_bills_id_fk" FOREIGN KEY ("merged_into") REFERENCES "public"."bills"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_duplicate_of_expenses_id_fk" FOREIGN KEY ("duplicate_of") REFERENCES "public"."expenses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_duplicate_of" CHECK ("expenses"."duplicate_of" is null or "expenses"."closed_reason" = 'duplicate');
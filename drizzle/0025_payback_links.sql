ALTER TABLE "bills" ADD COLUMN "paid_back_into" uuid;--> statement-breakpoint
ALTER TABLE "bills" ADD COLUMN "payback_offered" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "paid_back_by" uuid;--> statement-breakpoint
ALTER TABLE "bills" ADD CONSTRAINT "bills_paid_back_into_bills_id_fk" FOREIGN KEY ("paid_back_into") REFERENCES "public"."bills"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_paid_back_by_expenses_id_fk" FOREIGN KEY ("paid_back_by") REFERENCES "public"."expenses"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "documents" DROP CONSTRAINT "documents_names_one";--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "auto_attach" jsonb;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "released_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "moved_from" uuid;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_moved_from_expenses_id_fk" FOREIGN KEY ("moved_from") REFERENCES "public"."expenses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "documents_bill_id_idx" ON "documents" USING btree ("bill_id");--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_names_one" CHECK (num_nonnulls("documents"."expense_id", "documents"."bill_id") = case when "documents"."released_at" is null then 1 else 0 end);
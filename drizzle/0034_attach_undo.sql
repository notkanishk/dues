ALTER TABLE "bills" ADD COLUMN "landed_by_move" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "auto_attach" jsonb;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "moved_from" uuid;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_moved_from_expenses_id_fk" FOREIGN KEY ("moved_from") REFERENCES "public"."expenses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "documents_bill_id_idx" ON "documents" USING btree ("bill_id");
CREATE TABLE "document_problems" (
	"paperless_id" integer PRIMARY KEY NOT NULL,
	"reason" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "documents" (
	"paperless_id" integer PRIMARY KEY NOT NULL,
	"claimant_id" uuid NOT NULL,
	"expense_id" uuid,
	"bill_id" uuid,
	"upi_ref" text,
	"couldnt_read" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "documents_names_one" CHECK (num_nonnulls("documents"."expense_id", "documents"."bill_id") = 1)
);
--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "same_payment_as" uuid;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_expense_id_expenses_id_fk" FOREIGN KEY ("expense_id") REFERENCES "public"."expenses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_bill_id_bills_id_fk" FOREIGN KEY ("bill_id") REFERENCES "public"."bills"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "documents_expense_id_idx" ON "documents" USING btree ("expense_id");--> statement-breakpoint
CREATE INDEX "documents_created_at_idx" ON "documents" USING btree ("created_at");--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_same_payment_as_expenses_id_fk" FOREIGN KEY ("same_payment_as") REFERENCES "public"."expenses"("id") ON DELETE no action ON UPDATE no action;
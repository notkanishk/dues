-- Additive (owner P1, 28 Dec 2026; payment parts, ADR 0011): a Payment paid in several goes. A new table for each part
-- after the first, and a nullable documents.part_id (null: the first part). No existing row changes: every payment is a
-- payment with one part, payment_parts starts empty and part_id is null for every existing proof. Numbered 0048: main's
-- last is 0047 (1797949561350), also the latest created_at in dev's __drizzle_migrations (its extra rows are older).
CREATE TABLE "payment_parts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"expense_id" uuid NOT NULL,
	"claimant_id" uuid NOT NULL,
	"amount_paise" bigint NOT NULL,
	"currency" char(3) DEFAULT 'INR' NOT NULL,
	"paid_on" date NOT NULL,
	"payment_method_id" uuid,
	"from_expense_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_parts_amount" CHECK ("payment_parts"."amount_paise" > 0)
);
--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "part_id" uuid;--> statement-breakpoint
ALTER TABLE "payment_parts" ADD CONSTRAINT "payment_parts_expense_id_expenses_id_fk" FOREIGN KEY ("expense_id") REFERENCES "public"."expenses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_parts" ADD CONSTRAINT "payment_parts_from_expense_id_expenses_id_fk" FOREIGN KEY ("from_expense_id") REFERENCES "public"."expenses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_parts" ADD CONSTRAINT "payment_parts_payment_method_fk" FOREIGN KEY ("payment_method_id","claimant_id") REFERENCES "public"."payment_methods"("id","claimant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payment_parts_expense_id_idx" ON "payment_parts" USING btree ("expense_id");--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_part_id_payment_parts_id_fk" FOREIGN KEY ("part_id") REFERENCES "public"."payment_parts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
COMMENT ON COLUMN "expenses"."amount_paise" IS 'What was paid: the whole Payment, all its parts';

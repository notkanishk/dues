-- Claim submission, recall and Reimbursement (tasks 4.9-4.12). Additive, but owed_to_university gains a NOT NULL
-- claim_id: no command made a record before this change, so the table is empty outside test databases.
ALTER TABLE "claims" ADD COLUMN "submitted_on" date;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "total_paise" bigint;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "reimbursed_on" date;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "received_paise" bigint;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "currency" char(3) DEFAULT 'INR' NOT NULL;--> statement-breakpoint
ALTER TABLE "bills" ADD COLUMN "left_on_claim" text;--> statement-breakpoint
ALTER TABLE "owed_to_university" ADD COLUMN "claim_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "owed_to_university" ADD CONSTRAINT "owed_to_university_claim_id_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "public"."claims"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "bills_on_claim_number" ON "bills" USING btree (lower(regexp_replace("bill_no", '[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff/._#\u2010-\u2015-]', '', 'g')),"amount_paise") WHERE "bills"."claim_id" is not null and "bills"."cancelled_at" is null and length(regexp_replace("bills"."bill_no", '[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff/._#\u2010-\u2015-]', '', 'g')) >= 4;--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_lines_bill_id_unique" ON "ledger_lines" USING btree ("bill_id") WHERE "ledger_lines"."bill_id" is not null;--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_submitted" CHECK ("claims"."status" = 'draft' or ("claims"."name" is not null and "claims"."submitted_on" is not null and "claims"."total_paise" is not null));--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_reimbursed" CHECK (("claims"."status" = 'reimbursed') = ("claims"."reimbursed_on" is not null) and ("claims"."reimbursed_on" is null) = ("claims"."received_paise" is null));--> statement-breakpoint
ALTER TABLE "bills" ADD CONSTRAINT "bills_left_on_claim" CHECK ("bills"."left_on_claim" in ('personal', 'duplicate', 'written_off'));
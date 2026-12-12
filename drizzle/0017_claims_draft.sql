-- Additive. Draft Claims (tasks 4.1, 4.2) and the Ledger (design D9). Every existing Bill keeps claim_id null.
CREATE TABLE "claims" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"claimant_id" uuid NOT NULL,
	"fund_id" uuid NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"name" text,
	"name_month" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "claims_status" CHECK ("claims"."status" in ('draft', 'submitted', 'reimbursed')),
	CONSTRAINT "claims_named" CHECK (("claims"."name" is null) = ("claims"."name_month" is null))
);
--> statement-breakpoint
CREATE TABLE "ledger_lines" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"claimant_id" uuid NOT NULL,
	"claim_name" text NOT NULL,
	"bill_no" text,
	"bill_date" date,
	"description" text,
	"amount_paise" bigint NOT NULL,
	"currency" char(3) DEFAULT 'INR' NOT NULL,
	"bill_id" uuid,
	"checksum" text,
	"source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ledger_lines_source" CHECK ("ledger_lines"."source" in ('claim', 'import'))
);
--> statement-breakpoint
ALTER TABLE "bills" ADD COLUMN "claim_id" uuid;--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_fund_id_funds_id_fk" FOREIGN KEY ("fund_id") REFERENCES "public"."funds"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_lines" ADD CONSTRAINT "ledger_lines_bill_id_bills_id_fk" FOREIGN KEY ("bill_id") REFERENCES "public"."bills"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bills_claim_id_idx" ON "bills" USING btree ("claim_id");--> statement-breakpoint
CREATE INDEX "claims_claimant_id_idx" ON "claims" USING btree ("claimant_id");--> statement-breakpoint
CREATE INDEX "ledger_lines_bill_no_idx" ON "ledger_lines" USING btree ("bill_no");--> statement-breakpoint
ALTER TABLE "bills" ADD CONSTRAINT "bills_claim_id_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "public"."claims"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- Hand-written (drizzle-kit does not model triggers). The Ledger is read-only history (duplicate-guard).
CREATE FUNCTION "public"."ledger_lines_is_append_only"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	RAISE EXCEPTION 'ledger_lines is append-only; % refused', TG_OP USING ERRCODE = 'restrict_violation';
END $$;--> statement-breakpoint
CREATE TRIGGER "ledger_lines_append_only" BEFORE UPDATE OR DELETE ON "ledger_lines"
	FOR EACH ROW EXECUTE FUNCTION "public"."ledger_lines_is_append_only"();
--> statement-breakpoint
-- TRUNCATE bypasses row triggers; refuse it too, so the Ledger can't be emptied wholesale (as audit_log, 0006).
CREATE TRIGGER "ledger_lines_no_truncate" BEFORE TRUNCATE ON "ledger_lines"
	FOR EACH STATEMENT EXECUTE FUNCTION "public"."ledger_lines_is_append_only"();

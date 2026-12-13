-- Additive. The same file twice (document-intake): the Bill that holds the file, and whether the Claimant's Notice still stands.
ALTER TABLE "document_problems" ADD COLUMN "bill_id" uuid;--> statement-breakpoint
ALTER TABLE "document_problems" ADD COLUMN "notice" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "document_problems" ADD CONSTRAINT "document_problems_bill_id_bills_id_fk" FOREIGN KEY ("bill_id") REFERENCES "public"."bills"("id") ON DELETE no action ON UPDATE no action;
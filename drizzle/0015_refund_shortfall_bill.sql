-- Additive. A shortfall's No bill (Claim the difference, owner decision A3b) names the Refund received short, once.
-- Every existing Bill keeps null. Touches bills only, never audit_log.
ALTER TABLE "bills" ADD COLUMN "from_refund_id" uuid;--> statement-breakpoint
ALTER TABLE "bills" ADD CONSTRAINT "bills_from_refund_id_refunds_id_fk" FOREIGN KEY ("from_refund_id") REFERENCES "public"."refunds"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bills" ADD CONSTRAINT "bills_from_refund_id_unique" UNIQUE("from_refund_id");
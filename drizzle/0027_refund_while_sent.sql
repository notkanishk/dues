-- A partial Refund recorded while its Bill was on a submitted Claim is claimed in full only until that Claim is recalled,
-- then net (O4). Additive: an older build ignores the column and its default keeps every existing row as it was.
ALTER TABLE "refunds" ADD COLUMN "while_sent" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_while_sent" CHECK (not "refunds"."while_sent" or "refunds"."claim_as" = 'full');
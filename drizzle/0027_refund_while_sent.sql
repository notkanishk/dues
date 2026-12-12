-- A partial Refund recorded while its Bill was on a submitted Claim is claimed in full only until that Claim is recalled,
-- then net (O4). Additive: an older build ignores the column and its default keeps every existing row as it was.
ALTER TABLE "refunds" ADD COLUMN "while_sent" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Belt and braces: a partial Refund the old rules recorded while sent left an owed_to_university row for its Bill and Claim;
-- where that Claim is still submitted, it was recorded while sent (claimed in full, as the old rules forced).
UPDATE "refunds" SET "while_sent" = true WHERE "reason" = 'partial' AND "claim_as" = 'full' AND EXISTS (SELECT 1 FROM "owed_to_university" o JOIN "bills" b ON b."id" = o."bill_id" AND b."claim_id" = o."claim_id" JOIN "claims" c ON c."id" = o."claim_id" WHERE o."bill_id" = "refunds"."bill_id" AND c."status" = 'submitted');--> statement-breakpoint
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_while_sent" CHECK (not "refunds"."while_sent" or "refunds"."claim_as" = 'full');
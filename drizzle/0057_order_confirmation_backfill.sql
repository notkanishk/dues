-- Data step for 0056 (#126 fix round 1): Payment proofs taken before it that were read as an order confirmation say so, as
-- the event now records it. Only proofs (no Bill) with no UPI ref; a small table, one statement.
UPDATE "documents" SET "order_confirmation" = true
WHERE "bill_id" IS NULL AND "upi_ref" IS NULL AND NOT "order_confirmation"
  AND "paperless_id" IN (SELECT "paperless_id" FROM "readings" WHERE "extraction"->'invoices'->0->>'kind' = 'order_confirmation');

-- Additive. An open Check on a Bill (bill-matching "Anything else raises a Check"; tasks 3.9, 3.10): the other Expenses it could
-- also be, in Matching's order. Null: no open Check. Nullable, so every existing Bill has none.
ALTER TABLE "bills" ADD COLUMN "could_also_be" uuid[];--> statement-breakpoint
ALTER TABLE "bills" ADD CONSTRAINT "bills_could_also_be" CHECK (cardinality("bills"."could_also_be") > 0);
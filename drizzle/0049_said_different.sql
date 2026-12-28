-- Additive (28 Dec 2026): who said a pair is different, and the other Claimant told of it until they say OK (owner).
-- Nullable columns only; no existing row changes.
ALTER TABLE "duplicate_pairs" ADD COLUMN "said_by" uuid;--> statement-breakpoint
ALTER TABLE "duplicate_pairs" ADD COLUMN "told" uuid;

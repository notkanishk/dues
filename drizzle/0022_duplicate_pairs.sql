-- Additive. "Different", remembered per pair forever (duplicate-guard "Resolving a warning"; tasks 5.3, 5.4): one row per
-- unordered pair, a < b. Warnings themselves are computed on read; nothing is stored per warning.
CREATE TABLE "duplicate_pairs" (
	"a" uuid NOT NULL,
	"b" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "duplicate_pairs_a_b_pk" PRIMARY KEY("a","b"),
	CONSTRAINT "duplicate_pairs_ordered" CHECK ("duplicate_pairs"."a" < "duplicate_pairs"."b")
);

-- Hand-written (drizzle-kit does not model triggers). A pair remembered as different is kept forever (duplicate-guard
-- "Resolving a warning": that pair never warns again), so it is locked as the Ledger is (0017): never edited or deleted.
CREATE FUNCTION "public"."duplicate_pairs_is_append_only"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	RAISE EXCEPTION 'duplicate_pairs is append-only; % refused', TG_OP USING ERRCODE = 'restrict_violation';
END $$;--> statement-breakpoint
CREATE TRIGGER "duplicate_pairs_append_only" BEFORE UPDATE OR DELETE ON "duplicate_pairs"
	FOR EACH ROW EXECUTE FUNCTION "public"."duplicate_pairs_is_append_only"();
--> statement-breakpoint
-- TRUNCATE bypasses row triggers; refuse it too, so the pairs can't be emptied wholesale (as ledger_lines, 0017).
CREATE TRIGGER "duplicate_pairs_no_truncate" BEFORE TRUNCATE ON "duplicate_pairs"
	FOR EACH STATEMENT EXECUTE FUNCTION "public"."duplicate_pairs_is_append_only"();

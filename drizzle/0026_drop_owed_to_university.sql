-- Owner S1, 12 Dec 2026: money a Claimant may owe back is sorted outside Dues, so Owed to university leaves it.
-- Fails closed: while any record exists (open or repaid) the migration raises and drops nothing, so a deploy stops
-- instead of losing data. Export and delete such records by hand first. Its audit entries stay (append-only).
DO $$
DECLARE n bigint;
BEGIN
  SELECT count(*) INTO n FROM "owed_to_university";
  IF n > 0 THEN
    RAISE EXCEPTION 'owed_to_university holds % record(s); Owed to university is no longer kept by Dues. Export and remove them by hand, then deploy again.', n;
  END IF;
END $$;--> statement-breakpoint
DROP TABLE "owed_to_university";--> statement-breakpoint
DROP SEQUENCE "owed_to_university_reference_seq";

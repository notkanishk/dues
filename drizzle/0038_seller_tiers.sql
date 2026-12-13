-- Task 2.13b-seller (duplicate-guard D4 tiers, D5 backstop): bills_on_claim_number, the unique index of migration 0020,
-- becomes an exclusion constraint that lets two Bills of one number and amount sit on live Claims when their sellers are
-- both known and different (warned, not blocked), and still refuses them when the sellers are the same or either is
-- unknown. Index only: no row changes.
--
-- The seller is billSeller's (bill-numbers.ts): the GSTIN, else the vendor, read as a Bill number is; null: unknown. Each
-- seller becomes a range: a known one the single point of its 64-bit hash, an unknown one int8range(null, null), which is
-- every value. Two ranges overlap when the sellers are the same or either is unknown, so && on them is the block tier's
-- "same seller, or unknown on either side". A hash collision of two different sellers only blocks, never lets one through.
-- A vendor of company-form words only (SUFFIXES in bill-numbers.ts: "Pvt Ltd", "& Co") is unknown (owner A2, 14 Dec
-- 2026): with those words dropped, nothing but ASCII punctuation and spaces is left. ponytail: \m \M and lower() read
-- words as Postgres does, which can only keep known a vendor billSeller drops (as "pvt_ltd"), so the backstop stays looser
-- than the guard; a non-ASCII capital lowering to an ASCII suffix (Turkish dotted I in "İNC") is the known exception.
-- The character class is BILL_NO_IGNORED (bill-numbers.test.ts checks every copy of it here).
--
-- Why existing rows cannot violate it: the old index refused two live Claim lines of one normalised number and amount
-- under the same WHERE, and the new constraint refuses only a subset of those pairs (it adds a seller condition). The
-- guard below checks the old condition anyway, so a database whose old index was ever dropped or invalid fails here,
-- before anything changes, rather than half way.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "bills" WHERE claim_id is not null and cancelled_at is null and length(regexp_replace("bill_no", '[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff/._#\u2010-\u2015-]', '', 'g')) >= 4
    GROUP BY lower(regexp_replace("bill_no", '[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff/._#\u2010-\u2015-]', '', 'g')), "amount_paise" HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'bills_on_claim_number: two live Claim lines share a number and amount; resolve them before migrating';
  END IF;
END $$;--> statement-breakpoint
DROP INDEX "bills_on_claim_number";--> statement-breakpoint
-- btree_gist: = on text and bigint inside a GiST exclusion constraint. A trusted extension in contrib (Postgres 13+).
CREATE EXTENSION IF NOT EXISTS btree_gist;--> statement-breakpoint
ALTER TABLE "bills" ADD CONSTRAINT "bills_on_claim_number" EXCLUDE USING gist (
  (lower(regexp_replace("bill_no", '[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff/._#\u2010-\u2015-]', '', 'g'))) WITH =,
  "amount_paise" WITH =,
  (int8range(
    hashtextextended(coalesce(nullif(lower(regexp_replace("gstin", '[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff/._#\u2010-\u2015-]', '', 'g')), ''), case when regexp_replace(lower("vendor"), '\m(pvt|private|ltd|limited|llp|inc|co|company|and|the)\M', '', 'g') ~ '[^\x20-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff/._#\u2010-\u2015-]'
      then nullif(lower(regexp_replace("vendor", '[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff/._#\u2010-\u2015-]', '', 'g')), '') end), 0),
    hashtextextended(coalesce(nullif(lower(regexp_replace("gstin", '[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff/._#\u2010-\u2015-]', '', 'g')), ''), case when regexp_replace(lower("vendor"), '\m(pvt|private|ltd|limited|llp|inc|co|company|and|the)\M', '', 'g') ~ '[^\x20-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff/._#\u2010-\u2015-]'
      then nullif(lower(regexp_replace("vendor", '[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff/._#\u2010-\u2015-]', '', 'g')), '') end), 0),
    '[]'
  )) WITH &&
) WHERE (claim_id is not null and cancelled_at is null and length(regexp_replace("bill_no", '[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff/._#\u2010-\u2015-]', '', 'g')) >= 4);

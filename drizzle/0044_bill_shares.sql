-- Owner N18 (15 Dec 2026): copies of one bill held by several people, each claiming the share they paid, sit on live
-- Claims together; the duplicate guard checks their shares fit the bill. bills_on_claim_number (migration 0038) now leaves
-- a Bill with a share out; it is otherwise as 0038 made it. Index only: no row changes.
ALTER TABLE "bills" ADD COLUMN "share_paise" bigint;--> statement-breakpoint
ALTER TABLE "bills" ADD COLUMN "picked_instead" uuid;--> statement-breakpoint
ALTER TABLE "bills" ADD COLUMN "picked_notice" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "bills" ADD CONSTRAINT "bills_picked_instead_bills_id_fk" FOREIGN KEY ("picked_instead") REFERENCES "public"."bills"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bills" ADD CONSTRAINT "bills_share" CHECK ("bills"."share_paise" is null or "bills"."share_paise" > 0);--> statement-breakpoint
ALTER TABLE "bills" DROP CONSTRAINT "bills_on_claim_number";--> statement-breakpoint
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
) WHERE (claim_id is not null and cancelled_at is null and share_paise is null and length(regexp_replace("bill_no", '[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff/._#\u2010-\u2015-]', '', 'g')) >= 4);

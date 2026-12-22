-- Numbered 0045_bill_shares before #83 took 0045 (0045_money_lines); renumbered, unchanged.
-- Additive (owner N18/N19, 15 Dec 2026): bills gains share_paise ("I paid only part of this bill"), picked_instead (an
-- admin picked another holder's copy to claim it; set null when that copy's row goes) with its index, and pick_notice (a
-- pick's Notice until acknowledged). The claim-number rule bills_on_claim_number is redefined (dropped and added again):
-- as migration 0038 made it, except that it leaves out a Bill whose share is below its total, so copies each claiming
-- their own share sit on Claims together; a share as much as the bill or more counts as the whole bill and is held to it.
-- One backfill (fix round 4, 22 Dec 2026): a lowered line Claimed without a bill now comes back up to the amount a person
-- gave it, else its expected Bill. So that no deploy raises a line by itself, each live one below its expected Bill (typed
-- down, or lowered, before this column held it), and each an Order claimed without a bill by itself (its own source), keeps
-- today's amount as its own: nothing moves until money really frees up. No other row changes.
ALTER TABLE "bills" ADD COLUMN "share_paise" bigint;--> statement-breakpoint
ALTER TABLE "bills" ADD COLUMN "picked_instead" uuid;--> statement-breakpoint
ALTER TABLE "bills" ADD COLUMN "pick_notice" text;--> statement-breakpoint
ALTER TABLE "bills" ADD CONSTRAINT "bills_picked_instead_bills_id_fk" FOREIGN KEY ("picked_instead") REFERENCES "public"."bills"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bills_picked_instead_idx" ON "bills" USING btree ("picked_instead") WHERE "bills"."picked_instead" is not null;--> statement-breakpoint
ALTER TABLE "bills" ADD CONSTRAINT "bills_share" CHECK ("bills"."share_paise" is null or "bills"."share_paise" > 0);--> statement-breakpoint
ALTER TABLE "bills" ADD CONSTRAINT "bills_pick_notice" CHECK ("bills"."pick_notice" in ('passed_over', 'passed_over_off_draft', 'picked', 'pick_ended'));--> statement-breakpoint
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
) WHERE (claim_id is not null and cancelled_at is null and (share_paise is null or share_paise >= amount_paise) and length(regexp_replace("bill_no", '[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff/._#\u2010-\u2015-]', '', 'g')) >= 4);--> statement-breakpoint
UPDATE "bills" SET "person_amount_paise" = "bills"."amount_paise" FROM "bills" AS "source"
WHERE "bills"."from_bill_id" = "source"."id" AND "bills"."kind" = 'no_bill' AND "bills"."person_amount_paise" IS NULL
  AND "bills"."cancelled_at" IS NULL AND "bills"."amount_paise" > 0
  AND ("source"."id" = "bills"."id" OR "bills"."amount_paise" < "source"."amount_paise");

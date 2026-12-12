-- Owner S5, 12 Dec 2026: personal purchases are never logged, so "personal" is no close reason (and Dues writes no
-- `personal` tag). Fails closed: while any Expense, write-off or Bill left on its Claim holds "personal", it raises and
-- changes nothing, so a deploy stops instead of guessing what that row should become. Decide each by hand first.
DO $$
DECLARE e bigint; w bigint; b bigint;
BEGIN
  SELECT count(*) INTO e FROM "expenses" WHERE "closed_reason" = 'personal';
  SELECT count(*) INTO w FROM "write_offs" WHERE "close_reason" = 'personal';
  SELECT count(*) INTO b FROM "bills" WHERE "left_on_claim" = 'personal';
  IF e + w + b > 0 THEN
    RAISE EXCEPTION 'personal is no longer a close reason, but % expense(s), % write-off(s) and % bill(s) hold it. Decide each by hand, then deploy again.', e, w, b;
  END IF;
END $$;--> statement-breakpoint
ALTER TABLE "bills" DROP CONSTRAINT "bills_left_on_claim";--> statement-breakpoint
ALTER TABLE "expenses" DROP CONSTRAINT "expenses_closed_reason";--> statement-breakpoint
ALTER TABLE "write_offs" DROP CONSTRAINT "write_offs_close_reason";--> statement-breakpoint
ALTER TABLE "bills" ADD CONSTRAINT "bills_left_on_claim" CHECK ("bills"."left_on_claim" in ('duplicate', 'written_off'));--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_closed_reason" CHECK ("expenses"."closed_reason" in ('duplicate', 'written_off'));--> statement-breakpoint
ALTER TABLE "write_offs" ADD CONSTRAINT "write_offs_close_reason" CHECK ("write_offs"."close_reason" in ('duplicate', 'written_off'));
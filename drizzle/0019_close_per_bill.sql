-- Additive. A close that keeps a Bill writes off the part of the Payment nothing covers, with the close reason
-- (expense-tracking "Closing an Expense", D2): a third kind of write_offs row. Existing rows name one of the other two.
ALTER TABLE "write_offs" DROP CONSTRAINT "write_offs_names_one";--> statement-breakpoint
ALTER TABLE "write_offs" ADD COLUMN "close_reason" text;--> statement-breakpoint
ALTER TABLE "write_offs" ADD CONSTRAINT "write_offs_close_reason" CHECK ("write_offs"."close_reason" in ('personal', 'duplicate', 'written_off'));--> statement-breakpoint
ALTER TABLE "write_offs" ADD CONSTRAINT "write_offs_names_one" CHECK (num_nonnulls("write_offs"."refund_id", "write_offs"."bill_id", "write_offs"."close_reason") = 1);
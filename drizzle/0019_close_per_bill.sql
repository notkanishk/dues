-- Loosens a constraint: write_offs_names_one now allows a third kind of row, one that names neither a Refund nor a Bill
-- but a close reason. A close that keeps a Bill (expense-tracking "Closing an Expense" (D2)) writes off the Open amount
-- left once the other Bills are cancelled or moved, with that reason. Existing rows name one of the other two and still pass.
ALTER TABLE "write_offs" DROP CONSTRAINT "write_offs_names_one";--> statement-breakpoint
ALTER TABLE "write_offs" ADD COLUMN "close_reason" text;--> statement-breakpoint
ALTER TABLE "write_offs" ADD CONSTRAINT "write_offs_close_reason" CHECK ("write_offs"."close_reason" in ('personal', 'duplicate', 'written_off'));--> statement-breakpoint
ALTER TABLE "write_offs" ADD CONSTRAINT "write_offs_names_one" CHECK (num_nonnulls("write_offs"."refund_id", "write_offs"."bill_id", "write_offs"."close_reason") = 1);
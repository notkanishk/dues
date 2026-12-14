-- Additive (owner H3, 14 Dec 2026): the bill reader's sign-in, one row while it is signed out. No existing row changes.
CREATE TABLE "reader_signed_out" (
	"one" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"since" timestamp with time zone NOT NULL,
	CONSTRAINT "reader_signed_out_one_row" CHECK ("reader_signed_out"."one")
);

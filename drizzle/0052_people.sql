-- People, payee kind and the Orderer (28 Dec 2026, tasks 3.8a/b, 5.5, 5.8a). Additive: new tables, two new expense columns
-- (null and false on every existing row), and each Claimant already signed in gets their own linked Person (their first
-- sign-in is past), whatever names they share. Names are unique only among unlinked Persons.
CREATE TABLE "payee_kinds" (
	"claimant_id" uuid NOT NULL,
	"payee" text NOT NULL,
	"kind" text NOT NULL,
	CONSTRAINT "payee_kinds_claimant_id_payee_pk" PRIMARY KEY("claimant_id","payee"),
	CONSTRAINT "payee_kinds_kind" CHECK ("payee_kinds"."kind" in ('online', 'shop', 'service', 'payback'))
);
--> statement-breakpoint
CREATE TABLE "persons" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"name" text NOT NULL,
	"upi_handle" text,
	"claimant_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "orderer_id" uuid;--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "payee_is_person" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "persons_name_key" ON "persons" USING btree (btrim(regexp_replace(lower("name"), '\s+', ' ', 'g'))) WHERE "persons"."claimant_id" is null;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_orderer_id_persons_id_fk" FOREIGN KEY ("orderer_id") REFERENCES "public"."persons"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
INSERT INTO "persons" ("name", "claimant_id") SELECT "name", "id" FROM "claimants" ORDER BY "created_at", "id";

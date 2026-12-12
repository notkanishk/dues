-- Owner F1, 12 Dec 2026: a Fund's form template is a Word file stored in Dues. form_template on funds and fund_versions
-- was text with no file behind it; it becomes the key of a stored file. Fails closed: while any Fund or personal version
-- holds a form_template, the migration raises and changes nothing, since that text names no file Dues could load. Clear
-- it by hand (and store the file with the set-form-template script after the deploy), then deploy again.
DO $$
DECLARE f bigint; v bigint;
BEGIN
  SELECT count(*) INTO f FROM "funds" WHERE "form_template" IS NOT NULL;
  SELECT count(*) INTO v FROM "fund_versions" WHERE "form_template" IS NOT NULL;
  IF f + v > 0 THEN
    RAISE EXCEPTION 'form_template is now a stored file, but % fund(s) and % personal version(s) hold text in it. Clear it by hand, then deploy again.', f, v;
  END IF;
END $$;--> statement-breakpoint
CREATE TABLE "form_templates" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"content" bytea NOT NULL,
	"content_type" text DEFAULT 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' NOT NULL,
	"sha256" text GENERATED ALWAYS AS (encode(sha256(content), 'hex')) STORED NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "form_templates_sha256_unique" UNIQUE("sha256"),
	CONSTRAINT "form_templates_content_type" CHECK ("form_templates"."content_type" = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'),
	CONSTRAINT "form_templates_size" CHECK (octet_length("form_templates"."content") <= 5242880)
);
--> statement-breakpoint
ALTER TABLE "fund_versions" ALTER COLUMN "form_template" SET DATA TYPE uuid USING NULL;--> statement-breakpoint
ALTER TABLE "funds" ALTER COLUMN "form_template" SET DATA TYPE uuid USING NULL;--> statement-breakpoint
ALTER TABLE "fund_versions" ADD CONSTRAINT "fund_versions_form_template_form_templates_id_fk" FOREIGN KEY ("form_template") REFERENCES "public"."form_templates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "funds" ADD CONSTRAINT "funds_form_template_form_templates_id_fk" FOREIGN KEY ("form_template") REFERENCES "public"."form_templates"("id") ON DELETE no action ON UPDATE no action;
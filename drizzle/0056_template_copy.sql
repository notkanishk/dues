-- The templates a Claim's form was made with (tasks 4.8f, owner Q9). Additive and nullable: no backfill (a Claim attached
-- before this has none), and it re-runs harmlessly.
ALTER TABLE "claims" ADD COLUMN IF NOT EXISTS "template_copy" jsonb;
-- A copy names its form file by key, so that row must keep its bytes: form_templates is insert-only (StoreFormTemplate is
-- its one writer; the same bytes are the same row). A new form is a new row.
CREATE OR REPLACE FUNCTION form_templates_never_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'form files never change: store the new file as a new form template';
END $$;
CREATE OR REPLACE TRIGGER form_templates_never_change BEFORE UPDATE OR DELETE ON "form_templates" FOR EACH ROW EXECUTE FUNCTION form_templates_never_change();

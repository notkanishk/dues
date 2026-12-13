-- Additive. Delete (DeleteExpense, owner H6): a soft delete, so the audited history stays and Undo brings it back.
ALTER TABLE "expenses" ADD COLUMN "deleted_at" timestamp with time zone;
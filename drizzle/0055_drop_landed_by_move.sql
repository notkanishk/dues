-- Contract step (tasks 8.7): bills.landed_by_move, unused since owner Q6 and gone from the schema and code since #121, which is on prod.
ALTER TABLE "bills" DROP COLUMN IF EXISTS "landed_by_move";

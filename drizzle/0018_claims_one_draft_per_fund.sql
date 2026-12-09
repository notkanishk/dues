-- Additive. One draft per Fund (claims "Claim record", C3). Fails while a Claimant has two drafts of one Fund,
-- which only this branch's earlier builds could make: discard one first.
CREATE UNIQUE INDEX "claims_one_draft_per_fund" ON "claims" USING btree ("claimant_id","fund_id") WHERE "claims"."status" = 'draft';

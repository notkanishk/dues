-- Aliases (29 Dec 2026, SPEC-people §3, task 3.8b). Additive: a new table, empty until an answer to a Check learns one
-- (PayeeAliasLearned). One shop per payee; shop '' once answers named two shops: no alias, never again.
CREATE TABLE "payee_aliases" (
	"claimant_id" uuid NOT NULL,
	"payee" text NOT NULL,
	"shop" text NOT NULL,
	CONSTRAINT "payee_aliases_claimant_id_payee_pk" PRIMARY KEY("claimant_id","payee")
);

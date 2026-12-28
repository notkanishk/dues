-- Aliases (29 Dec 2026, SPEC-people §3, task 3.8b). Additive: a new table, empty until a Confirm, a Move on a Check or Home's Move
-- learns one (PayeeAliasLearned).
CREATE TABLE "payee_aliases" (
	"claimant_id" uuid NOT NULL,
	"payee" text NOT NULL,
	"shop" text NOT NULL,
	CONSTRAINT "payee_aliases_claimant_id_payee_shop_pk" PRIMARY KEY("claimant_id","payee","shop")
);

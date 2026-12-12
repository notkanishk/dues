-- Additive. The Claimant profile's own fields (identity-access "Claimant profile"): nullable, filled by the Claimant, never by sign-in.
ALTER TABLE "claimants" ADD COLUMN "full_name" text;--> statement-breakpoint
ALTER TABLE "claimants" ADD COLUMN "employee_code" text;--> statement-breakpoint
ALTER TABLE "claimants" ADD COLUMN "designation" text;
// Zitadel's ID token, inside Claimants (design §7): the claim → roles mapping.
// Facts: docs/research/notes/Sign-in/zitadel-oidc-facts.md.

export type Role = "claimant" | "admin";

/** The app's own project roles: `{ roleKey: { orgId: orgDomain } }` (facts A1). `groups` and `custom_claims` are never read (A8). */
const PROJECT_ROLES = "urn:zitadel:iam:org:project:roles";

/**
 * The roles Dues knows, from the project roles claim only. `claimant` is required for any access, so without it the
 * answer is no roles at all: an `admin` grant alone opens nothing (identity-access "Admin without the claimant role").
 */
export function rolesFromClaims(claims: Readonly<Record<string, unknown>>): Role[] {
  const granted = claims[PROJECT_ROLES];
  if (typeof granted !== "object" || granted === null || Array.isArray(granted)) return [];
  const has = (role: Role) => Object.hasOwn(granted, role);
  if (!has("claimant")) return [];
  return has("admin") ? ["claimant", "admin"] : ["claimant"];
}

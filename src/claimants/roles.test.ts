import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { rolesFromClaims } from "./id-token";

// The claim → roles mapping (design §7, identity-access "Role gate"), on ID token claim sets shaped like Zitadel's
// (docs/research/notes/Sign-in/zitadel-oidc-facts.md A1, A8). Fixtures are fictional; replace them with the
// recorded ones when task 1.3 records a real token.
const fixture = (name: string): Record<string, unknown> =>
  JSON.parse(readFileSync(new URL(`../../test/fixtures/zitadel/${name}.json`, import.meta.url), "utf8"));

describe("rolesFromClaims", () => {
  it("a claimant grant in the project roles claim gives claimant", () => {
    expect(rolesFromClaims(fixture("claimant"))).toEqual(["claimant"]);
  });

  it("claimant and admin grants give both", () => {
    expect(rolesFromClaims(fixture("claimant-admin"))).toEqual(["claimant", "admin"]);
  });

  it("admin without claimant gives no roles: there are no admin-only accounts", () => {
    expect(rolesFromClaims(fixture("admin-only"))).toEqual([]);
  });

  it("no roles claim gives no roles", () => {
    expect(rolesFromClaims(fixture("no-roles"))).toEqual([]);
  });

  it("groups and custom_claims are ignored, whatever they hold", () => {
    expect(rolesFromClaims(fixture("groups-only"))).toEqual([]);
  });

  it("an array in place of the roles object is no roles", () => {
    expect(rolesFromClaims(fixture("roles-array"))).toEqual([]);
  });

  it("another project's roles claim is ignored", () => {
    expect(rolesFromClaims(fixture("other-project"))).toEqual([]);
  });

  it("roles Dues does not know are dropped", () => {
    expect(rolesFromClaims(fixture("unknown-roles"))).toEqual(["claimant"]);
  });
});

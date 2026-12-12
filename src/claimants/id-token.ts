// Zitadel's ID token, inside Claimants (design §7): checking it, and the claim → roles mapping.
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

const SKEW_S = 60;

/**
 * The ID token's claims when Dues can trust them, else null. Checked here with WebCrypto, no library (ADR 0010): RS256
 * signature against a key from the discovery JWKS, `iss`, `aud` contains the client ID, `azp` (required when there are
 * several audiences), `exp`, `iat` and the `nonce` this sign-in sent. Zitadel's `aud` is a list (facts A2).
 */
export async function verifyIdToken(
  token: string,
  expected: { readonly issuer: string; readonly clientId: string; readonly nonce: string; readonly now: Date; readonly keys: readonly JsonWebKey[] },
): Promise<Record<string, unknown> | null> {
  const [encodedHeader, encodedClaims, encodedSignature, ...rest] = token.split(".");
  if (encodedHeader === undefined || encodedClaims === undefined || encodedSignature === undefined || rest.length > 0) return null;
  let header: Record<string, unknown>;
  let claims: Record<string, unknown>;
  try {
    header = JSON.parse(Buffer.from(encodedHeader, "base64url").toString("utf8"));
    claims = JSON.parse(Buffer.from(encodedClaims, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (typeof header !== "object" || header === null || typeof claims !== "object" || claims === null) return null;
  if (header.alg !== "RS256") return null;
  const jwk = expected.keys.find(
    (key) =>
      (key as { kid?: unknown }).kid === header.kid &&
      key.kty === "RSA" &&
      (key.use === undefined || key.use === "sig") &&
      (key.alg === undefined || key.alg === "RS256"),
  );
  if (!jwk?.n || !jwk.e) return null;
  const key = await crypto.subtle.importKey("jwk", { kty: "RSA", n: jwk.n, e: jwk.e }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const signed = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, Buffer.from(encodedSignature, "base64url"), new TextEncoder().encode(`${encodedHeader}.${encodedClaims}`));
  if (!signed) return null;

  const nowS = expected.now.getTime() / 1000;
  const audiences = typeof claims.aud === "string" ? [claims.aud] : Array.isArray(claims.aud) ? claims.aud : [];
  const trusted =
    claims.iss === expected.issuer &&
    audiences.includes(expected.clientId) &&
    (claims.azp === undefined ? audiences.length === 1 : claims.azp === expected.clientId) &&
    typeof claims.exp === "number" &&
    claims.exp + SKEW_S > nowS &&
    typeof claims.iat === "number" &&
    claims.iat - SKEW_S <= nowS &&
    claims.nonce === expected.nonce;
  return trusted ? claims : null;
}

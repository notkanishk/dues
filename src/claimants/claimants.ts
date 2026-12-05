// Claimants (design §7, identity-access): who is asking. One deep Module behind `authenticate(request)`; it hides
// Zitadel, the session table, token hashing (HMAC under SESSION_KEY) and first-sign-in Claimant creation. Session model: ADR 0010.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { and, eq, gt, isNull, or } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Actor } from "@/src/books/core";
import { claimants, sessions } from "@/src/db/schema";
import type { AuthConfig } from "./config";
import { type Role, rolesFromClaims, verifyIdToken } from "./id-token";

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export type Deps = {
  readonly db: NodePgDatabase;
  readonly config: AuthConfig;
  readonly now: () => Date;
  /** Reaches Zitadel (discovery, JWKS, token endpoint); a fake in tests. */
  readonly fetch: Fetch;
};

export type LoginState = {
  readonly state: "signed-out" | "refused" | "demo";
  /** The demo picker; always empty where OIDC settings exist, so no demo name reaches a live page. */
  readonly people: readonly { readonly id: string; readonly name: string }[];
  /** Where to land after signing in: a same-origin path. */
  readonly next: string;
};

export type Profile = { readonly name: string; readonly email: string; readonly timeZone: string };

const CALLBACK_PATH = "/auth/callback";
const FLOW_SECONDS = 600;
const IDLE_MS = 7 * 24 * 60 * 60 * 1000;
const ABSOLUTE_MS = 30 * 24 * 60 * 60 * 1000;
/** Last use is written at most this often, so a busy session is not a write per request. */
const SEEN_EVERY_MS = 60 * 60 * 1000;
/** How long discovery and the JWKS are kept, and how long a call to Zitadel may take. */
const CACHE_MS = 5 * 60 * 1000;
const ZITADEL_TIMEOUT_MS = 5000;

/** The dev demo login's people: fictional, one per access outcome. */
const DEMO_PEOPLE: readonly { id: string; name: string; roles: Role[] }[] = [
  { id: "dexter", name: "Dexter", roles: ["claimant"] },
  { id: "mickey", name: "Mickey", roles: ["claimant", "admin"] },
  { id: "courage", name: "Courage", roles: [] },
];

export function createClaimants({ db, config, now, fetch }: Deps) {
  const demoMode = config.oidc === null;
  /** The stored form of a session token: keyed, so a row written with database access alone matches no cookie. */
  const hash = (token: string) => createHmac("sha256", config.sessionKey).update(token).digest("hex");

  const redirect = (path: string, ...cookies: string[]) => {
    const target = new URL(path, config.appOrigin);
    const location = target.origin === config.appOrigin ? target.href : `${config.appOrigin}/`;
    const headers = new Headers({ location, "cache-control": "no-store" });
    for (const cookie of cookies) headers.append("set-cookie", cookie);
    return new Response(null, { status: 303, headers });
  };
  // On https the cookies are __Host-: Secure, Path=/ and no Domain, so no subdomain can set or shadow them.
  const COOKIE = `${config.secure ? "__Host-" : ""}dues_session`;
  /** One sign-in's state, nonce, PKCE verifier and landing path, between leaving for Zitadel and coming back. */
  const FLOW_COOKIE = `${config.secure ? "__Host-" : ""}dues_oidc`;
  const cookie = (name: string, value: string, maxAgeSeconds: number) =>
    `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${config.secure ? "; Secure" : ""}`;
  const sameOrigin = (request: Request) => request.headers.get("origin") === config.appOrigin;

  /** Creates or refreshes the Claimant for a subject and opens a session; returns its Set-Cookie. Only for a `claimant`. */
  async function openSession(person: { sub: string; name: string; email: string }, roles: Role[], zitadelExpiresAt: Date | null) {
    const [claimant] = await db
      .insert(claimants)
      .values(person)
      .onConflictDoUpdate({ target: claimants.sub, set: { name: person.name, email: person.email } })
      .returning({ id: claimants.id });
    const token = randomBytes(32).toString("base64url");
    const at = now();
    await db.insert(sessions).values({
      tokenHash: hash(token),
      claimantId: claimant!.id,
      roles,
      source: zitadelExpiresAt === null ? "demo" : "zitadel",
      zitadelExpiresAt,
      createdAt: at,
      lastSeenAt: at,
    });
    const ends = Math.min(at.getTime() + ABSOLUTE_MS, zitadelExpiresAt?.getTime() ?? Infinity);
    return cookie(COOKIE, token, Math.max(0, Math.floor((ends - at.getTime()) / 1000)));
  }

  // Discovery and the JWKS are kept in memory for CACHE_MS; one Claimants per process (index.ts).
  let discovered: { at: number; endpoints: { authorization_endpoint: string; token_endpoint: string; jwks_uri: string } } | undefined;
  let jwks: { at: number; keys: readonly JsonWebKey[] } | undefined;
  const fresh = (entry: { at: number } | undefined) => entry !== undefined && now().getTime() - entry.at < CACHE_MS;

  /** Zitadel's endpoints, from discovery. */
  async function discovery(issuer: string) {
    if (fresh(discovered)) return discovered!.endpoints;
    const found = await getJson(fetch, `${issuer}/.well-known/openid-configuration`);
    if (found.issuer !== issuer) throw new Error("discovery: issuer differs from OIDC_ISSUER");
    discovered = { at: now().getTime(), endpoints: found as NonNullable<typeof discovered>["endpoints"] };
    return discovered.endpoints;
  }

  /** The JWKS; read again once when the cached one lacks the token's kid, so a key rotation is picked up at once. */
  async function signingKeys(uri: string, kid: unknown) {
    if (fresh(jwks) && jwks!.keys.some((key) => (key as { kid?: unknown }).kid === kid)) return jwks!.keys;
    const { keys } = await getJson(fetch, uri);
    if (!Array.isArray(keys)) throw new Error("no keys in the JWKS");
    jwks = { at: now().getTime(), keys };
    return keys;
  }

  return {
    /**
     * The Actor behind a request's session cookie, or why there is none. One read checks the session's limits; its
     * last use is written once the recorded one is over an hour old. A demo session counts only where the demo login runs.
     */
    async authenticate(request: { readonly headers: Headers }): Promise<Actor | "unauthenticated" | "forbidden"> {
      const token = cookieValue(request.headers.get("cookie"), COOKIE);
      if (!token) return "unauthenticated";
      const at = now();
      const [session] = await db
        .select({ claimantId: sessions.claimantId, roles: sessions.roles, lastSeenAt: sessions.lastSeenAt })
        .from(sessions)
        .where(
          and(
            eq(sessions.tokenHash, hash(token)),
            gt(sessions.lastSeenAt, new Date(at.getTime() - IDLE_MS)),
            gt(sessions.createdAt, new Date(at.getTime() - ABSOLUTE_MS)),
            or(isNull(sessions.zitadelExpiresAt), gt(sessions.zitadelExpiresAt, at)),
            demoMode ? undefined : eq(sessions.source, "zitadel"),
          ),
        );
      if (!session) return "unauthenticated";
      if (at.getTime() - session.lastSeenAt.getTime() > SEEN_EVERY_MS) await db.update(sessions).set({ lastSeenAt: at }).where(eq(sessions.tokenHash, hash(token)));
      if (!session.roles.includes("claimant")) return "forbidden";
      return { claimantId: session.claimantId, roles: session.roles, via: "session" };
    },

    async profile(actor: Actor): Promise<Profile> {
      const [row] = await db
        .select({ name: claimants.name, email: claimants.email, timeZone: claimants.timeZone })
        .from(claimants)
        .where(eq(claimants.id, actor.claimantId));
      if (!row) throw new Error("profile: no Claimant for this Actor");
      return row;
    },

    /** What the login page shows, from its query: `refused=1` after a sign-in without the `claimant` role. */
    login(params: Readonly<Record<string, string | string[] | undefined>>): LoginState {
      const next = safeNext(params.next, config.appOrigin);
      if (params.refused === "1") return { state: "refused", people: [], next };
      if (!demoMode) return { state: "signed-out", people: [], next };
      return { state: "demo", people: DEMO_PEOPLE.map(({ id, name }) => ({ id, name })), next };
    },

    /** POST /auth/demo: sign in as one of the demo people. Exists only where no OIDC settings exist. */
    async demoSignIn(request: Request): Promise<Response> {
      if (!demoMode) return new Response(null, { status: 404 });
      if (!sameOrigin(request)) return new Response(null, { status: 403 });
      const form = await request.formData();
      const person = DEMO_PEOPLE.find(({ id }) => id === form.get("who"));
      if (!person) return new Response(null, { status: 400 });
      if (!person.roles.includes("claimant")) return redirect("/login?refused=1");
      const session = await openSession({ sub: `demo:${person.id}`, name: person.name, email: `${person.id}@example.org` }, person.roles, null);
      return redirect(safeNext(form.get("next"), config.appOrigin), session);
    },

    /** GET /auth/sign-in: off to Zitadel with PKCE (S256), state and nonce; they ride back in a short-lived cookie. */
    async signIn(request: Request): Promise<Response> {
      if (!config.oidc) return new Response(null, { status: 404 });
      let endpoints;
      try {
        endpoints = await discovery(config.oidc.issuer);
      } catch {
        return redirect("/login?error=zitadel");
      }
      const flow = { state: random(), nonce: random(), verifier: random(), next: safeNext(new URL(request.url).searchParams.get("next"), config.appOrigin) };
      const authorize = new URL(endpoints.authorization_endpoint);
      authorize.search = new URLSearchParams({
        response_type: "code",
        client_id: config.oidc.clientId,
        redirect_uri: `${config.appOrigin}${CALLBACK_PATH}`,
        scope: "openid profile email",
        state: flow.state,
        nonce: flow.nonce,
        code_challenge: createHash("sha256").update(flow.verifier).digest("base64url"),
        code_challenge_method: "S256",
      }).toString();
      const headers = new Headers({ location: authorize.toString(), "cache-control": "no-store" });
      headers.append("set-cookie", cookie(FLOW_COOKIE, Buffer.from(JSON.stringify(flow)).toString("base64url"), FLOW_SECONDS));
      return new Response(null, { status: 303, headers });
    },

    /**
     * GET /auth/callback: checks state, exchanges the code (client_secret_basic + code_verifier), checks the ID token,
     * then opens a session for a `claimant` only. Roles and the token's expiry are kept on the session; no token is.
     */
    async callback(request: Request): Promise<Response> {
      if (!config.oidc) return new Response(null, { status: 404 });
      const { issuer, clientId, clientSecret } = config.oidc;
      const query = new URL(request.url).searchParams;
      const flow = readFlow(cookieValue(request.headers.get("cookie"), FLOW_COOKIE));
      // A callback this browser's sign-in did not start (another site's link, a stale tab) leaves the session alone.
      if (!flow || !equal(query.get("state") ?? "", flow.state))
        return redirect(query.has("error") ? "/login?error=zitadel" : "/login?error=state", cookie(FLOW_COOKIE, "", 0));
      // Every verified exit ends the session the browser came with; a successful sign-in then issues a fresh one.
      const previous = cookieValue(request.headers.get("cookie"), COOKIE);
      const done = async (path: string, session?: string) => {
        if (previous) await db.delete(sessions).where(eq(sessions.tokenHash, hash(previous)));
        const sessionCookie = session ?? (previous ? cookie(COOKIE, "", 0) : undefined);
        return redirect(path, cookie(FLOW_COOKIE, "", 0), ...(sessionCookie ? [sessionCookie] : []));
      };
      if (query.has("error")) return done("/login?error=zitadel");
      const code = query.get("code");
      if (!code) return done("/login?error=state");

      // A failure is logged with a reason code and its cause; never a token, code, secret, cookie or ID-token body.
      // A database error's message quotes the query's params (sub, name, email), so only its code is logged.
      const fail = (reason: string, cause: string, path: string) => {
        console.error(`sign-in: ${reason}: ${cause}`);
        return done(path);
      };
      let endpoints;
      try {
        endpoints = await discovery(issuer);
      } catch (error) {
        return fail("discovery", causeOf(error), "/login?error=token");
      }
      let idToken: unknown;
      try {
        const tokens = await getJson(fetch, endpoints.token_endpoint, {
          method: "POST",
          headers: { authorization: `Basic ${btoa(`${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`)}` },
          body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: `${config.appOrigin}${CALLBACK_PATH}`, code_verifier: flow.verifier }),
        });
        idToken = tokens.id_token;
      } catch (error) {
        return fail("token", causeOf(error), "/login?error=token");
      }
      if (typeof idToken !== "string") return fail("id_token", "no id_token in the token response", "/login?error=id_token");
      let keys: readonly JsonWebKey[];
      try {
        keys = await signingKeys(endpoints.jwks_uri, kidOf(idToken));
      } catch (error) {
        return fail("jwks", causeOf(error), "/login?error=id_token");
      }
      let claims: Record<string, unknown> | null;
      try {
        claims = await verifyIdToken(idToken, { issuer, clientId, nonce: flow.nonce, now: now(), keys });
      } catch (error) {
        return fail("id_token", causeOf(error), "/login?error=id_token");
      }
      if (!claims) return fail("id_token", "signature, key or claims refused", "/login?error=id_token");
      if (typeof claims.sub !== "string") return fail("id_token", "no sub", "/login?error=id_token");

      // ponytail: `return await` keeps a throw from any step, done() included, inside this catch.
      try {
        const roles = rolesFromClaims(claims);
        if (!roles.includes("claimant")) return await done("/login?refused=1");
        // Name and email come in the ID token only with Zitadel's "User Info inside ID Token" on (facts A1).
        if (typeof claims.name !== "string" || typeof claims.email !== "string") return await fail("profile", "no name or email in the ID token", "/login?error=profile");
        const session = await openSession({ sub: claims.sub, name: claims.name, email: claims.email }, roles, new Date((claims.exp as number) * 1000));
        return await done(safeNext(flow.next, config.appOrigin), session);
      } catch (error) {
        return fail("session", databaseCause(error), "/login?error=session");
      }
    },

    /** POST /auth/sign-out: ends the Dues session only; the Zitadel session stays (ADR 0010). */
    async signOut(request: Request): Promise<Response> {
      if (!sameOrigin(request)) return new Response(null, { status: 403 });
      const token = cookieValue(request.headers.get("cookie"), COOKIE);
      if (token) await db.delete(sessions).where(eq(sessions.tokenHash, hash(token)));
      return redirect("/login", cookie(COOKIE, "", 0));
    },
  };
}

export type Claimants = ReturnType<typeof createClaimants>;

/** What a failure logs: an Error's message, or for anything else the fixed cause a database error gets. */
const causeOf = (error: unknown) => (error instanceof Error ? error.message : databaseCause(error));
/** A database error's code (its own, or its cause's, as drizzle wraps pg), else a fixed cause. */
function databaseCause(error: unknown): string {
  const code = (error as { code?: unknown })?.code ?? (error as { cause?: { code?: unknown } })?.cause?.code;
  return typeof code === "string" ? code : "database error";
}
const random = () => randomBytes(32).toString("base64url");
const equal = (a: string, b: string) => timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());

async function getJson(fetcher: Fetch, url: string, init?: RequestInit): Promise<Record<string, unknown>> {
  const response = await fetcher(url, { ...init, cache: "no-store", signal: AbortSignal.timeout(ZITADEL_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  // A parse error's message can quote the body, so a fixed cause is logged instead.
  return (await response.json().catch(() => {
    throw new Error("invalid JSON");
  })) as Record<string, unknown>;
}

/** The kid in a JWT's header, or undefined; the signature is checked later by verifyIdToken. */
function kidOf(token: string): unknown {
  try {
    return JSON.parse(Buffer.from(token.split(".")[0]!, "base64url").toString("utf8"))?.kid;
  } catch {
    return undefined;
  }
}

function readFlow(value: string | undefined): { state: string; nonce: string; verifier: string; next: string } | null {
  if (!value) return null;
  try {
    const flow = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    const strings = ["state", "nonce", "verifier", "next"].every((key) => typeof flow?.[key] === "string");
    return strings ? flow : null;
  } catch {
    return null;
  }
}

function cookieValue(header: string | null, name: string): string | undefined {
  for (const part of header?.split(";") ?? []) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=") || undefined;
  }
  return undefined;
}

/** A same-origin path to land on, or Home. Parsed, not pattern-matched; backslashes and control characters refused. */
function safeNext(value: unknown, origin: string): string {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//") || /[\\\u0000-\u001f\u007f]/.test(value)) return "/";
  const url = new URL(value, origin);
  if (url.origin !== origin || url.pathname === "/login") return "/";
  return url.pathname + url.search + url.hash;
}

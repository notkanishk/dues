// Claimants (design §7, identity-access): who is asking. One deep Module behind `authenticate(request)`; it hides
// Zitadel, the session table, token hashing (HMAC under SESSION_KEY) and first-sign-in Claimant creation. Session model: ADR 0010.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { and, desc, eq, exists, gt, isNull, or, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { type Actor, clockIn, isAdmin, type Rejected } from "@/src/books/core";
import { isUuid } from "@/src/books/funds";
import { PROFILE_FIELDS, plainLine, profileComplete } from "@/src/claims/claims";
import { auditLog, claimants, pushSubscriptions, sessions } from "@/src/db/schema";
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

/** The login's states (the approved R2 and R4 frames); a failure's code never travels further than this. */
export type LoginStateName = "rest" | "signed-out" | "signed-in" | "refused" | "unreachable" | "unfinished" | "profile" | "expired";

export type LoginState = {
  readonly state: LoginStateName;
  /** Refused only: the address that has no access, from the one-minute refusal cookie. */
  readonly email?: string;
  /** The demo picker; always empty where OIDC settings exist, so no demo name reaches a live page. */
  readonly people: readonly { readonly id: string; readonly name: string }[];
  /** Where to land after signing in: a same-origin path. */
  readonly next: string;
};

/**
 * A Claimant's profile (identity-access "Claimant profile", "Claimant time zone"): name and email from Zitadel; full name
 * (started from the sign-in name), employee code and designation as the Claimant left them ("" when blank), the three the Claim form prints; complete
 * once none of those is blank. Fits `build`'s ClaimantProfile as it is.
 */
export type Profile = {
  readonly name: string;
  readonly email: string;
  readonly fullName: string;
  readonly employeeCode: string;
  readonly designation: string;
  readonly timeZone: string;
  /** The daily nudge's time, HH:MM in timeZone (identity-access "Notification preferences"). */
  readonly nudgeAt: string;
  readonly complete: boolean;
};
/** What updateProfile changes: only the fields given. Text is trimmed; blank or null clears a form field. A time zone is an IANA name. */
export type ProfileChanges = {
  readonly fullName?: string | null;
  readonly employeeCode?: string | null;
  readonly designation?: string | null;
  readonly timeZone?: string;
  readonly nudgeAt?: string;
};
const TEXT_MAX = 120;
/** A daily time, as `<input type="time">` gives it. */
const isNudgeAt = (v: unknown): v is string => typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);

const CALLBACK_PATH = "/auth/callback";
const FLOW_SECONDS = 600;
/** How long the refused address waits for the login to show it. */
const REFUSED_SECONDS = 60;
/** What the login shows for each `error` code a failed sign-in lands with. */
const FAILURES: Readonly<Record<string, LoginStateName>> = {
  unreachable: "unreachable",
  zitadel: "unfinished",
  state: "unfinished",
  token: "unfinished",
  id_token: "unfinished",
  session: "unfinished",
  profile: "profile",
};
const IDLE_MS = 7 * 24 * 60 * 60 * 1000;
const ABSOLUTE_MS = 30 * 24 * 60 * 60 * 1000;
/** Last use is written at most this often, so a busy session is not a write per request. */
const SEEN_EVERY_MS = 60 * 60 * 1000;
/** How long discovery and the JWKS are kept, and how long a call to Zitadel may take. */
const CACHE_MS = 5 * 60 * 1000;
const ZITADEL_TIMEOUT_MS = 5000;

/** A session still in use at `at` (ADR 0010): inside its idle and absolute limits and its Zitadel token's lifetime. */
const live = (at: Date) =>
  and(
    gt(sessions.lastSeenAt, new Date(at.getTime() - IDLE_MS)),
    gt(sessions.createdAt, new Date(at.getTime() - ABSOLUTE_MS)),
    or(isNull(sessions.zitadelExpiresAt), gt(sessions.zitadelExpiresAt, at)),
  );

/**
 * The Actor a Claimant's newest live Zitadel session makes, with the roles that sign-in read, as `authenticate` gives it;
 * null when there is none. For a maintainer's script acting as a named admin (scripts/set-form-template.ts).
 */
export async function sessionActor(db: NodePgDatabase, claimantId: string, at: Date): Promise<Actor | null> {
  if (!isUuid(claimantId)) return null;
  const [session] = await db
    .select({ roles: sessions.roles })
    .from(sessions)
    .where(and(eq(sessions.claimantId, claimantId), eq(sessions.source, "zitadel"), live(at)))
    .orderBy(desc(sessions.createdAt))
    .limit(1);
  return session?.roles.includes("claimant") ? { claimantId, roles: session.roles, via: "session" } : null;
}

/**
 * The Claimants a paperless user could stand for (design §7; document-intake "Owner decides the Claimant"): the one whose email
 * is the paperless user's, whole and ignoring case. Returns at most two: none, the one, or two of several (Intake parks
 * those, never guessing), so never by the email's local part or a lookalike domain.
 */
export async function claimantsForPaperlessUser(db: NodePgDatabase, email: string): Promise<string[]> {
  const wanted = email.trim().toLowerCase();
  if (!wanted) return [];
  const rows = await db.select({ id: claimants.id }).from(claimants).where(sql`lower(${claimants.email}) = ${wanted}`).limit(2);
  return rows.map((r) => r.id);
}

/**
 * Claims today's daily nudge (identity-access "Daily time"): every Claimant with a device whose time has passed today in
 * their own zone (`clockIn`) and who has had none today. nudged_on is set in the statement that claims them, so a late
 * run still sends and a replay, or a second worker, claims no one twice.
 * ponytail: reads every Claimant with a device each minute; fine at a lab's size.
 */
export async function claimDailyNudges(db: NodePgDatabase, now: Date): Promise<string[]> {
  const rows = await db
    .select({ id: claimants.id, timeZone: claimants.timeZone, nudgeAt: claimants.nudgeAt })
    .from(claimants)
    .where(exists(db.select({ one: sql`1` }).from(pushSubscriptions).where(eq(pushSubscriptions.claimantId, claimants.id))));
  const due = rows.flatMap((r) => {
    const { day, time } = clockIn(r.timeZone, now);
    return time >= r.nudgeAt ? [sql`(${r.id}::uuid, ${day}::date)`] : [];
  });
  if (!due.length) return [];
  const claimed = await db.execute<{ id: string }>(
    sql`update claimants c set nudged_on = v.day from (values ${sql.join(due, sql`, `)}) v(id, day) where c.id = v.id and (c.nudged_on is null or c.nudged_on < v.day) returning c.id`,
  );
  return claimed.rows.map((r) => r.id);
}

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
  /** A refused person's address, for the login to show once; never in the URL. */
  const REFUSED_COOKIE = `${config.secure ? "__Host-" : ""}dues_refused`;
  /** The refused address rides to the login in this one-minute cookie, never in the URL. */
  const refusal = (email: unknown) => (typeof email === "string" ? [cookie(REFUSED_COOKIE, encodeURIComponent(email), REFUSED_SECONDS)] : []);
  const refused = (email: unknown) => redirect("/login?refused=1", ...refusal(email));
  const cookie = (name: string, value: string, maxAgeSeconds: number) =>
    `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${config.secure ? "; Secure" : ""}`;
  const sameOrigin = (request: Request) => request.headers.get("origin") === config.appOrigin;

  /**
   * A Claimant is on the team list of People from their first sign-in (SPEC-people "Who is a Person"): their own Person,
   * linked to them, whatever names others share; a typed name is never taken by name (a name is not who someone is).
   * ponytail: two first sign-ins of one Claimant at the same moment could add two; a unique index if that is ever seen.
   */
  async function joinPeople(claimantId: string, name: string) {
    await db.execute(sql`insert into persons (name, claimant_id) select ${name}, ${claimantId} where not exists (select 1 from persons where claimant_id = ${claimantId})`);
  }

  /**
   * Creates or refreshes the Claimant for a subject and opens a session; returns its Set-Cookie. Only for a `claimant`.
   * A new Claimant's full name starts as the sign-in name, held to the profile's own rules (owner, 12 Dec 2026: PR1);
   * a later sign-in never touches it.
   */
  async function openSession(person: { sub: string; name: string; email: string }, roles: Role[], zitadelExpiresAt: Date | null) {
    const fullName = plainLine(person.name);
    const [claimant] = await db
      .insert(claimants)
      .values({ ...person, fullName: fullName && [...fullName].length <= TEXT_MAX ? fullName : null })
      .onConflictDoUpdate({ target: claimants.sub, set: { name: person.name, email: person.email } })
      .returning({ id: claimants.id });
    await joinPeople(claimant!.id, person.name);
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

  /** The Actor's own profile, or, for an admin by session, another Claimant's (identity-access "Role gate"). */
  async function profile(actor: Actor): Promise<Profile>;
  async function profile(actor: Actor, claimantId: string): Promise<Profile | Rejected>;
  async function profile(actor: Actor, claimantId = actor.claimantId): Promise<Profile | Rejected> {
    if (claimantId !== actor.claimantId && !isAdmin(actor)) return { ok: false, reason: "not_found" };
    const [row] = await db.select().from(claimants).where(eq(claimants.id, claimantId));
    if (!row) {
      if (claimantId === actor.claimantId) throw new Error("profile: no Claimant for this Actor");
      return { ok: false, reason: "not_found" };
    }
    const form = { fullName: row.fullName ?? "", employeeCode: row.employeeCode ?? "", designation: row.designation ?? "" };
    return { name: row.name, email: row.email, ...form, timeZone: row.timeZone, nudgeAt: row.nudgeAt, complete: profileComplete(form) };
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
            live(at),
            demoMode ? undefined : eq(sessions.source, "zitadel"),
          ),
        );
      if (!session) return "unauthenticated";
      if (at.getTime() - session.lastSeenAt.getTime() > SEEN_EVERY_MS) await db.update(sessions).set({ lastSeenAt: at }).where(eq(sessions.tokenHash, hash(token)));
      if (!session.roles.includes("claimant")) return "forbidden";
      return { claimantId: session.claimantId, roles: session.roles, via: "session" };
    },

    profile,

    /**
     * Sets the Actor's own profile fields, or, for an admin by session, another Claimant's (identity-access "Role gate"):
     * only the fields given change. Refused before any write; one audit entry, in the same transaction, when anything changed.
     */
    async updateProfile(actor: Actor, changes: ProfileChanges, claimantId = actor.claimantId): Promise<{ readonly ok: true } | Rejected> {
      if (claimantId !== actor.claimantId && !isAdmin(actor)) return { ok: false, reason: "not_found" };
      const set: Partial<Record<(typeof PROFILE_FIELDS)[number] | "timeZone" | "nudgeAt", string | null>> = {};
      for (const field of PROFILE_FIELDS) {
        const value = changes[field];
        if (value === undefined) continue;
        if (value !== null && typeof value !== "string") return { ok: false, reason: "validation", field };
        const text = value === null ? "" : plainLine(value);
        if ([...text].length > TEXT_MAX) return { ok: false, reason: "validation", field };
        set[field] = text || null;
      }
      if (changes.timeZone !== undefined) {
        if (!isTimeZone(changes.timeZone)) return { ok: false, reason: "validation", field: "timeZone" };
        set.timeZone = canonicalZone(changes.timeZone);
      }
      if (changes.nudgeAt !== undefined) {
        if (!isNudgeAt(changes.nudgeAt)) return { ok: false, reason: "validation", field: "nudgeAt" };
        set.nudgeAt = changes.nudgeAt;
      }
      return db.transaction(async (tx) => {
        const [was] = await tx.select().from(claimants).where(eq(claimants.id, claimantId)).for("update");
        if (!was) return { ok: false as const, reason: "not_found" as const };
        const changed = Object.fromEntries(Object.entries(set).filter(([field, value]) => was[field as keyof typeof set] !== value));
        if (!Object.keys(changed).length) return { ok: true as const }; // nothing changed writes nothing
        const state = (row: Parameters<typeof profileComplete>[0]) => (profileComplete(row) ? "complete" : "incomplete");
        await tx.insert(auditLog).values({
          at: now(),
          actorId: actor.claimantId,
          ownerId: claimantId,
          command: "UpdateProfile",
          event: "ProfileUpdated",
          entity: "claimant",
          entityId: claimantId,
          fromState: state(was),
          toState: state({ ...was, ...(changed as typeof set) }),
          payload: changed,
        });
        await tx.update(claimants).set(changed).where(eq(claimants.id, claimantId));
        return { ok: true as const };
      });
    },

    /**
     * What the login page shows, from its query and cookies. A refusal shows only with its cookie (so once); a failure
     * by its code; with a session behind the cookie, signing in finishes and folds on to next.
     */
    async login(params: Readonly<Record<string, string | string[] | undefined>>, request: { readonly headers: Headers }): Promise<LoginState> {
      const next = safeNext(params.next, config.appOrigin);
      const people = demoMode ? DEMO_PEOPLE.map(({ id, name }) => ({ id, name })) : [];
      const at = (state: LoginStateName) => ({ state, people, next });
      const cookies = request.headers.get("cookie");
      const email = params.refused === "1" ? decoded(cookieValue(cookies, REFUSED_COOKIE)) : undefined;
      if (email) return { state: "refused", email, people, next };
      const failure = typeof params.error === "string" && Object.hasOwn(FAILURES, params.error) ? FAILURES[params.error] : undefined;
      if (failure) return at(failure);
      if (typeof params.error === "string") return at("rest");
      if (cookieValue(cookies, COOKIE) && typeof (await this.authenticate(request)) !== "string") return at("signed-in");
      if (params.expired === "1") return at("expired");
      if (params["signed-out"] === "1") return at("signed-out");
      return at("rest");
    },

    /** Whether the request carries a session cookie at all, live or not: the proxy's "expired" against "never signed in". */
    hasSessionCookie(request: { readonly headers: Headers }): boolean {
      return cookieValue(request.headers.get("cookie"), COOKIE) !== undefined;
    },

    /** The Set-Cookie that clears the refusal cookie once the login has read it; null when there is none. */
    forgetRefusal(request: { readonly headers: Headers }): string | null {
      return cookieValue(request.headers.get("cookie"), REFUSED_COOKIE) === undefined ? null : cookie(REFUSED_COOKIE, "", 0);
    },

    /** POST /auth/demo: sign in as one of the demo people. Exists only where no OIDC settings exist. */
    async demoSignIn(request: Request): Promise<Response> {
      if (!demoMode) return new Response(null, { status: 404 });
      if (!sameOrigin(request)) return new Response(null, { status: 403 });
      const form = await request.formData();
      const person = DEMO_PEOPLE.find(({ id }) => id === form.get("who"));
      if (!person) return new Response(null, { status: 400 });
      if (!person.roles.includes("claimant")) return refused(`${person.id}@example.org`);
      const session = await openSession({ sub: `demo:${person.id}`, name: person.name, email: `${person.id}@example.org` }, person.roles, null);
      return redirect(safeNext(form.get("next"), config.appOrigin), session);
    },

    /** GET /auth/sign-in: off to Zitadel with PKCE (S256), state and nonce; they ride back in a short-lived cookie. */
    async signIn(request: Request): Promise<Response> {
      if (!config.oidc) return new Response(null, { status: 404 });
      let endpoints;
      try {
        endpoints = await discovery(config.oidc.issuer);
      } catch (error) {
        // The callback's split: no answer is "unreachable"; a 4xx, bad JSON or another issuer is "didn't finish".
        console.error(`sign-in: discovery: ${causeOf(error)}`);
        return redirect(failedAt(error, "/login?error=token"));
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
        // "Use another account" on the refused login: Zitadel's account chooser, so SSO cannot hand the same account back.
        ...(new URL(request.url).searchParams.get("prompt") === "select_account" ? { prompt: "select_account" } : {}),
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
      const done = async (path: string, session?: string, ...more: string[]) => {
        if (previous) await db.delete(sessions).where(eq(sessions.tokenHash, hash(previous)));
        const sessionCookie = session ?? (previous ? cookie(COOKIE, "", 0) : undefined);
        return redirect(path, cookie(FLOW_COOKIE, "", 0), ...(sessionCookie ? [sessionCookie] : []), ...more);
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
        return fail("discovery", causeOf(error), failedAt(error, "/login?error=token"));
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
        return fail("token", causeOf(error), failedAt(error, "/login?error=token"));
      }
      if (typeof idToken !== "string") return fail("id_token", "no id_token in the token response", "/login?error=id_token");
      let keys: readonly JsonWebKey[];
      try {
        keys = await signingKeys(endpoints.jwks_uri, kidOf(idToken));
      } catch (error) {
        return fail("jwks", causeOf(error), failedAt(error, "/login?error=id_token"));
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
        if (!roles.includes("claimant")) return await done("/login?refused=1", undefined, ...refusal(claims.email));
        // Name and email come in the ID token only with Zitadel's "User Info inside ID Token" on (facts A1).
        if (typeof claims.name !== "string" || typeof claims.email !== "string") return await fail("profile", "no name or email in the ID token", "/login?error=profile");
        const session = await openSession({ sub: claims.sub, name: claims.name, email: claims.email }, roles, new Date((claims.exp as number) * 1000));
        // Back to the login, which closes the loop and folds on to next (signing in, phase 2).
        const next = safeNext(flow.next, config.appOrigin);
        return await done(next === "/" ? "/login" : `/login?next=${encodeURIComponent(next)}`, session);
      } catch (error) {
        return fail("session", databaseCause(error), "/login?error=session");
      }
    },

    /** POST /auth/sign-out: ends the Dues session only; the Zitadel session stays (ADR 0010). */
    async signOut(request: Request): Promise<Response> {
      if (!sameOrigin(request)) return new Response(null, { status: 403 });
      const token = cookieValue(request.headers.get("cookie"), COOKIE);
      if (token) await db.delete(sessions).where(eq(sessions.tokenHash, hash(token)));
      return redirect("/login?signed-out=1", cookie(COOKIE, "", 0));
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
/** An IANA zone name the runtime knows, e.g. "Asia/Kolkata" or "UTC"; never an offset such as "+05:30". */
// ponytail: Intl.DateTimeFormat, not Intl.supportedValuesOf: Bun lists Asia/Calcutta there and not Asia/Kolkata.
/**
 * A zone's IANA name, the one spelling stored ("asia/calcutta" is "Asia/Kolkata"): the runtime fixes the case, and the old
 * names ICU still answers with (CLDR keeps them; browsers list them and give them as the device's zone) become IANA's.
 * ponytail: CLDR's list of such names (tc39 proposal-canonical-tz); a runtime that answers in IANA names makes it a no-op.
 */
const IANA: Record<string, string> = {
  "Africa/Asmera": "Africa/Asmara",
  "America/Buenos_Aires": "America/Argentina/Buenos_Aires",
  "America/Catamarca": "America/Argentina/Catamarca",
  "America/Cordoba": "America/Argentina/Cordoba",
  "America/Godthab": "America/Nuuk",
  "America/Indianapolis": "America/Indiana/Indianapolis",
  "America/Jujuy": "America/Argentina/Jujuy",
  "America/Louisville": "America/Kentucky/Louisville",
  "America/Mendoza": "America/Argentina/Mendoza",
  "Asia/Calcutta": "Asia/Kolkata",
  "Asia/Katmandu": "Asia/Kathmandu",
  "Asia/Rangoon": "Asia/Yangon",
  "Asia/Saigon": "Asia/Ho_Chi_Minh",
  "Atlantic/Faeroe": "Atlantic/Faroe",
  "Europe/Kiev": "Europe/Kyiv",
  "Pacific/Enderbury": "Pacific/Kanton",
  "Pacific/Ponape": "Pacific/Pohnpei",
  "Pacific/Truk": "Pacific/Chuuk",
};
function canonicalZone(zone: string) {
  const resolved = new Intl.DateTimeFormat("en", { timeZone: zone.trim() }).resolvedOptions().timeZone;
  const iana = IANA[resolved] ?? resolved;
  return isTimeZone(iana) ? iana : resolved;
}

export function isTimeZone(value: unknown): value is string {
  if (typeof value !== "string" || !/^[A-Za-z][\w+-]*(\/[\w+-]+)*$/.test(value.trim())) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: value.trim() });
    return true;
  } catch {
    return false;
  }
}
const random = () => randomBytes(32).toString("base64url");
const equal = (a: string, b: string) => timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());

/** Zitadel did not answer: the network failed, the call timed out, or it answered 5xx. */
class Unreachable extends Error {}
const unreachable = (error: unknown) => error instanceof Unreachable;
/** Where a failed call to Zitadel lands: no answer is "unreachable"; anything else lands on `otherwise`. */
const failedAt = (error: unknown, otherwise: string) => (unreachable(error) ? "/login?error=unreachable" : otherwise);

async function getJson(fetcher: Fetch, url: string, init?: RequestInit): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetcher(url, { ...init, cache: "no-store", signal: AbortSignal.timeout(ZITADEL_TIMEOUT_MS) });
  } catch (error) {
    throw new Unreachable(error instanceof Error ? error.message : "fetch failed");
  }
  if (response.status >= 500) throw new Unreachable(`${url}: HTTP ${response.status}`);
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

/** A cookie value percent-decoded, or undefined when it is missing or malformed. */
function decoded(value: string | undefined): string | undefined {
  try {
    return value === undefined ? undefined : decodeURIComponent(value);
  } catch {
    return undefined;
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
  // Dot segments can resolve "/a/..//host" to "//host", which a browser reads as another site.
  if (url.origin !== origin || url.pathname === "/login" || /^\/[\/\\]/.test(url.pathname)) return "/";
  return url.pathname + url.search + url.hash;
}

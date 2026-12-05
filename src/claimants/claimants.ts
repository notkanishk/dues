// Claimants (design §7, identity-access): who is asking. One deep Module behind `authenticate(request)`; it hides
// Zitadel, the session table, token hashing and first-sign-in Claimant creation. Session model: ADR 0010.
import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, isNull, or } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Actor } from "@/src/books/core";
import { claimants, sessions } from "@/src/db/schema";
import type { AuthConfig } from "./config";
import type { Role } from "./id-token";

export type Deps = {
  readonly db: NodePgDatabase;
  readonly config: AuthConfig;
  readonly now: () => Date;
  /** Reaches Zitadel (discovery, JWKS, token endpoint); a fake in tests. */
  readonly fetch: typeof fetch;
};

export type LoginState = {
  readonly state: "signed-out" | "refused" | "demo";
  /** The demo picker; always empty where OIDC settings exist, so no demo name reaches a live page. */
  readonly people: readonly { readonly id: string; readonly name: string }[];
  /** Where to land after signing in: a same-origin path. */
  readonly next: string;
};

export type Profile = { readonly name: string; readonly email: string; readonly timeZone: string };

const COOKIE = "dues_session";
const IDLE_MS = 7 * 24 * 60 * 60 * 1000;
const ABSOLUTE_MS = 30 * 24 * 60 * 60 * 1000;

/** The dev demo login's people: fictional, one per access outcome. */
const DEMO_PEOPLE: readonly { id: string; name: string; roles: Role[] }[] = [
  { id: "dexter", name: "Dexter", roles: ["claimant"] },
  { id: "mickey", name: "Mickey", roles: ["claimant", "admin"] },
  { id: "courage", name: "Courage", roles: [] },
];

export function createClaimants({ db, config, now }: Deps) {
  const demoMode = config.oidc === null;

  const redirect = (path: string, ...cookies: string[]) => {
    const headers = new Headers({ location: `${config.appOrigin}${path}`, "cache-control": "no-store" });
    for (const cookie of cookies) headers.append("set-cookie", cookie);
    return new Response(null, { status: 303, headers });
  };
  const cookie = (name: string, value: string, path: string, maxAgeSeconds: number) =>
    `${name}=${value}; Path=${path}; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${config.secure ? "; Secure" : ""}`;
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
    return cookie(COOKIE, token, "/", Math.max(0, Math.floor((ends - at.getTime()) / 1000)));
  }

  return {
    /**
     * The Actor behind a request's session cookie, or why there is none. One statement checks the session's limits
     * and marks it used. A demo session counts only where the demo login runs.
     */
    async authenticate(request: { readonly headers: Headers }): Promise<Actor | "unauthenticated" | "forbidden"> {
      const token = cookieValue(request.headers.get("cookie"), COOKIE);
      if (!token) return "unauthenticated";
      const at = now();
      const [session] = await db
        .update(sessions)
        .set({ lastSeenAt: at })
        .where(
          and(
            eq(sessions.tokenHash, hash(token)),
            gt(sessions.lastSeenAt, new Date(at.getTime() - IDLE_MS)),
            gt(sessions.createdAt, new Date(at.getTime() - ABSOLUTE_MS)),
            or(isNull(sessions.zitadelExpiresAt), gt(sessions.zitadelExpiresAt, at)),
            demoMode ? undefined : eq(sessions.source, "zitadel"),
          ),
        )
        .returning({ claimantId: sessions.claimantId, roles: sessions.roles });
      if (!session) return "unauthenticated";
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

    /** POST /auth/sign-out: ends the Dues session only; the Zitadel session stays (ADR 0010). */
    async signOut(request: Request): Promise<Response> {
      if (!sameOrigin(request)) return new Response(null, { status: 403 });
      const token = cookieValue(request.headers.get("cookie"), COOKIE);
      if (token) await db.delete(sessions).where(eq(sessions.tokenHash, hash(token)));
      return redirect("/login", cookie(COOKIE, "", "/", 0));
    },
  };
}

export type Claimants = ReturnType<typeof createClaimants>;

const hash = (token: string) => createHash("sha256").update(token).digest("hex");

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

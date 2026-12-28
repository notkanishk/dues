import { createHash, createHmac } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, pool } from "@/src/db/index";
import { claimants, persons, sessions } from "@/src/db/schema";
import { createClaimants } from "./claimants";
import type { AuthConfig } from "./config";

// Claimants through its Interface against a real Postgres (DATABASE_URL): the dev demo login, server-side sessions,
// authenticate, sign-out (identity-access "Sign-in through Zitadel", "Role gate", "Sessions", "Demo login on dev").

const KEY = "0123456789abcdef".repeat(4);
const DEMO: AuthConfig = { appOrigin: "http://127.0.0.1:3000", secure: false, oidc: null, sessionKey: KEY };
const LIVE: AuthConfig = {
  appOrigin: "https://dues.example.org",
  secure: true,
  oidc: { issuer: "https://auth.example.org", clientId: "<CLIENT_ID>", clientSecret: "<CLIENT_SECRET>" },
  sessionKey: KEY,
};
/** Paths that start with one "/" but resolve, dot segments removed, to "//evil.com". */
const DOT_ESCAPES = ["/.//evil.com", "/a/..//evil.com", "/login/..//evil.com", "/%2e%2e//evil.com"];
const hmac = (token: string, key = KEY) => createHmac("sha256", key).update(token).digest("hex");
const DAY = 24 * 60 * 60 * 1000;
const START = new Date("2026-12-01T10:00:00.000Z");
let clock = START;
const noFetch = async () => {
  throw new Error("the demo login never calls Zitadel");
};
const demo = createClaimants({ db, config: DEMO, now: () => clock, fetch: noFetch });
const live = createClaimants({ db, config: LIVE, now: () => clock, fetch: noFetch });

const post = (path: string, form: Record<string, string>, headers: Record<string, string> = { origin: DEMO.appOrigin }) =>
  new Request(`${DEMO.appOrigin}${path}`, { method: "POST", body: new URLSearchParams(form), headers });
const cookieOf = (response: Response) => /dues_session=([^;]*)/.exec(response.headers.get("set-cookie") ?? "")?.[1];
const withCookie = (token: string | undefined) => ({ headers: new Headers(token === undefined ? {} : { cookie: `other=1; dues_session=${token}` }) });
const signInAs = async (who: string, next?: string) => {
  const response = await demo.demoSignIn(post("/auth/demo", next === undefined ? { who } : { who, next }));
  return { response, token: cookieOf(response) };
};
const actorOf = async (token: string | undefined) => {
  const result = await demo.authenticate(withCookie(token));
  if (typeof result === "string") throw new Error(`expected an Actor, got ${result}`);
  return result;
};

beforeAll(() => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set; these tests need a real Postgres");
});
afterAll(() => pool.end());

describe("demo login", () => {
  it("Dexter signs in as a claimant, lands on next, and his Claimant has name, email and the default zone", async () => {
    clock = START;
    const { response, token } = await signInAs("dexter", "/expenses?open=1");
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("http://127.0.0.1:3000/expenses?open=1");
    const cookie = response.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).toMatch(/Path=\//);
    expect(cookie).not.toMatch(/Secure/i); // the dev origin is http
    expect(cookie).toMatch(/^dues_session=/); // so the plain name, not __Host-
    const actor = await actorOf(token);
    expect(actor).toEqual({ claimantId: expect.any(String), roles: ["claimant"], via: "session" });
    expect(await demo.profile(actor)).toMatchObject({ name: "Dexter", email: "dexter@example.org", timeZone: "Asia/Kolkata" });
  });

  it("Mickey is a claimant and an admin", async () => {
    expect((await actorOf((await signInAs("mickey")).token)).roles).toEqual(["claimant", "admin"]);
  });

  it("Courage has no role: no session, and the refused state of the login, his address in a one-minute cookie", async () => {
    const { response, token } = await signInAs("courage");
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("http://127.0.0.1:3000/login?refused=1");
    expect(token).toBeUndefined();
    expect(response.headers.get("set-cookie")).toBe("dues_refused=courage%40example.org; Path=/; HttpOnly; SameSite=Lax; Max-Age=60");
  });

  it("a second sign-in is the same Claimant: keyed on the subject", async () => {
    const first = await actorOf((await signInAs("dexter")).token);
    const second = await actorOf((await signInAs("dexter")).token);
    expect(second.claimantId).toBe(first.claimantId);
  });

  it("the first sign-in gives the Claimant their own Person, linked, never one typed by name; a later one adds none (SPEC-people)", async () => {
    // As before Dexter's first sign-in (the database outlives a run): none of his, and a payee typed "Dexter", unlinked.
    const was = await actorOf((await signInAs("dexter")).token);
    await db.delete(persons).where(eq(persons.claimantId, was.claimantId));
    await db.insert(persons).values({ name: "Dexter" }).onConflictDoNothing();
    const dexter = await actorOf((await signInAs("dexter")).token);
    await signInAs("dexter");
    expect(await db.select().from(persons).where(eq(persons.claimantId, dexter.claimantId))).toMatchObject([{ name: "Dexter" }]);
    expect(await db.select().from(persons).where(and(eq(persons.name, "Dexter"), isNull(persons.claimantId)))).toHaveLength(1);
  });

  it("an unknown person is refused", async () => {
    const { response, token } = await signInAs("johnny");
    expect(response.status).toBe(400);
    expect(token).toBeUndefined();
  });

  it("a cross-site or Origin-less POST is refused", async () => {
    for (const headers of [{ origin: "https://evil.example" }, {}] as Record<string, string>[]) {
      const response = await demo.demoSignIn(post("/auth/demo", { who: "dexter" }, headers));
      expect(response.status).toBe(403);
      expect(cookieOf(response)).toBeUndefined();
    }
  });

  it("next is a same-origin path only; anything else lands on Home", async () => {
    for (const next of ["//evil.example", "/\\evil.example", "/\t/evil.example", "https://evil.example/x", "javascript:alert(1)", "expenses", "/login", "/login?refused=1", ...DOT_ESCAPES]) {
      const { response } = await signInAs("dexter", next);
      expect(response.headers.get("location"), next).toBe("http://127.0.0.1:3000/");
    }
    expect((await signInAs("dexter", "/claims/2026?x=1#top")).response.headers.get("location")).toBe("http://127.0.0.1:3000/claims/2026?x=1#top");
  });

  it("where OIDC settings exist there is no demo login", async () => {
    const response = await live.demoSignIn(new Request("https://dues.example.org/auth/demo", { method: "POST", body: new URLSearchParams({ who: "dexter" }), headers: { origin: LIVE.appOrigin } }));
    expect(response.status).toBe(404);
    expect(cookieOf(response)).toBeUndefined();
  });

  it("a session made by the demo login is refused wherever OIDC settings exist", async () => {
    const { token } = await signInAs("mickey");
    expect(await live.authenticate(withCookie(token))).toBe("unauthenticated");
  });
});

describe("login state", () => {
  const PEOPLE = [{ id: "dexter", name: "Dexter" }, { id: "mickey", name: "Mickey" }, { id: "courage", name: "Courage" }];
  const none = { headers: new Headers() };
  const refusal = (name: string, email: string) => ({ headers: new Headers({ cookie: `${name}=${encodeURIComponent(email)}` }) });

  it("demo: resting, with the picker of three fictional people", async () => {
    expect(await demo.login({}, none)).toEqual({ state: "rest", people: PEOPLE, next: "/" });
  });

  it("OIDC: resting, no demo people, next kept only when it is a same-origin path", async () => {
    expect(await live.login({ next: "/claims" }, none)).toEqual({ state: "rest", people: [], next: "/claims" });
    expect((await live.login({ next: "//evil.example" }, none)).next).toBe("/");
    // Dot segments that resolve to a protocol-relative path would send location.replace off the site.
    for (const next of DOT_ESCAPES) expect((await live.login({ next }, none)).next, next).toBe("/");
  });

  it("refused: the address comes from the refusal cookie, never the URL; without the cookie the login rests", async () => {
    expect(await live.login({ refused: "1" }, refusal("__Host-dues_refused", "dexter@example.edu"))).toEqual({ state: "refused", email: "dexter@example.edu", people: [], next: "/" });
    expect((await demo.login({ refused: "1" }, refusal("dues_refused", "courage@example.edu"))).state).toBe("refused");
    expect((await live.login({ refused: "1", email: "courage@example.edu" }, none)).state).toBe("rest");
    expect(JSON.stringify(await live.login({ refused: "1", email: "courage@example.edu" }, none))).not.toContain("courage");
  });

  it("each failure code names its state; the code itself goes no further", async () => {
    const cases: [string, string][] = [
      ["unreachable", "unreachable"],
      ["zitadel", "unfinished"],
      ["state", "unfinished"],
      ["token", "unfinished"],
      ["id_token", "unfinished"],
      ["session", "unfinished"],
      ["profile", "profile"],
      ["anything-else", "rest"],
      ["constructor", "rest"], // never read through the prototype
      ["__proto__", "rest"],
    ];
    for (const [error, state] of cases) expect(await live.login({ error }, none), error).toEqual({ state, people: [], next: "/" });
  });

  it("expired keeps next; signed out says so once", async () => {
    expect(await live.login({ expired: "1", next: "/claims" }, none)).toEqual({ state: "expired", people: [], next: "/claims" });
    expect((await live.login({ "signed-out": "1" }, none)).state).toBe("signed-out");
  });

  it("with a session behind the cookie: signed in, folding to next", async () => {
    const { token } = await signInAs("dexter");
    expect(await demo.login({ next: "/claims" }, withCookie(token))).toEqual({ state: "signed-in", people: PEOPLE, next: "/claims" });
    expect((await demo.login({}, withCookie("not-a-session"))).state).toBe("rest");
  });

  it("the session cookie is seen even when its session is gone", () => {
    expect(demo.hasSessionCookie(withCookie("gone"))).toBe(true);
    expect(demo.hasSessionCookie(withCookie(undefined))).toBe(false);
    expect(live.hasSessionCookie({ headers: new Headers({ cookie: "__Host-dues_session=x" }) })).toBe(true);
  });

  it("the refusal cookie is cleared once read, only when present", () => {
    expect(live.forgetRefusal(refusal("__Host-dues_refused", "dexter@example.edu"))).toMatch(/^__Host-dues_refused=; Path=\/; HttpOnly; SameSite=Lax; Max-Age=0; Secure$/);
    expect(live.forgetRefusal(none)).toBeNull();
  });
});

describe("sessions", () => {
  it("no cookie, or a cookie no session has, is unauthenticated", async () => {
    expect(await demo.authenticate(withCookie(undefined))).toBe("unauthenticated");
    expect(await demo.authenticate(withCookie("not-a-session"))).toBe("unauthenticated");
  });

  it("only the token's HMAC under SESSION_KEY is stored", async () => {
    const { token } = await signInAs("dexter");
    expect(await db.select({ claimantId: sessions.claimantId }).from(sessions).where(eq(sessions.tokenHash, token!))).toEqual([]);
    expect(await db.select({ claimantId: sessions.claimantId }).from(sessions).where(eq(sessions.tokenHash, hmac(token!)))).toHaveLength(1);
  });

  it("a row planted with database access alone opens nothing: plain SHA-256 or another key does not authenticate", async () => {
    const [claimant] = await db.insert(claimants).values({ sub: `planted-${crypto.randomUUID()}`, name: "Courage", email: "courage@example.org" }).returning({ id: claimants.id });
    const plant = async (token: string, tokenHash: string) => {
      await db.insert(sessions).values({ tokenHash, claimantId: claimant!.id, roles: ["claimant", "admin"], source: "demo", zitadelExpiresAt: null, createdAt: clock, lastSeenAt: clock });
      return demo.authenticate(withCookie(token));
    };
    const [sha, otherKey, rightKey] = ["sha", "other-key", "right-key"].map((name) => `planted-${name}-${crypto.randomUUID()}`) as [string, string, string];
    clock = START;
    expect(await plant(sha, createHash("sha256").update(sha).digest("hex"))).toBe("unauthenticated");
    expect(await plant(otherKey, hmac(otherKey, "f".repeat(64)))).toBe("unauthenticated");
    expect(await plant(rightKey, hmac(rightKey))).toEqual({ claimantId: claimant!.id, roles: ["claimant", "admin"], via: "session" });
  });

  it("7 days idle ends a session; use keeps it going", async () => {
    clock = START;
    const { token } = await signInAs("dexter");
    clock = new Date(START.getTime() + 6 * DAY);
    await actorOf(token);
    clock = new Date(START.getTime() + 12 * DAY);
    await actorOf(token);
    clock = new Date(START.getTime() + 19 * DAY + 1000);
    expect(await demo.authenticate(withCookie(token))).toBe("unauthenticated");
    clock = START;
  });

  it("use records the last-seen time at most once an hour", async () => {
    clock = START;
    const { token } = await signInAs("dexter");
    const lastSeen = async () =>
      (await db.select({ at: sessions.lastSeenAt }).from(sessions).where(eq(sessions.tokenHash, hmac(token!))))[0]!.at;
    clock = new Date(START.getTime() + 59 * 60 * 1000);
    await actorOf(token);
    expect(await lastSeen()).toEqual(START);
    clock = new Date(START.getTime() + 61 * 60 * 1000);
    await actorOf(token);
    expect(await lastSeen()).toEqual(clock);
    clock = START;
  });

  it("30 days after sign-in a session ends, however much it is used", async () => {
    clock = START;
    const { token } = await signInAs("dexter");
    for (let day = 6; day <= 24; day += 6) {
      clock = new Date(START.getTime() + day * DAY);
      await actorOf(token);
    }
    clock = new Date(START.getTime() + 30 * DAY - 1000);
    await actorOf(token);
    clock = new Date(START.getTime() + 30 * DAY + 1000);
    expect(await demo.authenticate(withCookie(token))).toBe("unauthenticated");
    clock = START;
  });
});

describe("sign-out", () => {
  it("ends the Dues session, clears the cookie and goes to the login", async () => {
    const { token } = await signInAs("dexter");
    const response = await demo.signOut(new Request(`${DEMO.appOrigin}/auth/sign-out`, { method: "POST", headers: { origin: DEMO.appOrigin, cookie: `dues_session=${token}` } }));
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("http://127.0.0.1:3000/login?signed-out=1");
    expect(response.headers.get("set-cookie")).toMatch(/dues_session=;.*Max-Age=0/i);
    expect(await demo.authenticate(withCookie(token))).toBe("unauthenticated");
  });

  it("a cross-site POST is refused and the session stays", async () => {
    const { token } = await signInAs("dexter");
    const response = await demo.signOut(new Request(`${DEMO.appOrigin}/auth/sign-out`, { method: "POST", headers: { origin: "https://evil.example", cookie: `dues_session=${token}` } }));
    expect(response.status).toBe(403);
    await actorOf(token);
  });
});

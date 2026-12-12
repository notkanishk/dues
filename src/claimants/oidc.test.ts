import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db, pool } from "@/src/db/index";
import { type Claimants, createClaimants } from "./claimants";
import type { AuthConfig } from "./config";

// Sign-in through Zitadel, through Claimants' Interface against a real Postgres and a fake Zitadel (discovery, JWKS,
// token endpoint) behind the injected fetch. Authorization code + PKCE (S256) + client_secret_basic, state and nonce;
// the ID token is checked here with WebCrypto (identity-access "Sign-in through Zitadel"; facts A2, A3, A7).

const ISSUER = "https://auth.example.org";
const LIVE: AuthConfig = { appOrigin: "https://dues.example.org", secure: true, oidc: { issuer: ISSUER, clientId: "<CLIENT_ID>", clientSecret: "<CLIENT_SECRET>" }, sessionKey: "0123456789abcdef".repeat(4) };
const HOUR = 60 * 60 * 1000;
const START = new Date("2026-12-01T10:00:00.000Z");
let clock = START;

const fixture = (name: string): Record<string, unknown> =>
  JSON.parse(readFileSync(new URL(`../../test/fixtures/zitadel/${name}.json`, import.meta.url), "utf8"));
const b64url = (data: string | ArrayBuffer) => Buffer.from(typeof data === "string" ? data : new Uint8Array(data)).toString("base64url");
const rsa = () =>
  crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);

// The fake Zitadel. Each test sets what the token endpoint's ID token says; the nonce comes from the authorize URL.
let zitadelKey: CryptoKeyPair;
let otherKey: CryptoKeyPair;
let tokenCalls: Request[] = [];
let idToken: (nonce: string) => Promise<string>;
let tokenStatus = 200;
let tokenBody: string | null = null;
let nonceSent = "";
let issuedIdToken = "";
let jwkOverrides: Record<string, unknown> = {};
let jwksKid = "k1";
/** Every call to Zitadel: its URL and whether it carried an abort signal. */
let zitadelCalls: { url: string; signal: unknown }[] = [];
/** A URL whose fetch times out, as AbortSignal.timeout does. */
let timesOut = "";

async function sign(claims: Record<string, unknown>, { key = zitadelKey.privateKey, header = { alg: "RS256", kid: "k1", typ: "JWT" } } = {}) {
  const input = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claims))}`;
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(input));
  return `${input}.${b64url(signature)}`;
}
const tokenFor = (name: string, overrides: Record<string, unknown> = {}) => (nonce: string) =>
  sign({ ...fixture(name), nonce, iat: Math.floor(clock.getTime() / 1000), exp: Math.floor((clock.getTime() + 12 * HOUR) / 1000), ...overrides });

const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const request = new Request(input, init);
  const url = request.url;
  zitadelCalls.push({ url, signal: init?.signal });
  if (url === timesOut) throw new DOMException("The operation timed out.", "TimeoutError");
  if (url === `${ISSUER}/.well-known/openid-configuration`)
    return Response.json({ issuer: ISSUER, authorization_endpoint: `${ISSUER}/oauth/v2/authorize`, token_endpoint: `${ISSUER}/oauth/v2/token`, jwks_uri: `${ISSUER}/oauth/v2/keys` });
  if (url === `${ISSUER}/oauth/v2/keys`) return Response.json({ keys: [{ ...(await crypto.subtle.exportKey("jwk", zitadelKey.publicKey)), kid: jwksKid, use: "sig", alg: "RS256", ...jwkOverrides }] });
  if (url === `${ISSUER}/oauth/v2/token` && request.method === "POST") {
    tokenCalls.push(request.clone());
    if (tokenBody !== null) return new Response(tokenBody, { headers: { "content-type": "application/json" } });
    if (tokenStatus !== 200) return Response.json({ error: "invalid_client", error_description: "invalid secret" }, { status: tokenStatus });
    issuedIdToken = await idToken(nonceSent);
    return Response.json({ access_token: "opaque-access-token", token_type: "Bearer", expires_in: 43199, id_token: issuedIdToken });
  }
  return new Response("not found", { status: 404 });
}) as typeof fetch;

// A fresh Claimants per test, so its 5-minute cache of discovery and JWKS does not carry over.
let live: Claimants;
const fresh = () => (live = createClaimants({ db, config: LIVE, now: () => clock, fetch: fakeFetch }));
const DISCOVERY = `${ISSUER}/.well-known/openid-configuration`;
const JWKS = `${ISSUER}/oauth/v2/keys`;
const callsTo = (url: string) => zitadelCalls.filter((call) => call.url === url).length;
const demo = createClaimants({ db, config: { appOrigin: "http://127.0.0.1:3000", secure: false, oidc: null, sessionKey: LIVE.sessionKey }, now: () => clock, fetch: fakeFetch });

const setCookies = (response: Response) => response.headers.getSetCookie();
const cookieValue = (response: Response, name: string) => setCookies(response).map((c) => new RegExp(`^${name}=([^;]*)`).exec(c)?.[1]).find((v) => v !== undefined);

/** Starts a sign-in and returns the authorize URL and the browser's flow cookie. */
async function start(next?: string) {
  const response = await live.signIn(new Request(`${LIVE.appOrigin}/auth/sign-in${next === undefined ? "" : `?next=${encodeURIComponent(next)}`}`));
  const authorize = new URL(response.headers.get("location") ?? "");
  nonceSent = authorize.searchParams.get("nonce") ?? "";
  return { response, authorize, flowCookie: cookieValue(response, "__Host-dues_oidc") ?? "" };
}
/** Zitadel sends the browser back with this code and state. */
const callback = (query: string, flowCookie: string, session?: string) =>
  live.callback(new Request(`${LIVE.appOrigin}/auth/callback?${query}`, { headers: { cookie: `__Host-dues_oidc=${flowCookie}${session === undefined ? "" : `; __Host-dues_session=${session}`}` } }));
/** A whole sign-in; `session` is a Dues session cookie the browser already holds. */
async function signIn(token: (nonce: string) => Promise<string>, next?: string, session?: string) {
  idToken = token;
  const { authorize, flowCookie } = await start(next);
  return callback(`code=the-code&state=${authorize.searchParams.get("state")}`, flowCookie, session);
}
const authenticateWith = (token: string | undefined) => live.authenticate({ headers: new Headers({ cookie: `__Host-dues_session=${token}` }) });
const actorOf = async (response: Response) => {
  const token = cookieValue(response, "__Host-dues_session");
  const result = await live.authenticate({ headers: new Headers({ cookie: `__Host-dues_session=${token}` }) });
  if (typeof result === "string") throw new Error(`expected an Actor, got ${result}`);
  return result;
};

beforeAll(async () => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set; these tests need a real Postgres");
  zitadelKey = await rsa();
  otherKey = await rsa();
});
beforeEach(() => {
  clock = START;
  tokenCalls = [];
  tokenStatus = 200;
  tokenBody = null;
  jwkOverrides = {};
  jwksKid = "k1";
  zitadelCalls = [];
  timesOut = "";
  fresh();
});
afterEach(() => {
  vi.restoreAllMocks();
});
afterAll(() => pool.end());

describe("starting a sign-in", () => {
  it("sends the browser to Zitadel's authorize endpoint with PKCE S256, state and nonce", async () => {
    const { response, authorize } = await start("/claims");
    expect(response.status).toBe(303);
    expect(`${authorize.origin}${authorize.pathname}`).toBe(`${ISSUER}/oauth/v2/authorize`);
    const params = Object.fromEntries(authorize.searchParams);
    expect(params).toEqual({
      response_type: "code",
      client_id: "<CLIENT_ID>",
      redirect_uri: "https://dues.example.org/auth/callback",
      scope: "openid profile email",
      state: expect.stringMatching(/^[\w-]{43}$/),
      nonce: expect.stringMatching(/^[\w-]{43}$/),
      code_challenge: expect.stringMatching(/^[\w-]{43}$/),
      code_challenge_method: "S256",
    });
    expect(params.state).not.toBe(params.nonce);
    const cookie = setCookies(response).find((c) => c.startsWith("__Host-dues_oidc="))!;
    expect(cookie).toMatch(/Path=\/(;|$)/); // __Host- needs Path=/ and no Domain
    expect(cookie).not.toMatch(/Domain=/i);
    expect(cookie).toMatch(/Max-Age=600(;|$)/);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);
    expect(cookie).toMatch(/Secure/);
  });

  it("each start has its own state, nonce and verifier", async () => {
    const one = (await start()).authorize.searchParams;
    const two = (await start()).authorize.searchParams;
    for (const name of ["state", "nonce", "code_challenge"]) expect(one.get(name)).not.toBe(two.get(name));
  });

  it("on an http dev origin the cookies keep their plain names", async () => {
    const dev = createClaimants({ db, config: { ...LIVE, appOrigin: "http://127.0.0.1:3000", secure: false }, now: () => clock, fetch: fakeFetch });
    idToken = tokenFor("claimant");
    const started = await dev.signIn(new Request("http://127.0.0.1:3000/auth/sign-in"));
    nonceSent = new URL(started.headers.get("location")!).searchParams.get("nonce")!;
    const flow = setCookies(started).find((c) => c.startsWith("dues_oidc="))!;
    expect(flow).not.toMatch(/Secure/);
    const state = new URL(started.headers.get("location")!).searchParams.get("state");
    const done = await dev.callback(new Request(`http://127.0.0.1:3000/auth/callback?code=c&state=${state}`, { headers: { cookie: flow.split(";")[0]! } }));
    expect(setCookies(done).find((c) => c.startsWith("dues_session="))).toMatch(/^dues_session=[\w-]{43};/);
  });

  it("prompt=select_account (\"Use another account\") reaches Zitadel; no other prompt does", async () => {
    const chooser = await live.signIn(new Request(`${LIVE.appOrigin}/auth/sign-in?prompt=select_account`));
    expect(new URL(chooser.headers.get("location")!).searchParams.get("prompt")).toBe("select_account");
    for (const prompt of ["none", "login", "consent", ""]) {
      const response = await live.signIn(new Request(`${LIVE.appOrigin}/auth/sign-in?prompt=${prompt}`));
      expect(new URL(response.headers.get("location")!).searchParams.has("prompt"), prompt).toBe(false);
    }
  });

  it("there is no Zitadel sign-in where the demo login runs", async () => {
    expect((await demo.signIn(new Request("http://127.0.0.1:3000/auth/sign-in"))).status).toBe(404);
    expect((await demo.callback(new Request("http://127.0.0.1:3000/auth/callback?code=x&state=y"))).status).toBe(404);
  });
});

describe("the callback", () => {
  it("a claimant: the code is exchanged with Basic auth and the PKCE verifier, the session opens, the login finishes on to next", async () => {
    const response = await signIn(tokenFor("claimant"), "/claims?x=1");
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("https://dues.example.org/login?next=%2Fclaims%3Fx%3D1");

    const exchange = tokenCalls[0]!;
    expect(exchange.headers.get("authorization")).toBe(`Basic ${btoa("%3CCLIENT_ID%3E:%3CCLIENT_SECRET%3E")}`);
    const body = new URLSearchParams(await exchange.text());
    expect(body.get("grant_type")).toBe("authorization_code");
    expect(body.get("code")).toBe("the-code");
    expect(body.get("redirect_uri")).toBe("https://dues.example.org/auth/callback");
    expect(body.get("client_secret")).toBeNull();
    const verifier = body.get("code_verifier")!;
    expect(verifier).toMatch(/^[\w-]{43,128}$/);

    const session = setCookies(response).find((c) => c.startsWith("__Host-dues_session="))!;
    expect(session).toMatch(/HttpOnly/);
    expect(session).toMatch(/SameSite=Lax/);
    expect(session).toMatch(/Secure/);
    expect(session).toMatch(/Path=\/(;|$)/);
    expect(session).not.toMatch(/Domain=/i);
    expect(setCookies(response).find((c) => c.startsWith("__Host-dues_oidc="))).toMatch(/Max-Age=0/);

    const actor = await actorOf(response);
    expect(actor.roles).toEqual(["claimant"]);
    expect(await live.profile(actor)).toMatchObject({ name: "Dexter Lab", email: "dexter@example.org", timeZone: "Asia/Kolkata" });
  });

  it("the verifier sent to the token endpoint is the one behind the code_challenge", async () => {
    idToken = tokenFor("claimant");
    const { authorize, flowCookie } = await start();
    await callback(`code=c&state=${authorize.searchParams.get("state")}`, flowCookie);
    const verifier = new URLSearchParams(await tokenCalls[0]!.text()).get("code_verifier")!;
    expect(createHash("sha256").update(verifier).digest("base64url")).toBe(authorize.searchParams.get("code_challenge"));
  });

  it("claimant and admin grants: both roles on the session", async () => {
    expect((await actorOf(await signIn(tokenFor("claimant-admin")))).roles).toEqual(["claimant", "admin"]);
  });

  it("no claimant role (admin alone, or roles only in groups): no session, the refused state", async () => {
    for (const name of ["admin-only", "groups-only", "no-roles"]) {
      const response = await signIn(tokenFor(name, { sub: `refused-${name}` }));
      expect(response.headers.get("location"), name).toBe("https://dues.example.org/login?refused=1");
      expect(cookieValue(response, "__Host-dues_session"), name).toBeUndefined();
    }
  });

  it("refused: the address rides to the login in a one-minute httpOnly cookie, never in the URL", async () => {
    const response = await signIn(tokenFor("admin-only", { sub: "refused-cookie", email: "dexter@example.edu" }));
    expect(response.headers.get("location")).not.toContain("dexter");
    expect(setCookies(response).find((c) => c.startsWith("__Host-dues_refused="))).toBe("__Host-dues_refused=dexter%40example.edu; Path=/; HttpOnly; SameSite=Lax; Max-Age=60; Secure");
  });

  it("a refused sign-in while signed in ends the old session and clears its cookie", async () => {
    const old = cookieValue(await signIn(tokenFor("claimant")), "__Host-dues_session")!;
    const response = await signIn(tokenFor("admin-only", { sub: "refused-while-signed-in" }), undefined, old);
    expect(response.headers.get("location")).toBe("https://dues.example.org/login?refused=1");
    expect(setCookies(response).find((c) => c.startsWith("__Host-dues_session="))).toMatch(/^__Host-dues_session=;.*Max-Age=0/);
    expect(await authenticateWith(old)).toBe("unauthenticated");
  });

  it("a callback no sign-in of this browser started leaves the session alone: no forced logout", async () => {
    const old = cookieValue(await signIn(tokenFor("claimant")), "__Host-dues_session")!;
    const { authorize, flowCookie } = await start();
    const state = authorize.searchParams.get("state");
    const unverified = [
      ["an error link from another site", "error=x", ""],
      ["a late duplicate callback, its flow cookie already cleared", `code=c&state=${state}`, ""],
      ["a mismatched state", "code=c&state=forged", flowCookie],
      ["an error with a mismatched state", "error=access_denied&state=forged", flowCookie],
    ] as const;
    for (const [name, query, flow] of unverified) {
      const response = await callback(query, flow, old);
      expect(setCookies(response).find((c) => c.startsWith("__Host-dues_session=")), name).toBeUndefined();
      expect(setCookies(response).find((c) => c.startsWith("__Host-dues_oidc=")), name).toMatch(/Max-Age=0/);
      expect(await authenticateWith(old), name).not.toBe("unauthenticated");
    }
    expect(tokenCalls).toHaveLength(1);
  });

  it("a verified Zitadel error while signed in ends the old session", async () => {
    const old = cookieValue(await signIn(tokenFor("claimant")), "__Host-dues_session")!;
    const { authorize, flowCookie } = await start();
    const response = await callback(`error=access_denied&state=${authorize.searchParams.get("state")}`, flowCookie, old);
    expect(response.headers.get("location")).toBe("https://dues.example.org/login?error=zitadel");
    expect(setCookies(response).find((c) => c.startsWith("__Host-dues_session="))).toMatch(/Max-Age=0/);
    expect(await authenticateWith(old)).toBe("unauthenticated");
  });

  it("a repeat sign-in ends the old session and issues a fresh one", async () => {
    const old = cookieValue(await signIn(tokenFor("claimant")), "__Host-dues_session")!;
    const response = await signIn(tokenFor("claimant"), undefined, old);
    const fresh = cookieValue(response, "__Host-dues_session")!;
    expect(fresh).toMatch(/^[\w-]{43}$/);
    expect(fresh).not.toBe(old);
    expect(setCookies(response).filter((c) => c.startsWith("__Host-dues_session="))).toHaveLength(1);
    expect(await authenticateWith(old)).toBe("unauthenticated");
    await actorOf(response);
  });

  it("a first sign-in starts the full name from the sign-in name, still editable (owner, 12 Dec 2026: PR1)", async () => {
    const actor = await actorOf(await signIn(tokenFor("claimant", { sub: `sub-${crypto.randomUUID()}` })));
    expect(await live.profile(actor)).toMatchObject({ name: "Dexter Lab", fullName: "Dexter Lab", employeeCode: "", designation: "", complete: false });
    expect(await live.updateProfile(actor, { fullName: "Dexter Lab Jr" })).toEqual({ ok: true });
    expect(await live.profile(actor)).toMatchObject({ fullName: "Dexter Lab Jr" });
  });

  it("a later sign-in refreshes name and email on the same Claimant, and keeps the full name as the Claimant left it", async () => {
    const sub = `sub-${crypto.randomUUID()}`;
    const first = await actorOf(await signIn(tokenFor("claimant", { sub })));
    await live.updateProfile(first, { fullName: null });
    const second = await actorOf(await signIn(tokenFor("claimant", { sub, name: "Dexter Lab II", email: "dexter2@example.org" })));
    expect(second.claimantId).toBe(first.claimantId);
    expect(await live.profile(second)).toMatchObject({ name: "Dexter Lab II", email: "dexter2@example.org", fullName: "" });
  });

  it("the session needs Zitadel again once the ID token's lifetime passes", async () => {
    const response = await signIn(tokenFor("claimant", { exp: Math.floor((START.getTime() + 2 * HOUR) / 1000) }));
    expect(setCookies(response).find((c) => c.startsWith("__Host-dues_session="))).toMatch(/Max-Age=7200(;|$)/);
    clock = new Date(START.getTime() + 2 * HOUR - 1000);
    await actorOf(response);
    clock = new Date(START.getTime() + 2 * HOUR + 1000);
    expect(await live.authenticate({ headers: new Headers({ cookie: `__Host-dues_session=${cookieValue(response, "__Host-dues_session")}` }) })).toBe("unauthenticated");
  });

  it("an unsafe next lands on Home", async () => {
    expect((await signIn(tokenFor("claimant"), "//evil.example")).headers.get("location")).toBe("https://dues.example.org/login");
  });

  it("a next planted in the flow cookie is checked again: Home, never another origin", async () => {
    idToken = tokenFor("claimant");
    nonceSent = "planted-nonce";
    for (const next of ["@evil.example", "//evil.example", "/\\evil.example"]) {
      const flow = b64url(JSON.stringify({ state: "planted-state", nonce: nonceSent, verifier: "v".repeat(43), next }));
      const response = await callback("code=c&state=planted-state", flow);
      expect(response.headers.get("location"), next).toBe("https://dues.example.org/login");
    }
  });

  it("a state that does not match the flow cookie: no token exchange, no session", async () => {
    idToken = tokenFor("claimant");
    const { flowCookie } = await start();
    const response = await callback("code=c&state=forged", flowCookie);
    expect(response.headers.get("location")).toBe("https://dues.example.org/login?error=state");
    expect(tokenCalls).toHaveLength(0);
    expect(cookieValue(response, "__Host-dues_session")).toBeUndefined();
  });

  it("no flow cookie, or a mangled one: refused before the exchange", async () => {
    idToken = tokenFor("claimant");
    const { authorize } = await start();
    for (const flowCookie of ["", "not-json"]) {
      const response = await callback(`code=c&state=${authorize.searchParams.get("state")}`, flowCookie);
      expect(response.headers.get("location")).toBe("https://dues.example.org/login?error=state");
    }
    expect(tokenCalls).toHaveLength(0);
  });

  it("Zitadel sends an error: back to the login, flow cookie cleared", async () => {
    const { flowCookie } = await start();
    const response = await callback("error=access_denied&state=x", flowCookie);
    expect(response.headers.get("location")).toBe("https://dues.example.org/login?error=zitadel");
    expect(setCookies(response).find((c) => c.startsWith("__Host-dues_oidc="))).toMatch(/Max-Age=0/);
  });

  it("the token endpoint answers 5xx, or the JWKS times out: Zitadel is unreachable", async () => {
    tokenStatus = 503;
    expect((await signIn(tokenFor("claimant"))).headers.get("location")).toBe("https://dues.example.org/login?error=unreachable");
    tokenStatus = 200;
    timesOut = JWKS;
    expect((await signIn(tokenFor("claimant"))).headers.get("location")).toBe("https://dues.example.org/login?error=unreachable");
    timesOut = DISCOVERY;
    fresh();
    idToken = tokenFor("claimant");
    expect((await start()).response.headers.get("location")).toBe("https://dues.example.org/login?error=unreachable");
  });

  it("the token endpoint refuses: back to the login", async () => {
    tokenStatus = 401;
    const response = await signIn(tokenFor("claimant"));
    expect(response.headers.get("location")).toBe("https://dues.example.org/login?error=token");
    expect(cookieValue(response, "__Host-dues_session")).toBeUndefined();
  });

  it("a failed sign-in is logged with a reason and its cause, never a secret, code, cookie or token", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const text = () => JSON.stringify(logged.mock.calls);
    const secrets = ["<CLIENT_SECRET>", btoa("%3CCLIENT_ID%3E:%3CCLIENT_SECRET%3E"), "the-code", "opaque-access-token"];

    tokenStatus = 401;
    idToken = tokenFor("claimant");
    const { authorize, flowCookie } = await start();
    await callback(`code=the-code&state=${authorize.searchParams.get("state")}`, flowCookie, "a-session-token");
    expect(text()).toMatch(/sign-in: token: .*HTTP 401/);
    for (const secret of [...secrets, flowCookie, "a-session-token"]) expect(text()).not.toContain(secret);

    logged.mockClear();
    tokenStatus = 200;
    await signIn((nonce) => sign({ ...fixture("claimant"), nonce, iat: 0, exp: 9999999999 }, { key: otherKey.privateKey }));
    expect(text()).toMatch(/sign-in: id_token: /);
    for (const secret of [...secrets, issuedIdToken, ...issuedIdToken.split(".")]) expect(text()).not.toContain(secret);

    logged.mockClear();
    await signIn(tokenFor("claimant", { email: undefined }));
    expect(text()).toMatch(/sign-in: profile: /);
  });

  it("a token response that is not JSON is logged as invalid JSON, never its body", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    tokenBody = "leaked-body-text";
    const response = await signIn(tokenFor("claimant"));
    expect(response.headers.get("location")).toBe("https://dues.example.org/login?error=token");
    expect(JSON.stringify(logged.mock.calls)).toContain("sign-in: token: invalid JSON");
    expect(JSON.stringify(logged.mock.calls)).not.toContain("leaked-body");
  });

  it("a dependency that throws after verification: the reason is logged, the old session ends, the flow cookie clears", async () => {
    const old = cookieValue(await signIn(tokenFor("claimant")), "__Host-dues_session")!;
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(db, "insert").mockImplementationOnce(() => {
      throw new Error("database gone");
    });
    const response = await signIn(tokenFor("claimant"), undefined, old);
    expect(response.headers.get("location")).toBe("https://dues.example.org/login?error=session");
    expect(JSON.stringify(logged.mock.calls)).toContain("sign-in: session: database error");
    expect(setCookies(response).find((c) => c.startsWith("__Host-dues_oidc="))).toMatch(/Max-Age=0/);
    expect(setCookies(response).find((c) => c.startsWith("__Host-dues_session="))).toMatch(/Max-Age=0/);
    expect(await authenticateWith(old)).toBe("unauthenticated");
  });

  it("a database error is logged by its code or a fixed cause, never its message: the query params carry sub, name and email", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const leaky = new Error('Failed query: insert into "claimants" params: sub-1,Dexter Lab,dexter@example.org');
    const coded = Object.assign(new Error("Failed query: params: dexter@example.org"), { cause: Object.assign(new Error("terminating connection"), { code: "57P01" }) });
    for (const [thrown, cause] of [[leaky, "database error"], [coded, "57P01"], ["dexter@example.org", "database error"]] as const) {
      logged.mockClear();
      vi.spyOn(db, "insert").mockImplementationOnce(() => {
        throw thrown;
      });
      const response = await signIn(tokenFor("claimant"));
      expect(response.headers.get("location")).toBe("https://dues.example.org/login?error=session");
      expect(JSON.stringify(logged.mock.calls)).toContain(`sign-in: session: ${cause}`);
      expect(JSON.stringify(logged.mock.calls)).not.toContain("dexter@example.org");
    }
  });

  it("an ID token without name or email: back to the login, no Claimant made", async () => {
    for (const missing of [{ name: undefined }, { email: undefined }]) {
      const response = await signIn(tokenFor("claimant", missing));
      expect(response.headers.get("location")).toBe("https://dues.example.org/login?error=profile");
    }
  });
});

describe("the ID token is checked", () => {
  const nowS = () => Math.floor(clock.getTime() / 1000);
  const cases: [string, (nonce: string) => Promise<string>][] = [
    ["signed by another key", (nonce) => sign({ ...fixture("claimant"), nonce, iat: nowS(), exp: nowS() + 3600 }, { key: otherKey.privateKey })],
    ["an unknown kid", (nonce) => sign({ ...fixture("claimant"), nonce, iat: nowS(), exp: nowS() + 3600 }, { header: { alg: "RS256", kid: "k2", typ: "JWT" } })],
    ["alg none", async (nonce) => `${b64url(JSON.stringify({ alg: "none", kid: "k1" }))}.${b64url(JSON.stringify({ ...fixture("claimant"), nonce, iat: nowS(), exp: nowS() + 3600 }))}.`],
    ["alg HS256", (nonce) => sign({ ...fixture("claimant"), nonce, iat: nowS(), exp: nowS() + 3600 }, { header: { alg: "HS256", kid: "k1", typ: "JWT" } })],
    ["another issuer", tokenFor("claimant", { iss: "https://evil.example" })],
    ["an aud without the client ID", tokenFor("claimant", { aud: ["<PROJECT_ID>"] })],
    ["a single aud that is another client", tokenFor("claimant", { aud: "<OTHER_CLIENT_ID>", azp: undefined })],
    ["an azp of another client", tokenFor("claimant", { azp: "<OTHER_CLIENT_ID>" })],
    ["several audiences and no azp", tokenFor("claimant", { azp: undefined })],
    ["expired", tokenFor("claimant", { exp: nowS() - 120 })],
    ["no exp", tokenFor("claimant", { exp: undefined })],
    ["issued in the future", tokenFor("claimant", { iat: nowS() + 600 })],
    ["no iat", tokenFor("claimant", { iat: undefined })],
    ["another nonce", tokenFor("claimant", { nonce: "replayed" })],
    ["a tampered payload", async (nonce) => {
      const [h, , s] = (await tokenFor("claimant")(nonce)).split(".");
      return `${h}.${b64url(JSON.stringify({ ...fixture("claimant-admin"), nonce, iat: nowS(), exp: nowS() + 3600 }))}.${s}`;
    }],
  ];
  for (const [name, token] of cases) {
    it(`refused when ${name}`, async () => {
      const response = await signIn(token);
      expect(response.headers.get("location")).toBe("https://dues.example.org/login?error=id_token");
      expect(cookieValue(response, "__Host-dues_session")).toBeUndefined();
    });
  }

  it("refused when the JWK is for another use or another algorithm", async () => {
    for (const overrides of [{ use: "enc" }, { alg: "RS512" }, { alg: "none" }]) {
      jwkOverrides = overrides;
      fresh();
      const response = await signIn(tokenFor("claimant"));
      expect(response.headers.get("location"), JSON.stringify(overrides)).toBe("https://dues.example.org/login?error=id_token");
    }
  });

  it("a JWK without use or alg is still used", async () => {
    jwkOverrides = { use: undefined, alg: undefined };
    expect((await actorOf(await signIn(tokenFor("claimant")))).roles).toEqual(["claimant"]);
  });

  it("a single aud equal to the client ID needs no azp", async () => {
    expect((await actorOf(await signIn(tokenFor("claimant", { aud: "<CLIENT_ID>", azp: undefined })))).roles).toEqual(["claimant"]);
  });
});

describe("calls to Zitadel", () => {
  it("each carries a timeout; one that times out goes to the login and is logged", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    timesOut = `${ISSUER}/oauth/v2/token`;
    const response = await signIn(tokenFor("claimant"));
    expect(response.headers.get("location")).toBe("https://dues.example.org/login?error=unreachable");
    expect(JSON.stringify(logged.mock.calls)).toContain("sign-in: token: The operation timed out.");
    timesOut = DISCOVERY;
    fresh();
    expect((await start()).response.headers.get("location")).toBe("https://dues.example.org/login?error=unreachable");
    timesOut = "";
    await signIn(tokenFor("claimant"));
    expect(new Set(zitadelCalls.map((call) => call.url))).toEqual(new Set([DISCOVERY, `${ISSUER}/oauth/v2/token`, JWKS]));
    for (const call of zitadelCalls) expect(call.signal, call.url).toBeInstanceOf(AbortSignal);
  });

  it("discovery and the JWKS are read once per 5 minutes", async () => {
    await actorOf(await signIn(tokenFor("claimant")));
    expect([callsTo(DISCOVERY), callsTo(JWKS)]).toEqual([1, 1]);
    clock = new Date(START.getTime() + 4 * 60 * 1000);
    await actorOf(await signIn(tokenFor("claimant")));
    expect([callsTo(DISCOVERY), callsTo(JWKS)]).toEqual([1, 1]);
    clock = new Date(START.getTime() + 6 * 60 * 1000);
    await actorOf(await signIn(tokenFor("claimant")));
    expect([callsTo(DISCOVERY), callsTo(JWKS)]).toEqual([2, 2]);
  });

  it("an ID token with a kid the cached JWKS lacks: the JWKS is read again once, then the sign-in is refused", async () => {
    await actorOf(await signIn(tokenFor("claimant")));
    const before = callsTo(JWKS);
    const nowS = Math.floor(clock.getTime() / 1000);
    const response = await signIn((nonce) => sign({ ...fixture("claimant"), nonce, iat: nowS, exp: nowS + 3600 }, { header: { alg: "RS256", kid: "k2", typ: "JWT" } }));
    expect(response.headers.get("location")).toBe("https://dues.example.org/login?error=id_token");
    expect(callsTo(JWKS) - before).toBe(1);
  });

  it("Zitadel rotates its key: the new kid is found by that one read again", async () => {
    await actorOf(await signIn(tokenFor("claimant")));
    jwksKid = "k2";
    const nowS = Math.floor(clock.getTime() / 1000);
    const response = await signIn((nonce) => sign({ ...fixture("claimant"), nonce, iat: nowS, exp: nowS + 3600 }, { header: { alg: "RS256", kid: "k2", typ: "JWT" } }));
    expect((await actorOf(response)).roles).toEqual(["claimant"]);
    expect(callsTo(JWKS)).toBe(2);
  });
});

describe("each sign-in outcome lands on its login state", () => {
  /** Follows the callback's redirect into the login page: its query, and the cookies the callback set. */
  async function landing(response: Response) {
    const location = new URL(response.headers.get("location")!);
    expect(location.pathname).toBe("/login");
    const cookie = setCookies(response).map((c) => c.split(";")[0]).filter((c) => !c.endsWith("=")).join("; ");
    return live.login(Object.fromEntries(location.searchParams), { headers: new Headers({ cookie }) });
  }
  const quiet = () => vi.spyOn(console, "error").mockImplementation(() => {});

  it("signed in: the loop closes and folds to next", async () => {
    expect(await landing(await signIn(tokenFor("claimant"), "/claims"))).toEqual({ state: "signed-in", people: [], next: "/claims" });
  });

  it("refused: the address that has no access", async () => {
    expect(await landing(await signIn(tokenFor("admin-only", { sub: "refused-landing", email: "dexter@example.edu" })))).toMatchObject({ state: "refused", email: "dexter@example.edu" });
  });

  it("Zitadel unreachable: discovery, token or JWKS down, timed out or 5xx", async () => {
    quiet();
    tokenStatus = 502;
    expect((await landing(await signIn(tokenFor("claimant")))).state).toBe("unreachable");
    tokenStatus = 200;
    timesOut = JWKS;
    expect((await landing(await signIn(tokenFor("claimant")))).state).toBe("unreachable");
    timesOut = DISCOVERY;
    fresh();
    expect((await landing((await start()).response)).state).toBe("unreachable");
  });

  it("sign-in didn't finish: state mismatch, token 4xx, refused ID token, Zitadel's own error, failed save", async () => {
    quiet();
    const { flowCookie } = await start();
    expect((await landing(await callback("code=c&state=forged", flowCookie))).state).toBe("unfinished");
    const started = await start();
    expect((await landing(await callback(`error=access_denied&state=${started.authorize.searchParams.get("state")}`, started.flowCookie))).state).toBe("unfinished");
    tokenStatus = 400;
    expect((await landing(await signIn(tokenFor("claimant")))).state).toBe("unfinished");
    tokenStatus = 200;
    expect((await landing(await signIn(tokenFor("claimant", { nonce: "replayed" })))).state).toBe("unfinished");
    vi.spyOn(db, "insert").mockImplementationOnce(() => {
      throw new Error("database gone");
    });
    expect((await landing(await signIn(tokenFor("claimant")))).state).toBe("unfinished");
  });

  it("starting a sign-in against a misconfigured issuer, a discovery 4xx or bad JSON: didn't finish, not unreachable", async () => {
    quiet();
    const wrongIssuer = createClaimants({ db, config: { ...LIVE, oidc: { ...LIVE.oidc!, issuer: `${ISSUER}/wrong` } }, now: () => clock, fetch: fakeFetch });
    const answering = (body: string, status: number) =>
      createClaimants({ db, config: LIVE, now: () => clock, fetch: (async () => new Response(body, { status, headers: { "content-type": "application/json" } })) as unknown as typeof fetch });
    for (const [name, claimants] of [
      ["misconfigured issuer", wrongIssuer],
      ["discovery 404", answering("{}", 404)],
      ["bad JSON", answering("{not json", 200)],
      ["issuer differs", answering(JSON.stringify({ issuer: "https://other.example.org" }), 200)],
    ] as const) {
      const response = await claimants.signIn(new Request(`${LIVE.appOrigin}/auth/sign-in`));
      expect(response.headers.get("location"), name).toBe("https://dues.example.org/login?error=token");
      expect((await landing(response)).state, name).toBe("unfinished");
    }
  });

  it("profile missing: no name or email in the ID token", async () => {
    quiet();
    expect((await landing(await signIn(tokenFor("claimant", { email: undefined })))).state).toBe("profile");
  });
});

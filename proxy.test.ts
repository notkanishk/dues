import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// The gate (identity-access "Role gate"): every page needs a session except /login, /auth/* and /api/health.
// Real Postgres (DATABASE_URL); the demo login makes the session.
const ORIGIN = "http://127.0.0.1:3000";
const saved = { ...process.env };
let proxy: (request: NextRequest) => Promise<Response>;
let token = "";

beforeAll(async () => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set; these tests need a real Postgres");
  Object.assign(process.env, { DUES_DEMO_LOGIN: "1", APP_ORIGIN: ORIGIN, SESSION_KEY: "0123456789abcdef".repeat(4), OIDC_ISSUER: "", OIDC_CLIENT_ID: "", OIDC_CLIENT_SECRET: "" });
  ({ proxy } = await import("./proxy"));
  const { claimants } = await import("@/src/claimants");
  const response = await claimants().demoSignIn(new Request(`${ORIGIN}/auth/demo`, { method: "POST", body: new URLSearchParams({ who: "dexter" }), headers: { origin: ORIGIN } }));
  token = /dues_session=([^;]*)/.exec(response.headers.get("set-cookie") ?? "")![1]!;
});
afterAll(async () => {
  process.env = { ...saved };
  const { pool } = await import("@/src/db");
  await pool.end();
});

const request = (path: string, cookie?: string) => new NextRequest(`http://localhost:3000${path}`, { headers: cookie ? { cookie } : {} });
const passes = (response: Response) => response.headers.get("x-middleware-next") === "1";

describe("proxy", () => {
  it("lets the login, the sign-in routes and the health check through without a session", async () => {
    for (const path of ["/login", "/login?refused=1", "/auth/sign-in", "/auth/callback?code=x", "/auth/demo", "/auth/sign-out", "/api/health", "/api/paperless/webhook", "/favicon.svg", "/favicon-16.svg", "/manifest.webmanifest", "/sw.js"]) {
      expect(passes(await proxy(request(path))), path).toBe(true);
    }
  });

  it("sends a page request without a session to the login, on the app origin, keeping where it was going", async () => {
    const response = await proxy(request("/claims?x=1"));
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(`${ORIGIN}/login?next=%2Fclaims%3Fx%3D1`);
    expect((await proxy(request("/"))).headers.get("location")).toBe(`${ORIGIN}/login`);
  });

  it("near-miss paths are gated too", async () => {
    for (const path of ["/loginx", "/authx", "/auth/anything-else", "/auth/", "/auth/callback/x", "/api/healthz", "/api/health/x", "/api/paperless/webhook/x", "/favicon.svgx", "/favicon.ico", "/x.json"]) {
      expect(passes(await proxy(request(path))), path).toBe(false);
    }
  });

  it("an API request without a session is a 401, not a redirect", async () => {
    const response = await proxy(request("/api/expenses"));
    expect(response.status).toBe(401);
  });

  it("a session lets a page through", async () => {
    expect(passes(await proxy(request("/", `dues_session=${token}`)))).toBe(true);
    expect(passes(await proxy(request("/claims", `dues_session=${token}`)))).toBe(true);
  });

  it("a cookie with no session behind it: the login says the session expired, keeping where it was going", async () => {
    expect((await proxy(request("/", "dues_session=forged"))).headers.get("location")).toBe(`${ORIGIN}/login?expired=1`);
    expect((await proxy(request("/claims?x=1", "dues_session=forged"))).headers.get("location")).toBe(`${ORIGIN}/login?expired=1&next=%2Fclaims%3Fx%3D1`);
  });

  it("the login clears the one-minute refusal cookie as it shows it, and only then", async () => {
    const shown = await proxy(request("/login?refused=1", "dues_refused=dexter%40example.edu"));
    expect(passes(shown)).toBe(true);
    expect(shown.headers.get("set-cookie")).toMatch(/^dues_refused=; Path=\/; HttpOnly; SameSite=Lax; Max-Age=0$/);
    expect(shown.headers.get("cache-control"), "a page that shows an address is never cached").toBe("no-store");
    expect((await proxy(request("/login"))).headers.get("set-cookie")).toBeNull();
  });
});

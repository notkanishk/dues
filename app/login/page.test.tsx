import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

// The login page: what it says in each state (the approved words, verbatim), and that a page rendered with OIDC
// settings carries none of the demo people.
const saved = { ...process.env };
let cookie = "";
vi.mock("next/headers", () => ({ headers: async () => new Headers(cookie ? { cookie } : {}) }));
afterEach(() => {
  process.env = { ...saved };
  cookie = "";
});

async function render(env: Record<string, string>, query: Record<string, string> = {}) {
  vi.resetModules();
  process.env = { ...saved, OIDC_ISSUER: "", OIDC_CLIENT_ID: "", OIDC_CLIENT_SECRET: "", DUES_DEMO_LOGIN: "", SESSION_KEY: "0123456789abcdef".repeat(4), ...env };
  const { default: LoginPage } = await import("./page");
  return renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve(query) }));
}
// The visible words: tags dropped; drawings (the wordmark is an image named "Dues ex machina"), screen-reader-only
// spans and hidden labels left out.
const words = (html: string) =>
  html
    .replace(/<svg[\s\S]*?<\/svg>/g, " ")
    .replace(/<wbr\/?>/g, "")
    .replace(/<([a-z]+)[^>]* class="sr"[^>]*>[^<]*<\/\1>/g, " ")
    .replace(/<[^>]*aria-hidden="true"[^>]*>[^<]*<\/[^>]+>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
const LIVE = { OIDC_ISSUER: "https://auth.example.org", OIDC_CLIENT_ID: "<CLIENT_ID>", OIDC_CLIENT_SECRET: "<CLIENT_SECRET>", APP_ORIGIN: "http://127.0.0.1:3000" };
const DEMO = { DUES_DEMO_LOGIN: "1", APP_ORIGIN: "http://127.0.0.1:3000" };
const REST = "God knows what you spent. Finance doesn’t.";
const FOOT = "Divine intervention, locally fabricated. Powered by Paperless";

describe("login page", () => {
  it("resting, with OIDC settings: the name, the line, one way in, and none of the demo people", async () => {
    // DUES_DEMO_LOGIN=1 refuses to start on https, so the flag is tried beside OIDC settings on an http origin.
    const html = await render({ ...LIVE, DUES_DEMO_LOGIN: "1" });
    expect(html).toContain('aria-label="Dues ex machina"');
    expect(words(html)).toBe(`${REST} Sign in with Zitadel ${FOOT}`);
    expect(html).toContain('action="/auth/sign-in"');
    for (const word of ["Dexter", "Mickey", "Courage", "dexter", "mickey", "courage", "/auth/demo", "Dev demo"]) expect(html).not.toContain(word);
  });

  it("resting: next rides along to the sign-in", async () => {
    expect(await render(LIVE, { next: "/claims" })).toContain('name="next" value="/claims"');
  });

  it("demo: a labelled dev-demo picker of Dexter, Mickey and Courage in the frame, and no Zitadel button", async () => {
    const html = await render(DEMO);
    for (const name of ["Dexter", "Mickey", "Courage", "Dev demo"]) expect(html).toContain(name);
    expect(html).toContain('action="/auth/demo"');
    expect(html).not.toContain("Sign in with Zitadel");
    expect(words(html)).toContain(REST);
  });

  it("refused: the address from the cookie, who can help, and Zitadel's account chooser", async () => {
    cookie = "dues_refused=dexter%40example.edu";
    const html = await render(LIVE, { refused: "1" });
    expect(words(html)).toBe(`dexter@example.edu has no access to Dues. Ask a makerspace admin for access. Use another account ${FOOT}`);
    expect(html).toContain('name="prompt" value="select_account"');
    expect(html).not.toContain("Sign in with Zitadel");
  });

  it("refused without the cookie (shown once): the resting login", async () => {
    expect(words(await render(LIVE, { refused: "1" }))).toBe(`${REST} Sign in with Zitadel ${FOOT}`);
  });

  it("each failure says its approved words, and never its code", async () => {
    const cases: [string, string][] = [
      ["unreachable", "Zitadel isn’t answering. Nothing you did. Try again in a minute. Try again"],
      ["token", "Sign-in didn’t finish. Nothing you did. Try again. Try again"],
      ["state", "Sign-in didn’t finish. Nothing you did. Try again. Try again"],
      ["profile", "Zitadel didn’t send your name or email. Nothing you did. Tell a makerspace admin. Try again"],
    ];
    for (const [error, said] of cases) {
      const html = await render(LIVE, { error });
      expect(words(html), error).toBe(`${said} ${FOOT}`);
      expect(words(html), error).not.toContain(error === "profile" ? "error" : error);
    }
  });

  it("expired: both approved lines, and next kept", async () => {
    const html = await render(LIVE, { expired: "1", next: "/claims" });
    expect(words(html)).toBe(`Signed out after a while. Sign in to pick up where you left off. Sign in with Zitadel ${FOOT}`);
    expect(html).toContain('name="next" value="/claims"');
  });

  it("signed out: the resting login", async () => {
    expect(words(await render(LIVE, { "signed-out": "1" }))).toBe(`${REST} Sign in with Zitadel ${FOOT}`);
  });

  it("one polite status line, outside the words", async () => {
    const html = await render(LIVE, { error: "unreachable" });
    expect(html.match(/role="status"/g)).toHaveLength(1);
    expect(html).toContain('aria-live="polite"');
  });
});

describe("the signed-in hand-off", () => {
  it("lands only on a path with one leading slash and no backslash or control character; anything else is Home", async () => {
    const { landingFor } = await import("./login");
    for (const kept of ["/", "/claims", "/claims?x=1#a"]) expect(landingFor(kept), kept).toBe(kept);
    for (const sent of ["//evil.com", "/\\evil.com", "/\t/evil.com", "/\n/evil.com", "/a\\b", "/a\u0000", "/a\u007f", "https://evil.com", ""])
      expect(landingFor(sent), JSON.stringify(sent)).toBe("/");
  });

  it("folds to Home after the loop closes (800 + 400), or under reduced motion as soon as the strike ends (480 + 400)", async () => {
    const { foldAfter } = await import("./login");
    expect(foldAfter(false)).toBe(1200);
    expect(foldAfter(true)).toBe(880);
  });
});

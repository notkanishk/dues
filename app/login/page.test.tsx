import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

// The bare login page (its look is replaced by the finalised design): what it says in each state, and that a page
// rendered with OIDC settings carries none of the demo people.
const saved = { ...process.env };
afterEach(() => {
  process.env = { ...saved };
});

async function render(env: Record<string, string>, query: Record<string, string> = {}) {
  vi.resetModules();
  process.env = { ...saved, OIDC_ISSUER: "", OIDC_CLIENT_ID: "", OIDC_CLIENT_SECRET: "", DUES_DEMO_LOGIN: "", SESSION_KEY: "0123456789abcdef".repeat(4), ...env };
  const { default: LoginPage } = await import("./page");
  return renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve(query) }));
}
const LIVE = { OIDC_ISSUER: "https://auth.example.org", OIDC_CLIENT_ID: "<CLIENT_ID>", OIDC_CLIENT_SECRET: "<CLIENT_SECRET>", APP_ORIGIN: "https://dues.example.org" };
const DEMO = { DUES_DEMO_LOGIN: "1", APP_ORIGIN: "http://127.0.0.1:3000" };

describe("login page", () => {
  it("signed out, with OIDC settings: the name and one way in, and none of the demo people", async () => {
    // DUES_DEMO_LOGIN=1 refuses to start on https, so the flag is tried beside OIDC settings on an http origin.
    const html = await render({ ...LIVE, APP_ORIGIN: "http://127.0.0.1:3000", DUES_DEMO_LOGIN: "1" });
    expect(html).toContain("Dues ex machina");
    expect(html).toContain("Sign in with Zitadel");
    expect(html).toContain('action="/auth/sign-in"');
    for (const word of ["Dexter", "Mickey", "Courage", "dexter", "mickey", "courage", "/auth/demo"]) expect(html).not.toContain(word);
  });

  it("signed out: next rides along to the sign-in", async () => {
    expect(await render(LIVE, { next: "/claims" })).toContain('name="next" value="/claims"');
  });

  it("demo: a picker of Dexter, Mickey and Courage, and no Zitadel button", async () => {
    const html = await render(DEMO);
    for (const name of ["Dexter", "Mickey", "Courage"]) expect(html).toContain(name);
    expect(html).toContain('action="/auth/demo"');
    expect(html).not.toContain("Sign in with Zitadel");
  });

  it("refused: the name and a placeholder line only", async () => {
    const html = await render(LIVE, { refused: "1" });
    expect(html).toContain("Dues ex machina");
    expect(html).toContain("TODO(design)");
    expect(html).not.toContain("Sign in with Zitadel");
    expect(html).not.toContain("<form");
  });
});

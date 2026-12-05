import { describe, expect, it } from "vitest";
import { authConfig } from "./config";

// Which sign-in the web process runs, from its environment. web refuses to start without one (scripts/start-web.ts).
const OIDC = { OIDC_ISSUER: "https://auth.example.org", OIDC_CLIENT_ID: "<CLIENT_ID>", OIDC_CLIENT_SECRET: "<CLIENT_SECRET>" };
const ORIGIN = { APP_ORIGIN: "https://dues.example.org" };

describe("authConfig", () => {
  it("OIDC settings and an app origin: Zitadel sign-in, Secure cookies", () => {
    expect(authConfig({ ...OIDC, ...ORIGIN })).toEqual({
      appOrigin: "https://dues.example.org",
      secure: true,
      oidc: { issuer: "https://auth.example.org", clientId: "<CLIENT_ID>", clientSecret: "<CLIENT_SECRET>" },
    });
  });

  it("no OIDC settings and DUES_DEMO_LOGIN=1: the demo login", () => {
    expect(authConfig({ DUES_DEMO_LOGIN: "1", APP_ORIGIN: "http://127.0.0.1:3000" })).toEqual({ appOrigin: "http://127.0.0.1:3000", secure: false, oidc: null });
  });

  it("OIDC settings win over DUES_DEMO_LOGIN=1: no demo where Zitadel is set", () => {
    expect(authConfig({ ...OIDC, APP_ORIGIN: "http://127.0.0.1:3000", DUES_DEMO_LOGIN: "1" }).oidc).not.toBeNull();
  });

  it("DUES_DEMO_LOGIN=1 on an https origin: refuses, so prod never falls back to the demo login", () => {
    expect(() => authConfig({ ...ORIGIN, DUES_DEMO_LOGIN: "1" })).toThrow(/DUES_DEMO_LOGIN=1.*http/);
    expect(() => authConfig({ ...OIDC, ...ORIGIN, DUES_DEMO_LOGIN: "1" })).toThrow(/DUES_DEMO_LOGIN=1.*http/);
  });

  it("neither OIDC settings nor DUES_DEMO_LOGIN=1: refuses", () => {
    expect(() => authConfig(ORIGIN)).toThrow(/OIDC_ISSUER.*DUES_DEMO_LOGIN=1/);
    expect(() => authConfig({ ...ORIGIN, DUES_DEMO_LOGIN: "true" })).toThrow(/DUES_DEMO_LOGIN=1/);
  });

  it("part of the OIDC settings: refuses, naming what is missing, even with DUES_DEMO_LOGIN=1", () => {
    expect(() => authConfig({ ...ORIGIN, OIDC_ISSUER: OIDC.OIDC_ISSUER, DUES_DEMO_LOGIN: "1" })).toThrow(/OIDC_CLIENT_ID, OIDC_CLIENT_SECRET/);
  });

  it("no app origin: refuses, since the redirect URI is never taken from the Host header", () => {
    expect(() => authConfig({ ...OIDC })).toThrow(/APP_ORIGIN/);
    expect(() => authConfig({ DUES_DEMO_LOGIN: "1" })).toThrow(/APP_ORIGIN/);
  });

  it("an app origin with a path is refused", () => {
    expect(() => authConfig({ ...OIDC, APP_ORIGIN: "https://dues.example.org/app" })).toThrow(/APP_ORIGIN/);
    expect(() => authConfig({ ...OIDC, APP_ORIGIN: "dues.example.org" })).toThrow(/APP_ORIGIN/);
  });

  it("a trailing slash on the app origin is dropped", () => {
    expect(authConfig({ ...OIDC, APP_ORIGIN: "https://dues.example.org/" }).appOrigin).toBe("https://dues.example.org");
  });
});

import { describe, expect, it } from "vitest";
import { authConfig } from "./config";

// Which sign-in the web process runs, from its environment. web refuses to start without one (scripts/start-web.ts).
const OIDC = { OIDC_ISSUER: "https://auth.example.org", OIDC_CLIENT_ID: "<CLIENT_ID>", OIDC_CLIENT_SECRET: "<CLIENT_SECRET>" };
const KEY = "0123456789abcdef".repeat(4); // 64 hex chars: 32 bytes
const ORIGIN = { APP_ORIGIN: "https://dues.example.org", SESSION_KEY: KEY };

describe("authConfig", () => {
  it("OIDC settings and an app origin: Zitadel sign-in, Secure cookies", () => {
    expect(authConfig({ ...OIDC, ...ORIGIN })).toEqual({
      appOrigin: "https://dues.example.org",
      secure: true,
      oidc: { issuer: "https://auth.example.org", clientId: "<CLIENT_ID>", clientSecret: "<CLIENT_SECRET>" },
      sessionKey: KEY,
    });
  });

  it("no OIDC settings and DUES_DEMO_LOGIN=1: the demo login", () => {
    expect(authConfig({ DUES_DEMO_LOGIN: "1", APP_ORIGIN: "http://127.0.0.1:3000", SESSION_KEY: KEY })).toEqual({ appOrigin: "http://127.0.0.1:3000", secure: false, oidc: null, sessionKey: KEY });
  });

  it("OIDC settings win over DUES_DEMO_LOGIN=1: no demo where Zitadel is set", () => {
    expect(authConfig({ ...OIDC, APP_ORIGIN: "http://127.0.0.1:3000", SESSION_KEY: KEY, DUES_DEMO_LOGIN: "1" }).oidc).not.toBeNull();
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
    expect(() => authConfig({ ...OIDC, SESSION_KEY: KEY })).toThrow(/APP_ORIGIN/);
    expect(() => authConfig({ DUES_DEMO_LOGIN: "1", SESSION_KEY: KEY })).toThrow(/APP_ORIGIN/);
  });

  it("an app origin with a path is refused", () => {
    expect(() => authConfig({ ...OIDC, ...ORIGIN, APP_ORIGIN: "https://dues.example.org/app" })).toThrow(/APP_ORIGIN/);
    expect(() => authConfig({ ...OIDC, ...ORIGIN, APP_ORIGIN: "dues.example.org" })).toThrow(/APP_ORIGIN/);
  });

  it("a trailing slash on the app origin is dropped", () => {
    expect(authConfig({ ...OIDC, ...ORIGIN, APP_ORIGIN: "https://dues.example.org/" }).appOrigin).toBe("https://dues.example.org");
  });

  it("SESSION_KEY keys the stored session hashes: refuses to start without at least 32 bytes of it", () => {
    expect(() => authConfig({ ...OIDC, APP_ORIGIN: ORIGIN.APP_ORIGIN })).toThrow(/SESSION_KEY/);
    for (const short of ["", "0123456789abcdef".repeat(4).slice(1), "A".repeat(42), "a-short-passphrase"])
      expect(() => authConfig({ ...OIDC, ...ORIGIN, SESSION_KEY: short }), short).toThrow(/SESSION_KEY/);
    for (const enough of [KEY, "Ab_-".repeat(11).slice(0, 43)]) expect(authConfig({ ...OIDC, ...ORIGIN, SESSION_KEY: enough }).sessionKey).toBe(enough);
  });

  it("an OIDC_ISSUER that is not https is refused where the app origin is https; an http dev origin may use one", () => {
    for (const issuer of ["http://auth.example.org", "auth.example.org"])
      expect(() => authConfig({ ...OIDC, ...ORIGIN, OIDC_ISSUER: issuer }), issuer).toThrow(/OIDC_ISSUER.*https/);
    expect(authConfig({ ...OIDC, ...ORIGIN, OIDC_ISSUER: "http://127.0.0.1:8080", APP_ORIGIN: "http://127.0.0.1:3000" }).oidc?.issuer).toBe("http://127.0.0.1:8080");
  });
});

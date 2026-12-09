// Which sign-in the web process runs (identity-access "Sign-in through Zitadel", "Demo login on dev").
// Read once at start (scripts/start-web.ts) so a missing setting stops web before it serves anything.

export type AuthConfig = {
  /** Where people reach Dues, e.g. https://dues.example.org. The redirect URI and every redirect are built on it, never on the Host header. */
  readonly appOrigin: string;
  /** Cookies are Secure when the app origin is https. */
  readonly secure: boolean;
  /** Zitadel's settings; null means the dev demo login. */
  readonly oidc: { readonly issuer: string; readonly clientId: string; readonly clientSecret: string } | null;
  /** Keys the HMAC of session tokens, so database access alone cannot plant a session (ADR 0010). web only. */
  readonly sessionKey: string;
};

const OIDC_VARS = ["OIDC_ISSUER", "OIDC_CLIENT_ID", "OIDC_CLIENT_SECRET"] as const;

export function authConfig(env: Readonly<Record<string, string | undefined>>): AuthConfig {
  const appOrigin = originOf(env.APP_ORIGIN);
  const sessionKey = sessionKeyOf(env.SESSION_KEY);
  const missing = OIDC_VARS.filter((name) => !env[name]);
  if (missing.length > 0 && missing.length < OIDC_VARS.length) throw new Error(`Sign-in: OIDC settings are incomplete; missing ${missing.join(", ")}`);
  if (env.DUES_DEMO_LOGIN === "1" && appOrigin.startsWith("https:")) throw new Error("Sign-in: DUES_DEMO_LOGIN=1 runs only on an http dev origin; remove it where APP_ORIGIN is https");
  if (missing.length === 0) {
    if (appOrigin.startsWith("https:") && !env.OIDC_ISSUER!.startsWith("https://")) throw new Error("Sign-in: OIDC_ISSUER must be https where APP_ORIGIN is https");
    return {
      appOrigin,
      secure: appOrigin.startsWith("https:"),
      oidc: { issuer: env.OIDC_ISSUER!, clientId: env.OIDC_CLIENT_ID!, clientSecret: env.OIDC_CLIENT_SECRET! },
      sessionKey,
    };
  }
  if (env.DUES_DEMO_LOGIN !== "1") throw new Error("Sign-in: set OIDC_ISSUER, OIDC_CLIENT_ID and OIDC_CLIENT_SECRET, or DUES_DEMO_LOGIN=1 for the dev demo login");
  return { appOrigin, secure: appOrigin.startsWith("https:"), oidc: null, sessionKey };
}

/** At least 32 bytes: 64+ hex characters, or 43+ base64/base64url characters (`openssl rand -hex 32`). */
function sessionKeyOf(value: string | undefined): string {
  const key = value ?? "";
  const bits = /^[0-9a-f]+$/i.test(key) ? key.length * 4 : /^[\w+/-]+=*$/.test(key) ? key.replace(/=+$/, "").length * 6 : 0;
  if (bits < 256) throw new Error("Sign-in: SESSION_KEY must hold at least 32 bytes, e.g. `openssl rand -hex 32` (64 hex characters)");
  return key;
}

function originOf(value: string | undefined): string {
  const fail = () => new Error("Sign-in: APP_ORIGIN must be the app's origin, e.g. https://dues.example.org");
  if (!value) throw fail();
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw fail();
  }
  if (!/^https?:$/.test(url.protocol) || url.origin !== value.replace(/\/$/, "")) throw fail();
  return url.origin;
}

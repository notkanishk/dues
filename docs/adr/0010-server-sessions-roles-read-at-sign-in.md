# Server-side sessions; roles read once at sign-in and trusted until the Zitadel token's lifetime

A sign-in through Zitadel (authorization code + PKCE + `client_secret_basic`) ends with Dues checking the ID token itself, with WebCrypto against the discovery JWKS, and reading the roles from the project roles claim only (`groups` and custom claims are ignored: an old Actions script puts every project's roles there). Only a `claimant` gets a session. The session lives in Postgres: the cookie carries a random token, the table only its HMAC-SHA256 under `SESSION_KEY`, the roles and the ID token's expiry. A request is authenticated by that row alone: there is no call to Zitadel per request, no refresh token, and no Zitadel token is stored. The session ends 7 days after last use, 30 days after sign-in, or when the Zitadel token's lifetime passes, whichever is first; then the person signs in again and Zitadel is asked afresh. Sign-out deletes the Dues session only.

So a role removed in Zitadel takes effect at the next sign-in, or at the latest when the token lifetime passes (12 hours by Zitadel's default). The spec's "Role removed" scenario says exactly that.

## Considered Options

- **Signed cookie holding the roles**: rejected; a session cannot be ended from the server, and a cookie that carries roles is one signing bug away from forged admin access.
- **Ask Zitadel per request (userinfo with a stored access token)**: rejected; it makes every page depend on Zitadel being up, costs a call per request, and means storing a bearer token.
- **Refresh tokens to extend the session past the token lifetime**: rejected for now; it means storing a long-lived Zitadel credential. Revisit if signing in every 12 hours annoys people.
- **RP-initiated logout (Zitadel end-session)**: not chosen; sign-out ending the Zitadel session would also sign people out of every other app on the same Zitadel. "Sign in" may therefore re-enter silently while the Zitadel session lasts.
- **A library for OIDC**: not chosen; the check is a few lines on WebCrypto and the project adds no dependency for it.

## Consequences

- `authenticate` reads the session to check it and writes its last use only once the recorded one is over an hour old, so idle time is counted to the hour. Expired rows stay until a prune job exists.
- A role change in Zitadel is not seen until the next sign-in or the token lifetime; shortening the token lifetime in Zitadel shortens that delay.
- The session hashes are keyed by `SESSION_KEY`, held by web alone (`/opt/dues/web.env`), so database write access alone (the worker loads `DATABASE_URL`) cannot plant a session; web refuses to start without 32 bytes of key. Rotating the key signs everyone out; the switch from plain SHA-256 signed out every existing session once.
- Discovery and the JWKS are kept in memory for 5 minutes, and the JWKS is read again once when an ID token names a kid it lacks, so a key rotation in Zitadel is picked up at the next sign-in. Each call to Zitadel times out after 5 seconds.
- The dev demo login makes sessions of its own source; they are refused wherever OIDC settings exist, and web refuses to start with neither.

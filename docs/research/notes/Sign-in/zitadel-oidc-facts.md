# Zitadel OIDC sign-in: facts for the Dues builder

Scope: facts only, no recommendations beyond the general lessons in Part B. Placeholders used throughout: `auth.example.org` (Zitadel issuer), `dues.example.org` (app), `<PROJECT_ID>`, `<CLIENT_ID>`. Example people are fictional.

## Source key

Citations use these short names.

| Short name | What it is | Version read |
|---|---|---|
| `ZSRC` | https://github.com/zitadel/zitadel, cloned and read | commit `a97bb4d` (main, dated 2026-12-04) |
| `ZDOC` | Zitadel docs, either the live page (`zitadel.com/docs/...`) or the docs source inside `ZSRC` under `apps/docs/content/...` | same commit for source; live pages fetched 2026-12-06 |
| `OIDCLIB` | https://github.com/zitadel/oidc (the OP library Zitadel embeds) | tag `v3.47.5`, the version pinned in `ZSRC` `go.mod:104` |

Paths below are relative to the repo named. Where a doc page and the source disagree, the source is reported and the disagreement is called out.

---

# Part A. Zitadel

## A1. Roles claims

### Two claim names

Both are defined as constants:

- `urn:zitadel:iam:org:project:roles` (`ClaimProjectRoles`), `ZSRC internal/api/oidc/client.go:26`
- `urn:zitadel:iam:org:project:%s:roles` (`ClaimProjectRolesFormat`, `%s` is the project ID), `ZSRC internal/api/oidc/client.go:27`

`ZDOC` reserved-claims table lists both (https://zitadel.com/docs/apis/openidoauth/claims). The claims matrix on that page lists only the generic one, with these assertion rules: userinfo "when requested", ID token "when requested or configured", access token "when JWT and requested or configured".

### Exact JSON shape

Code type: `type projectRoles map[string]map[string]string`, with the comment "key of the first map is the role key, key of the second map is the org id, value the org domain" (`ZSRC internal/api/oidc/client.go:145-150`).

So it is a JSON **object**: `roleKey -> { orgId: orgPrimaryDomain }`.

```json
{
  "urn:zitadel:iam:org:project:roles": {
    "treasurer": { "<ORG_ID>": "org.auth.example.org" }
  },
  "urn:zitadel:iam:org:project:<PROJECT_ID>:roles": {
    "treasurer": { "<ORG_ID>": "org.auth.example.org" }
  }
}
```

The retrieve-roles guide shows the same object shape for the project-specific claim (https://zitadel.com/docs/guides/integrate/retrieve-user-roles). Note: the reserved-claims table on the claims page renders the generic claim as an **array** wrapping the object (`[ {"user": {...}} ]`). The source builds a map, not an array. Trust the source.

Role claims are only present when the user has an active grant. The userinfo SQL selects grants with `state = 1` (`ZSRC internal/query/userinfo_by_id.sql:42,74`).

### Which scopes request them

Scope constants, `ZSRC internal/api/oidc/client.go:24-25`, `ZSRC internal/domain/request.go:9-12`:

| Scope | Effect (source) |
|---|---|
| `urn:zitadel:iam:org:project:role:<roleKey>` | Request only that role. Collected as `requestedRoles` (`ZSRC internal/api/oidc/userinfo.go:140-146`). Also accepted at auth time (`client_converter.go:32`). |
| `urn:zitadel:iam:org:projects:roles` | Ask for roles of every project named in `...:project:id:<id>:aud` scopes. Produces per-project `...:project:<id>:roles` claims (`userinfo.go:133-153`; scope allowed at `client_converter.go:271`). Doc: https://zitadel.com/docs/apis/openidoauth/scopes |
| `urn:zitadel:iam:org:project:id:<PROJECT_ID>:aud` | Adds that project ID to the token `aud` and puts that project into the role audience (`ZSRC internal/domain/token.go:10-22`, `userinfo.go:149-151`). |
| `urn:zitadel:iam:org:project:id:zitadel:aud` | Same, for the Zitadel system project. |

### What emits which claim

`setUserInfoRoleClaims` (`ZSRC internal/api/oidc/userinfo.go:285-294`):

1. If the user has roles in the app's own project (`requestProjectID`), it sets the **generic** `urn:zitadel:iam:org:project:roles` to that project's roles.
2. For every project in the result it also sets `urn:zitadel:iam:org:project:<id>:roles`.

So when roles are asserted, an app's own project appears under **both** claim names. The generic one only exists if the user has a grant in the app's own project (the `requestProjectID` is set only when `grant.ProjectID == projectID`, `client.go:113-139`).

### Gates: what turns assertion on

Assertion happens in `assertRoles` (`userinfo.go:212-220`):

```
if !assertion { return }                       // per-token-type app flag, or true for userinfo
if (projectID != "" && len(requestedRoles) > 0) || len(roleAudience) > 0 { set role claims }
```

- `assertion` is `AccessTokenRoleAssertion` for the access token (`token.go:44`), `IDTokenRoleAssertion` for the ID token (`token.go:54`). These are the app settings "Add user roles to the access token" and "User roles inside ID Token" (names as seen in a live Console; `ZDOC` guide names them "User Roles Inside ID Token").
- `roleAudience` is non-empty when the project's `project_role_assertion` is true ("Assert Roles on Authentication"), or a role scope or `...:aud` scope was sent (`prepareRoles`, `userinfo.go:140-163`, comment at 154-157).
- When the project setting is on and no role scope was sent, Zitadel appends `urn:zitadel:iam:org:project:role:<key>` for every role of the project to the scopes at authorize time (`ZSRC internal/api/oidc/auth_request.go:576-596`).
- If the app flag is off, role scopes are stripped from that token type (`client_converter.go:93-110`).

Answer to "project setting on AND app 'User roles inside ID Token' on": the ID token carries the roles, both claim names (generic for the app's own project, plus `<PROJECT_ID>`-specific), with no extra scope needed. Both flags are needed together for an ID token with no explicit scope. Project setting off + app flag on + no role scope: no role claims (`roleAudience` empty).

### Access token (JWT type)

`createJWT` calls `getUserInfo(ctx, assertRoles=AccessTokenRoleAssertion, ...)` then copies `userInfo.Claims` into the JWT (`ZSRC internal/api/oidc/token.go:119-146`). So the access-token claim names and shapes are identical to the above. This only applies when the app's access token type is JWT (`token.go:43`, `client_converter.go:119,154`). An opaque (bearer) token carries no claims.

### Userinfo

`UserInfo` handler: reads the app's project ID and its **project** `project_role_assertion` (`ZSRC internal/query/userinfo_client_by_id.sql`, `userinfo.go:47-63`) and calls the shared builder with `roleAssertion = true`. So userinfo returns role claims when either the project setting is on, or role/aud scopes are in the access token's scope. The app flags do not gate userinfo. `ZDOC` agrees: "Assert Roles on Authentication ... roles are returned from the userinfo endpoint" (https://zitadel.com/docs/guides/integrate/retrieve-user-roles).

### Profile claims are NOT in the ID token by default

"User Info inside ID Token" (`id_token_userinfo_assertion`) must be on for `profile`, `email`, `phone`, `address` claims to appear in the ID token. Otherwise fetch them from userinfo with the access token. Source: `ZDOC apps/docs/content/apis/openidoauth/endpoints.mdx:63-66`.

## A2. `aud` of ID token and access token

- Default audience is built at authorize time by `audienceFromProjectID(project.ID)`: the **client IDs of every app in the app's project, plus the project ID** (`ZSRC internal/api/oidc/auth_request.go:99,163-174`: `return append(appIDs, projectID), nil`). Then `...:aud` scopes add more project IDs (`auth_request.go:100`).
- ID token: `oidc.NewIDTokenClaims(..., audience, ..., clientID, ...)` appends the client ID if missing (`ZSRC internal/api/oidc/token.go:90-93`; `OIDCLIB pkg/oidc/token.go:181-182,340-347`).
- JWT access token: `aud` is `session.Audience`, the same list (`ZSRC internal/api/oidc/token.go:133-141`).
- `ZDOC` claims page: aud is "by default all client id's and the project id". Scopes page: the `...:aud` scope adds the requested project ID (https://zitadel.com/docs/apis/openidoauth/claims, https://zitadel.com/docs/apis/openidoauth/scopes).

Consequence for a web app: `aud` is an array containing `<CLIENT_ID>` and the app's own `<PROJECT_ID>` already (also any sibling app client IDs in the same project). To get a *different* project ID into `aud`, send `urn:zitadel:iam:org:project:id:<OTHER_PROJECT_ID>:aud`. Verifiers should check that `aud` **contains** `<CLIENT_ID>`, not that it equals it (it is a list).

## A3. Token endpoint: confidential client, `client_secret_basic`, plus PKCE

Accepted and both are checked, independently.

1. Client auth. Basic header credentials override form `client_id`/`client_secret` (`OIDCLIB pkg/op/server_http.go:175-196`, "Basic auth takes precedence"). Zitadel then verifies the secret for auth method type Basic or Post (`ZSRC internal/api/oidc/client.go:214-218`, `verifyClientSecret` at 237-257).
2. PKCE. In `codeExchangeComplianceChecker`: `if authReq.CodeChallenge != nil || client.AuthMethod() == oidc.AuthMethodNone { op.AuthorizeCodeChallenge(req.CodeVerifier, ...) }` (`ZSRC internal/api/oidc/token_code.go:137-142`). So PKCE is validated **whenever the authorize request carried a `code_challenge`**, regardless of the client auth method. A confidential client that sends `code_challenge` at authorize and `code_verifier` at token is validated on both.
3. `AuthorizeCodeChallenge` outcomes (`OIDCLIB pkg/op/token_request.go:134-150`):
   - challenge absent but `code_verifier` sent: `invalid_request` "code_verifier unexpectedly provided"
   - challenge present, verifier empty: `invalid_request` "code_verifier required"
   - verifier does not hash to challenge: `invalid_grant` "invalid code_verifier"
4. A public client (`none`) must use PKCE; secret-bearing clients may. `ZDOC` endpoints page lists "none (PKCE)" as a separate token auth method tab (`apps/docs/content/apis/openidoauth/endpoints.mdx:74,215-222`).
5. The same compliance checker also enforces `client_id` equals the authorize request's client ID and `redirect_uri` equals the authorize request's (`token_code.go:134-136,143-145`, errors `invalid_client` / `invalid_grant`).

The docs do not state the Basic + PKCE combination in one sentence. This is derived from source (see Gaps).

## A4. Token endpoint errors

HTTP mapping: `invalid_client` returns 401, `server_error` returns 500, everything else 400 (`OIDCLIB pkg/op/error.go:69-76`). Body is the JSON OAuth error.

| Case | Error | Description | Source |
|---|---|---|---|
| Wrong client secret | `invalid_client` (401) | `invalid secret` | `ZSRC internal/api/oidc/client.go:253-254` |
| Empty secret on a Basic/Post app | `invalid_client` | `empty client secret` | `client.go:247-248` |
| Malformed Basic header encoding | `invalid_client` | `invalid basic auth header` | `OIDCLIB pkg/op/server_http.go:186-193` |
| Code does not decrypt (invalid, mangled, already-garbled) | `invalid_request` (400) | `Errors.User.Code.Invalid` (untranslated i18n key) | `ZSRC internal/api/oidc/token_code.go:30-33`, mapped by `oidcError` at `error.go:21-51` (zitadel `InvalidArgument` becomes `invalid_request` with the message as description) |
| Wrong PKCE verifier | `invalid_grant` | `invalid code_verifier` | A3 |
| redirect_uri differs | `invalid_grant` | `redirect_uri does not correspond` | `token_code.go:143-145` |

This matches the two cases observed in testing. Client authentication runs before the code is decrypted, so a wrong secret with a bad code yields `invalid_client`. For used/expired codes, the source path returns zitadel command errors, which `oidcError` also maps to `invalid_request` when the HTTP status is below 500 (`error.go:43-50`). That specific path was not traced to a message (see Gaps).

## A5. Userinfo endpoint behaviour

Endpoint: `/oidc/v1/userinfo` (`ZSRC cmd/defaults.yaml:720-721`). Send the user's access token as a Bearer header (`ZDOC endpoints.mdx:532-545`).

- Roles: returned as in A1 when role assertion applies (project setting on, or role/aud scopes present in the access token's scope). Not gated by the app flags (`userinfo.go:47-63`).
- Re-check ability: roles are read from the database on every call (`userinfo.go` comment: "User information is only retrieved once from the database. However, each time, role claims are asserted", lines 77-78; the once-per-closure caching is per token issuance, not across requests; `GetOIDCUserInfo` runs a SQL query, `internal/query/userinfo.go:58-82`). So removing a grant removes the role claim from the next userinfo response, **without** failing the call (grants join is `state = 1`, `userinfo_by_id.sql:42,74`).
- Deactivated user: the userinfo SQL has `where u.id = $1 and u.state = 1 -- only allow active users in active organizations` (`ZSRC internal/query/userinfo_by_id.sql:5-6`). No row gives `NotFound`, which the handler turns into HTTP 401 `access_denied` "no active user" (`userinfo.go:64-68`). Also covers a deactivated org.
- Invalid or expired access token: HTTP 401 `access_denied` "access token invalid" (`userinfo.go:38-41`). For opaque v2 tokens the check also rejects tokens whose session was terminated (`ZSRC internal/query/access_token.go:110-129`, `checkSessionNotTerminatedAfter`).
- Net: a failed grant is a silent role-claim change, a deactivated user is a 401. Per-request re-check via userinfo costs one HTTP call per check.
- Access token default lifetime: 12 hours for access and ID tokens (`ZSRC cmd/defaults.yaml:703-704`, instance default `1390-1391`). It is an instance setting overridable in Console ("OIDC token lifetimes", linked from `ZDOC webkeys.mdx` as `/guides/manage/console/default-settings#oidc-token-lifetimes-and-expiration`). Refresh token idle 720h, absolute 2160h (`defaults.yaml:706-709`).

## A6. RP-initiated logout

- Path: `/oidc/v1/end_session` (`ZSRC cmd/defaults.yaml:724-725`, `internal/api/oidc/server.go:60`). Open it in the user's browser (top-level navigation), not with fetch (`ZDOC endpoints.mdx:621-627`).
- Parameters (`OIDCLIB pkg/oidc/session.go:5-12`; table at `ZDOC endpoints.mdx:629-636`): `id_token_hint`, `client_id`, `post_logout_redirect_uri`, `state`, `logout_hint` (login UI v2 only), `ui_locales`.
- Validation (`OIDCLIB pkg/op/session.go:70-112`, v3.47.5):
  1. `id_token_hint` is verified if sent; an **expired** hint is tolerated, any other failure is `invalid_request` "id_token_hint invalid".
  2. If both `client_id` and the hint are sent, `client_id` must equal the hint's `azp` ("client_id does not match azp of id_token_hint").
  3. `post_logout_redirect_uri` is honoured **only** when a client is resolved (via the hint's `azp` or `client_id`). It must exactly equal one registered post-logout URI (`ValidateEndSessionPostLogoutRedirectURI`, `session.go:114-146`; loopback port flexibility for native apps only; optional glob list). Otherwise `invalid_request` "post_logout_redirect_uri invalid".
  4. With neither hint nor `client_id`, `post_logout_redirect_uri` is ignored (`ZDOC endpoints.mdx:638-641`).
  5. `state` is appended as a query parameter to the final redirect (`session.go:104-110`).
- The registered post-logout URIs are an app setting in Console ("Post Logout URIs"). Not registered means the request fails.
- Session termination without `id_token_hint` and without login v2: terminates all sessions of the user agent cookie (`ZSRC internal/api/oidc/auth_request.go:276-340`).

## A7. Discovery, signing algorithm, JWKS

- Discovery: `https://auth.example.org/.well-known/openid-configuration` (`OIDCLIB pkg/oidc/discovery.go:7`). Fields set by Zitadel (`ZSRC internal/api/oidc/server.go:183-217`): `issuer`, `authorization_endpoint`, `token_endpoint`, `introspection_endpoint`, `userinfo_endpoint`, `revocation_endpoint`, `end_session_endpoint`, `jwks_uri`, `device_authorization_endpoint`, `id_token_signing_alg_values_supported`, and others.
- Default endpoint paths (`ZSRC cmd/defaults.yaml:714-729`): `/oauth/v2/authorize`, `/oauth/v2/token`, `/oauth/v2/introspect`, `/oidc/v1/userinfo`, `/oauth/v2/revoke`, `/oidc/v1/end_session`, `/oauth/v2/keys`, `/oauth/v2/device_authorization`. Prefer reading them from discovery rather than hard-coding. The `issuer` string must match the `iss` claim exactly.
- Signing algorithm: new instances get an **RSA 2048 + SHA-256 (RS256)** web key (`ZSRC cmd/defaults.yaml:1374-1379`: `Type: "rsa"`, `RSABits: "2048"`, `RSAHasher: "sha256"`). `ZDOC` states RS256 is the default (`apps/docs/content/guides/integrate/login/oidc/webkeys.mdx:50-51`). The server can also advertise/sign with EdDSA, RS384, RS512, ES256, ES384 (`ZSRC internal/api/oidc/key.go:23-31`) if an instance admin created other keys. A verifier should read `id_token_signing_alg_values_supported` and the token header `alg` and `kid`, not assume RS256.
- JWKS caching: `Cache-Control: max-age=<N>, must-revalidate` where the default is 5 minutes (`ZSRC cmd/defaults.yaml:711-712`, `internal/api/oidc/key.go:288-292`). 0 yields no-store.
- Rotation: only one active signing key at a time. Activating a new key deactivates the previous one, but the deactivated key's **public key stays in JWKS** until the key is deleted, so tokens signed before rotation still verify (`ZDOC webkeys.mdx:84-92,196-214`). Docs advise delaying activation by at least the cache max-age so clients refresh. Practical rule for the app: cache JWKS, and on an unknown `kid` re-fetch once (rate-limited) before failing.

## A8. Actions v1 "complement token" and custom claims (`groups`)

- Flow type "Complement Token" (`FlowTypeCustomiseToken`) has two triggers: Pre Userinfo creation (ID 4) and Pre access token creation (ID 5) (`ZSRC internal/domain/flow.go:59-65`).
- Pre Userinfo creation runs for the **ID token, userinfo response and introspection response**. Pre access token creation runs only for **JWT** access tokens (`ZDOC` https://zitadel.com/docs/apis/actions/complement-token; source: `userinfo.go:314-345` for the userinfo trigger, `token.go:123` for the access-token trigger).
- Actions script API: `api.v1.claims.setClaim(key, value)` (sets a custom claim only if the key is not already present; keys starting with `urn:zitadel:iam` are **ignored**, enforced by `appendOrLogClaim`, `ZSRC internal/api/oidc/userinfo.go:481-491`), plus `appendLogIntoClaims`. A key clash adds a log line instead of overwriting.
- Consequence: arbitrary unprefixed claims such as `groups` may appear in the ID token, userinfo and JWT access token. They cannot overwrite the standard claims or the `urn:zitadel:iam:...` role claims.
- Related built-in: scope `groups` (`ScopeUserGroups`, claim `groups`) and `urn:zitadel:iam:user:groups` (`ZSRC internal/api/oidc/client.go:35-38`, `userinfo.go:195-198`) emit user-group data from Zitadel itself.
- For the app: authorization decisions should read only the `urn:zitadel:iam:org:project:roles` (or `<PROJECT_ID>`-specific) claim, and ignore `groups` or any other custom claim added by an Action, since those are operator-scripted and may differ per environment.

---

# Part B. General lessons for the Dues builder

Lessons from reviewing other OIDC web apps, stated generally:

- Derive the app origin and the redirect URI from env (`APP_ORIGIN`), never from `Host` or `X-Forwarded-*`.
- Sign or server-store anything that carries roles, and check it the same way everywhere it is read.
- Parse and verify a token once; never decode a JWT payload without checking its signature.
- Validate the ID token (signature against the discovery JWKS, `iss`, `aud` contains `<CLIENT_ID>`, `azp`, `exp`, `iat`) and send and check a `nonce`, if claims are trusted from it (A2, A7).
- Validate a return path by parsing it against the app origin, refuse backslashes and control characters, and check it again at every hop, the callback included.
- Origin-check every state-changing POST (demo login, sign-out); `SameSite=Lax` alone is not enough.
- Gate by an explicit list of public paths; never treat "the path contains a dot" as a static asset.
- Mark authenticated responses `Cache-Control: private, no-store`.
- Make the demo login an explicit flag and refuse to start in production without OIDC settings; never fall back to it silently because a setting is missing.
- Check required settings at startup, not on each request.
- Compare `state` in constant time; keep the flow cookie short-lived, `HttpOnly` and single-use.
- Keep bearer tokens out of cookies; store only what the session needs.
- Local-only sign-out leaves the Zitadel SSO session alive, so "Sign in" may re-enter silently (A6).
- Demo people are fictional and never reach a live page's HTML or RSC payload.

---

# Gaps

Items not confirmed from a primary source:

1. Basic auth + PKCE on one request: no doc sentence states it. Conclusion rests on `ZSRC internal/api/oidc/token_code.go:137-142` and `OIDCLIB pkg/op/token_request.go:134-150`. A live test against a real instance would settle it.
2. Zitadel `go.mod` pins `OIDCLIB v3.47.5`; the live Zitadel build you deploy may be a different release than `ZSRC` main `a97bb4d`. Behaviour was read at those pins, not on your running instance. Check the release notes of the deployed version for changes to the cited files.
3. The `ZDOC` claims page shows the role claim as an array of objects; source and the retrieve-roles guide show an object. Source was trusted; not tested against a live token.
4. Exact `invalid_request` message for a code that is syntactically valid but already used or expired was not traced (A4). Only the "cannot decrypt" path (`Errors.User.Code.Invalid`) is confirmed. The observed message matches that path.
5. Console label names ("Add user roles to the access token", "User roles inside ID Token", "User Info inside ID Token", "Post Logout URIs", "Assert Roles on Authentication") are taken from a live Console setup and the `ZDOC` retrieve-roles guide; the corresponding API field names (`idTokenRoleAssertion`, `accessTokenRoleAssertion`, `idTokenUserinfoAssertion`, `projectRoleAssertion`) were confirmed in source but not the exact current Console wording.
5b. Whether the "Return user roles during authentication" project setting is the same field as `ProjectRoleAssertion` was inferred from the code path (`auth_request.go:582`, `userinfo_client_by_id.sql`); the label wording in the task brief was not found verbatim.
6. The web-keys live docs URL `/docs/guides/integrate/token-extension/web-keys` returned 404; the docs source file inside `ZSRC` was used instead.
7. Access token lifetime: 12 h is the shipped default; an instance may override it in Console, and no per-app override was verified.

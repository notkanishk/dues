# Deploying Dues

Two hosts, dev and prod, each a Debian Docker LXC. Each runs the same stack from [`compose.yaml`](compose.yaml): web and worker from one image (Debian slim, with the Claude Code CLI that reads bills), Postgres 19, Gotenberg. Only web's port 3000 is published; the internal proxy serves it as `dues.example.org`. Real host names and addresses live in `private/DEPLOY.local.md`, never here.

Host hardening: see `deploy/host/bootstrap.sh`.

## Preparing a host (once)

1. Write `/etc/dues/host.env` (see the header of [`host/bootstrap.sh`](host/bootstrap.sh) for every key), with `REPO_URL=https://github.com/<owner>/<repo>.git`, the only source `dues-deploy` builds.
2. As root on the host: `bash bootstrap.sh`. It prepares the host and installs `/usr/local/sbin/dues-deploy`, the one root command CI may run.
3. Register the GitHub runner with [`host/runner.sh`](host/runner.sh). The registration token goes on stdin (usage is in the script). The runner gets the label `dues-dev` or `dues-prod`.
4. Write `/opt/dues/.env` (mode 0600, root-owned) with a fresh password per host:

   ```
   POSTGRES_USER=dues
   POSTGRES_PASSWORD=<long random>
   POSTGRES_DB=dues
   DATABASE_URL=postgres://dues:<same password>@postgres:5432/dues
   APP_ORIGIN=https://dues.example.org
   ```

   The two passwords must match. Compose cannot share one value between them, because `dues-deploy` passes `--env-file .image.env`, so `.env` is never used for substitution. `APP_ORIGIN` is where people reach this host's Dues (dev: `http://<dev host>:3000`); the sign-in redirect URI is `<APP_ORIGIN>/auth/callback`. On dev only, add `DUES_DEMO_LOGIN=1` (below); web refuses to start with it where `APP_ORIGIN` is https.
4a. Sign-in settings (below). web refuses to start until a host has either the Zitadel client or the demo login, and a session key.

5. Check: `sudo -n /usr/local/sbin/dues-deploy --check` as `runner` prints `ok: <host> <env>`.
6. After the first deploy, sign the bill reader in to Claude (below).

`compose.yaml` is not copied by hand: each deploy installs the one from the commit it deploys.

## Sign-in settings

- **Both hosts: the session key.** Write `/opt/dues/web.env`, one per host, as root:

  ```
  umask 077; printf 'SESSION_KEY=%s\n' "$(openssl rand -hex 32)" > /opt/dues/web.env
  ```

  Only web loads it, and web refuses to start without a `SESSION_KEY` of at least 32 bytes (64 hex characters). It keys the HMAC under which session tokens are stored, so the worker, or anyone who can write to Postgres, cannot plant a session. Never put it in `.env`, which every service loads. Rotating it (write a new one, recreate web) signs everyone out: every stored session stops matching. Switching from the earlier plain SHA-256 hashes does the same once.
- **Prod: Zitadel.** Write `/opt/dues/oidc.env` (mode 0600, root-owned). Only web loads it:

  ```
  OIDC_ISSUER=https://auth.example.org
  OIDC_CLIENT_ID=<client id>
  OIDC_CLIENT_SECRET=<client secret>
  ```

  In Zitadel (each change one at a time, with the maintainer's OK and a config backup first): a project "Dues" with the roles `claimant` and `admin` and "Assert Roles on Authentication" on; in it a web app (authorization code, client secret sent as Basic auth, PKCE) with the redirect URI `https://dues.example.org/auth/callback`, "User roles inside ID Token" on and "User Info inside ID Token" on. Dues reads roles and the name and email from the ID token only. Grant `claimant` (and `admin`) to people in the Zitadel console. No post-logout URI is needed: Sign out ends only the Dues session.
- **Dev: the demo login.** No `oidc.env`, and `DUES_DEMO_LOGIN=1` in `.env`. Demo only on an http dev origin: web refuses to start with `DUES_DEMO_LOGIN=1` where `APP_ORIGIN` is https, so prod can never fall back to it. The login then offers three fictional people: Dexter (claimant), Mickey (claimant and admin), Courage (no role, refused). Wherever OIDC settings exist the demo login is off and its sessions are refused.

## Push reminders (optional)

Web Push needs a VAPID key pair per host, in `/opt/dues/.env` (web and worker both read it), by key name: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (a `mailto:` address for the push services). Make the pair once, as root in `/opt/dues`, appending it to `.env` without showing it: `docker compose --env-file .image.env exec -T web bun -e 'const k=await crypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-256"},true,["sign"]);console.log("VAPID_PUBLIC_KEY="+Buffer.from(await crypto.subtle.exportKey("raw",k.publicKey)).toString("base64url")+"\nVAPID_PRIVATE_KEY="+(await crypto.subtle.exportKey("jwk",k.privateKey)).d)' >> .env`, then add `VAPID_SUBJECT=` and redeploy. Without all three, push is off: Settings shows no Reminders and nothing else changes. Changing the pair turns reminders off on every device until each turns them on again. Browsers allow push only on https (and localhost).

## Signing the bill reader in to Claude

The worker reads every bill with the Claude Code CLI (ADR 0006), model Claude Opus 5.5, signed in to a Claude account kept for Dues alone, not anyone's own. Two root commands on the host, installed by `bootstrap.sh`:

- **`dues-claude-login`** signs the reader in, or switches it to another account or key. It asks:
  - **a) a Claude account.** It runs `claude setup-token` in a throwaway container of the reader's image. Open the link it prints in any browser signed in to the Dues Claude account, approve, and paste the code back into the terminal. It prints a token: copy it, and paste it at the hidden prompt `Paste the token it printed (hidden):`. The terminal's screen and scrollback are cleared after, but that clear does not reach a tmux or screen scrollback, an SSH client's session log, or a clipboard manager's history: clear those yourself, or run the login outside them.
  - **b) a Console API key.** Paste it at the hidden prompt.

  It writes exactly one line to `/opt/dues/reader.env` (root, 0600), `CLAUDE_CODE_OAUTH_TOKEN=<token>` or `ANTHROPIC_API_KEY=<key>`, replacing whatever was there, and removes either variable from `/opt/dues/.env` if an older setup left it there. It then recreates the worker and runs `dues-claude-status`. Running it again switches accounts or kinds of credential. The secret is never shown, logged, passed as an argument or kept in shell history.
- **`dues-claude-status`** prints which kind of credential is set (never its value), the CLI version, and whether a one-line test call (`Reply with OK`) succeeds. It exits non-zero if the test call fails, for example after the token has expired: run `dues-claude-login` again.

Only the worker holds the credential: only it loads `reader.env` (`.env`, which every service loads, never holds it), and the reader hands it to the CLI and to nothing else. The worker needs to reach `api.anthropic.com`, `claude.ai` and `platform.claude.com`.

The worker runs the CLI on untrusted bills, so `compose.yaml` confines it: no Linux capabilities, `no-new-privileges`, an init process that reaps what the CLI leaves, 1 GiB of memory and 256 tasks, and a read-only root filesystem. Its only writable places are two tmpfs mounts: `/tmp` (the heartbeat file; `noexec`) and `/run/dues-reader` (also `noexec`), where each read gets its own bill and config dirs. The CLI may read only its bill's dir: `Read(./**)` is allowed, `/proc`, `/app`, `/etc`, `/root`, `/home`, `/var` and `/tmp` are denied, and any denied read discards the reading as suspicious.

Anthropic's terms ask services that act for other people to use a Console API key; the owner chose the subscription token knowing this (3 Dec 2026), and switching is one `dues-claude-login`.

## Sending a document to Dues again

paperless calls Dues when a document is added, and, once its Dues workflow has the second trigger below, when one is updated. A document Dues could not take shows on an admin's Everyone view as "Couldn't take in Paperless document #N", with what fixes it. Once that is fixed (its owner set in Paperless, Paperless back up, and so on), send it again, as root in `/opt/dues`:

```
docker compose --env-file .image.env exec worker bun intake-resend.js <N>
```

It sends only a document Dues has a note on and has not taken since, and never doubles a job already waiting for it; it says which, and exits 0 only when it sent. The worker then takes the document in as a new one.

An admin can do the same from the item on the Everyone view: "Send again" asks first, then sends through the same function, refused alike.

### The Paperless workflow change for "document updated" (owner P4, 22 Dec 2026)

One change, in Paperless, by whoever runs it (a Paperless admin), once this build is on prod. Back up the workflow first (Workflows → the Dues workflow → note its triggers, action and body, or export it).

1. Workflows → open the existing Dues workflow (the one whose Webhook action posts to `https://<APP_HOST>/api/paperless/webhook` with the `x-dues-webhook-secret` header).
2. Add a trigger: **Document Updated**, with the same filters as its Document Added trigger (none, if it has none). Change nothing else: not the action, the URL, the header or the body.
3. Save. To check it: change the owner of a document Dues could not take (its admin item names it); within a minute the item is gone and the document is in Dues.

Paperless sends both triggers the same body (`doc_url`), so Dues cannot tell an add from an update and does not need to:

- a document Dues has not taken (no owner, say) is taken again exactly as `intake-resend` would take it, so a fix made in Paperless is picked up by itself; `intake-resend` stays as the backup;
- a document Dues has taken whose file is unchanged changes nothing: Dues' own write-back of tags and fields fires "updated" too, and that call reads nothing and queues nothing, so there is no loop;
- adding a new version of a document's file fires "updated" on the document (Paperless runs no workflow for the version itself).

To undo it, remove the Document Updated trigger; Dues then hears of documents only when they are added, as before.

A document whose job failed past its retries ("Dues hit an error taking it in") keeps its error for 60 days: `docker compose --env-file .image.env exec worker bun intake-resend.js <N> why` prints it and sends nothing. The error can hold values read from the bill, so it stays in the database and this terminal: the worker's log names only the document and the error's kind (`document <N> failed past its retries … Error kind: …`).

## How a deploy runs

A push to `main` (or a manual run of the `deploy` workflow) does this:

1. `test` runs the `ci` workflow, which also builds the Dockerfile. Nothing deploys unless it passes.
2. `dev` (runner `dues-dev`, environment `dev`, `main` only, manual runs included) runs `sudo -n /usr/local/sbin/dues-deploy <commit>`, with the run's full 40-character commit id.
3. `prod` (runner `dues-prod`, environment `prod`) does the same with the same commit as soon as dev succeeds. No one approves it: the gates are CI, a healthy dev, and prod's own health check below. `main` is protected so that only commits whose `test` check passed land on it.

`dues-deploy`, as root in `/opt/dues`:

1. fetches every branch of `REPO_URL` and refuses a commit from anywhere else: prod (`DEPLOY_FROM=main`) takes only commits on `main`, dev (`DEPLOY_FROM=branches`) a commit on any branch;
2. builds `dues:<first 12 characters of the commit>` from that commit's `Dockerfile` (skipped if that build is still on the host);
3. installs that commit's `deploy/compose.yaml` as `/opt/dues/compose.yaml`, writes `DUES_IMAGE=dues:<short>` to `.image.env`, and pulls the stock images;
4. takes the pre-deploy database copy (below);
5. runs `docker compose up -d --remove-orphans --wait`, then asks `/api/health` on the host for a 200 (up to 30 seconds). If either fails, it switches straight back to the build that was running before (schema changes are additive, so that build runs on the new schema), checks its health, and fails the job. The logs of web and worker are in the job output.

The build and pulls happen while the old stack still serves, so a failure there stops nothing. On start, web applies the Drizzle migrations and then serves. The worker starts once web is healthy.

Postgres data lives in the named volume `dues_pgdata`. A redeploy never touches it; `docker compose down -v` would delete it.

Admin commands on the host run as root in `/opt/dues` and need the image file, for example `docker compose --env-file .image.env ps` or `docker compose --env-file .image.env logs web`.

## Trying a branch on dev

Every change is checked live on dev before it merges. Dev holds fictional data only.

1. Push the branch.
2. `gh workflow run deploy-dev.yml --ref <branch>`. It runs the `ci` tests, then deploys the branch's head commit to dev only, with the same health check and rollback as a `main` deploy. It waits for any running deploy to finish first.
3. `gh run watch` (pick the `deploy-dev` run).
4. Test it on dev at `http://<dev host>:3000`: `/api/health` returns 200, and on the host, as root in `/opt/dues`, `docker compose --env-file .image.env logs web worker` shows no errors.
5. After a new push to the branch, run step 2 again.
6. Merge to `main` only when dev is clean. The push to `main` then deploys dev and prod by itself.

## Rolling back

Deploy an older commit of `main`.

- From GitHub: re-run the `dev` and `prod` jobs of the older workflow run. They deploy that run's commit.
- On the host, as `runner`: `sudo -n /usr/local/sbin/dues-deploy <older main commit>`.

The five newest builds stay on the host, so rolling back to a recent commit skips the build. Migrations only go forward. Rolling back past a migration needs a database restore, or a migration written to undo it.

Every deploy first takes a database copy, once Postgres is running: `/var/backups/dues/pre-deploy-<UTC time>-<commit prefix>.dump` (root only, last 14 kept). `dues-deploy` builds and pulls before it, so a failed build or pull stops nothing. To restore, as root in `/opt/dues`: `docker compose --env-file .image.env exec -T postgres sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists' < <dump>`, then deploy the commit that matches it.

## Testing the compose file

`bun run test:compose` builds the image and brings `compose.yaml` up the way a host does, under the project name `dues-scratch-smoke` with a throwaway `.env` and web on `127.0.0.1:53000`. It writes a fake reader credential to a throwaway `reader.env` and checks that only the worker gets it. It checks that every service is healthy, `/api/health` is 200, `claude --version` runs in the worker, the worker's root filesystem is read-only and `/run/dues-reader` writable, then stops Postgres and checks for 503, then removes everything. With a remote `DOCKER_HOST`, forward port 53000 first (`ssh -L 53000:127.0.0.1:53000 <host>`).

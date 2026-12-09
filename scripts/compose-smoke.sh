#!/usr/bin/env bash
# Seam (b): the production compose file comes up healthy and /api/health answers.
# Builds the image, runs deploy/compose.yaml the way dues-deploy does (own project name, throwaway .env and
# reader.env with a fake credential, oidc.env with a fake Zitadel client, web.env with a fake session key), checks that
# only the worker gets the credential and only web the client secret and session key, that the CLI runs in
# the hardened worker, 200, then stops Postgres and checks 503, then removes the containers, networks and volume.
# Works against any DOCKER_HOST. The web port is published on 127.0.0.1:$SMOKE_PORT; with a remote
# DOCKER_HOST, forward that port first (ssh -L) so HEALTH_URL reaches it.
set -euo pipefail
cd "$(dirname "$0")/.."
PROJECT="${SMOKE_PROJECT:-dues-scratch-smoke}"
IMAGE="${SMOKE_IMAGE:-dues-scratch-app:smoke}"
PORT="${SMOKE_PORT:-53000}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:${PORT}/api/health}"

dir=$(mktemp -d -t dues-smoke)
cp deploy/compose.yaml "$dir/compose.yaml"
pw=$(openssl rand -hex 16)
cat > "$dir/.env" <<ENV
POSTGRES_USER=dues
POSTGRES_PASSWORD=$pw
POSTGRES_DB=dues
DATABASE_URL=postgres://dues:$pw@postgres:5432/dues
APP_ORIGIN=https://dues.example.org
ENV
printf 'CLAUDE_CODE_OAUTH_TOKEN=fake-smoke-token\n' > "$dir/reader.env"
printf 'OIDC_ISSUER=https://auth.example.org\nOIDC_CLIENT_ID=fake-smoke-client\nOIDC_CLIENT_SECRET=fake-smoke-oidc-secret\n' > "$dir/oidc.env"
printf 'SESSION_KEY=%s\n' "$(openssl rand -hex 32)" > "$dir/web.env"
printf 'DUES_IMAGE=%s\n' "$IMAGE" > "$dir/.image.env"
cat > "$dir/compose.override.yaml" <<YAML
services:
  web:
    ports: !override
      - "127.0.0.1:${PORT}:3000"
YAML
dc() { docker compose -p "$PROJECT" --project-directory "$dir" -f "$dir/compose.yaml" -f "$dir/compose.override.yaml" --env-file "$dir/.image.env" "$@"; }
cleanup() { dc down -v --remove-orphans >/dev/null 2>&1 || true; rm -r -- "${dir:?}"; }
trap cleanup EXIT

holders=$(dc config --format json | jq -r '.services | to_entries[] | select(.value.environment | tostring | test("fake-smoke-token")) | .key')
[[ "$holders" == worker ]] || { echo "FAIL: the reader credential reaches: ${holders:-nothing}, want worker only" >&2; exit 1; }
echo "ok: the reader credential reaches the worker only"
holders=$(dc config --format json | jq -r '.services | to_entries[] | select(.value.environment | tostring | test("fake-smoke-oidc-secret")) | .key')
[[ "$holders" == web ]] || { echo "FAIL: the OIDC client secret reaches: ${holders:-nothing}, want web only" >&2; exit 1; }
echo "ok: the OIDC client secret reaches web only"
holders=$(dc config --format json | jq -r '.services | to_entries[] | select(.value.environment | has("SESSION_KEY")) | .key')
[[ "$holders" == web ]] || { echo "FAIL: SESSION_KEY reaches: ${holders:-nothing}, want web only" >&2; exit 1; }
echo "ok: SESSION_KEY reaches web only"

[[ "${SMOKE_SKIP_BUILD:-}" == 1 ]] || docker build -q -t "$IMAGE" . >/dev/null
dc up -d --wait --wait-timeout 180
dc ps --format '{{.Service}} {{.Health}}'

code() { curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$HEALTH_URL" || true; }
got=$(code); [[ "$got" == 200 ]] || { echo "FAIL: health $got, want 200" >&2; dc logs --tail 30 >&2; exit 1; }
echo "ok: health 200 with the stack up"
v=$(dc exec -T worker claude --version) || { echo "FAIL: claude does not run in the worker" >&2; exit 1; }
echo "ok: claude ${v%% *} runs in the read-only worker"
! dc exec -T worker touch /app/probe 2>/dev/null || { echo "FAIL: the worker's root filesystem is writable" >&2; exit 1; }
dc exec -T worker sh -c 'd=$(mktemp -d /run/dues-reader/bill-XXXXXX) && rmdir "$d"' || { echo "FAIL: /run/dues-reader is not writable" >&2; exit 1; }
echo "ok: worker root read-only, /run/dues-reader writable"

dc stop postgres >/dev/null
got=$(code); [[ "$got" == 503 ]] || { echo "FAIL: health $got with Postgres stopped, want 503" >&2; exit 1; }
echo "ok: health 503 with Postgres stopped"

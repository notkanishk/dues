#!/usr/bin/env bash
# Dues host baseline for a Debian 13 Docker LXC (community-scripts "Docker" CT).
# Idempotent: safe to re-run. Run as root on the host:  bash bootstrap.sh
# Host-specific values come from /etc/dues/host.env (never committed):
#   DUES_ENV=dev|prod
#   DNS_SERVER=<resolver IP>                 runner may reach only this LAN address (DNS)
#   APP_PORT=3000
#   APP_ALLOW="<ip or cidr>, ..."            who may reach the app port (the internal proxy, or whole LAN ranges)
#   BLOCK_HOSTS="<ip>"                       optional: nothing on this host may reach these (dev: real paperless)
#   REPO_URL=https://github.com/<owner>/<repo>.git   the only source dues-deploy builds
#   DEPLOY_FROM=main|branches               prod: commits on main only; dev: any branch pushed to REPO_URL
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo "run as root" >&2; exit 1; }
# shellcheck disable=SC1091
source /etc/dues/host.env
: "${DUES_ENV:?}" "${DNS_SERVER:?}" "${APP_PORT:?}" "${APP_ALLOW:?}" "${REPO_URL:?}" "${DEPLOY_FROM:?}"
[[ "$DEPLOY_FROM" == main || "$DEPLOY_FROM" == branches ]] || { echo "DEPLOY_FROM must be main or branches" >&2; exit 1; }
BLOCK_HOSTS="${BLOCK_HOSTS:-}"
log() { printf '\n== %s\n' "$*"; }

log "packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get -yq full-upgrade
apt-get -yq install --no-install-recommends unattended-upgrades nftables sudo curl jq ca-certificates git

log "time: UTC (people see local time in the app, not on hosts)"
timedatectl set-timezone Etc/UTC

log "security updates, unattended"
cat > /etc/apt/apt.conf.d/20auto-upgrades <<'EOF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
APT::Periodic::AutocleanInterval "7";
EOF

log "ssh: keys only"
# Refuse to lock ourselves out: root must already have a key.
[[ -s /root/.ssh/authorized_keys ]] || { echo "no root authorized_keys; not touching sshd" >&2; exit 1; }
cat > /etc/ssh/sshd_config.d/10-dues.conf <<'EOF'
# Dues host policy. Drop-ins load before sshd_config's own lines, so these win.
PermitRootLogin prohibit-password
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitEmptyPasswords no
X11Forwarding no
EOF
sshd -t
systemctl reload ssh

log "deploy user and directory"
id -u runner >/dev/null 2>&1 || useradd --system --create-home --home-dir /home/runner --shell /bin/bash runner
passwd -l runner >/dev/null
# runner is deliberately NOT in the docker group (that group is root-equivalent).
install -d -o root -g root -m 0750 /opt/dues

log "dues-deploy: the one root action CI may take"
cat > /usr/local/sbin/dues-deploy <<'EOF'
#!/usr/bin/env bash
# Usage: dues-deploy <40-hex commit> | --check   (which commits: DEPLOY_FROM in host.env)
# Builds that exact commit on this host and (re)starts the stack in /opt/dues. Called by CI via sudo.
# Runs as root; the CI runner only ever passes a commit id.
set -euo pipefail
source /etc/dues/host.env
cd /opt/dues
if [[ "${1:-}" == "--check" ]]; then echo "ok: $(hostname) ${DUES_ENV}"; exit 0; fi
sha="${1:-}"
[[ "$sha" =~ ^[0-9a-f]{40}$ ]] || { echo "refused: give a full 40-character commit id" >&2; exit 2; }
exec 9>/run/dues-deploy.lock; flock -n 9 || { echo "another deploy is running" >&2; exit 5; }
short="${sha:0:12}"; image="dues:${short}"
logger -t dues-deploy "deploying ${sha}"

# 1. Exactly that commit, and only from where this host may deploy:
#    prod (DEPLOY_FROM=main) a commit on main; dev (DEPLOY_FROM=branches) a commit on any branch of
#    REPO_URL. Only people with write access can push branches there; forks cannot.
[[ -d src/.git ]] || git clone --quiet --no-checkout "$REPO_URL" src
git -C src remote set-url origin "$REPO_URL"
git -C src fetch --quiet --prune origin '+refs/heads/*:refs/remotes/origin/*'
if [[ "$DEPLOY_FROM" == main ]]; then
  git -C src merge-base --is-ancestor "$sha" origin/main 2>/dev/null || { echo "refused: ${sha} is not on main" >&2; exit 2; }
else
  [[ -n "$(git -C src branch -r --contains "$sha" 2>/dev/null)" ]] || { echo "refused: ${sha} is on no branch of ${REPO_URL}" >&2; exit 2; }
fi
logger -t dues-deploy "source: $(git -C src branch -r --contains "$sha" | tr -d ' ' | paste -sd, -)"
git -C src checkout --quiet --force --detach "$sha"
[[ "$(git -C src rev-parse HEAD)" == "$sha" ]] || { echo "checkout mismatch" >&2; exit 3; }

# 2. Build and pull while the old stack still serves: a failure here stops nothing.
docker image inspect "$image" >/dev/null 2>&1 || docker build --quiet -t "$image" src >/dev/null
install -o root -g root -m 0640 src/deploy/compose.yaml compose.yaml.next
printf 'DUES_IMAGE=%s\n' "$image" > .image.env.next
for img in $(docker compose -f compose.yaml.next --env-file .image.env.next config --images | grep -v '^dues:'); do
  docker pull --quiet "$img" >/dev/null
done

# 3. A database copy before anything changes, every deploy; the last 14 are kept.
if [[ -f compose.yaml ]] && docker compose --env-file .image.env ps --status running --services 2>/dev/null | grep -qx postgres; then
  install -d -o root -g root -m 0700 /var/backups/dues
  f="/var/backups/dues/pre-deploy-$(date -u +%Y%m%dT%H%M%SZ)-${short}.dump"
  docker compose --env-file .image.env exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB"' > "$f"
  [[ -s "$f" ]] || { rm -f "$f"; echo "backup empty; not deploying" >&2; exit 4; }
  chmod 0600 "$f"
  logger -t dues-deploy "backup $f ($(du -h "$f" | cut -f1))"
  ls -1t /var/backups/dues/pre-deploy-*.dump | tail -n +15 | xargs -r rm -f
fi

# 4. Switch, then prove it: every service healthy and /api/health 200 from this host.
#    If not, go straight back to the build that was running (schema changes are additive,
#    so the previous build runs on the new schema) and fail the deploy.
smoke() {
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    curl -fsS -o /dev/null --max-time 5 "http://127.0.0.1:${APP_PORT}/api/health" && return 0
    sleep 3
  done
  return 1
}
up() { docker compose --env-file .image.env up -d --remove-orphans --wait && smoke; }
[[ -f compose.yaml ]] && cp -p compose.yaml compose.yaml.prev
[[ -f .image.env ]] && cp -p .image.env .image.env.prev
mv compose.yaml.next compose.yaml
mv .image.env.next .image.env
if ! up; then
  logger -t dues-deploy "FAILED health after switching to ${sha}"
  docker compose --env-file .image.env ps >&2 || true
  docker compose --env-file .image.env logs --tail=60 web worker >&2 || true
  if [[ -f .image.env.prev ]] && ! cmp -s .image.env .image.env.prev; then
    mv compose.yaml.prev compose.yaml
    mv .image.env.prev .image.env
    if up; then logger -t dues-deploy "rolled back to $(cut -d= -f2 .image.env)"; echo "rolled back to $(cut -d= -f2 .image.env)" >&2
    else logger -t dues-deploy "ROLLBACK ALSO FAILED"; echo "rollback also failed" >&2; fi
  else
    echo "nothing older to roll back to" >&2
  fi
  exit 6
fi

# 5. Keep the five newest builds for quick rollback; cap the build cache.
docker image ls --format '{{.CreatedAt}}\t{{.Repository}}:{{.Tag}}' dues | sort -r | tail -n +6 | cut -f2 | xargs -r docker image rm >/dev/null 2>&1 || true
docker image prune -f >/dev/null
docker builder prune -f --keep-storage 4GB >/dev/null
logger -t dues-deploy "deployed ${sha}"
EOF
chmod 0755 /usr/local/sbin/dues-deploy
cat > /etc/sudoers.d/dues-deploy <<'EOF'
runner ALL=(root) NOPASSWD: /usr/local/sbin/dues-deploy
EOF
chmod 0440 /etc/sudoers.d/dues-deploy
visudo -cf /etc/sudoers.d/dues-deploy

log "dues-claude-login and dues-claude-status: the bill reader's sign-in"
# Root only, interactive. The secret is read with `read -s` and written with builtins only, so it never
# appears on screen, in argv (ps), in shell history or in a log. Exactly one of the two variables is kept.
cat > /usr/local/sbin/dues-claude-login <<'EOF'
#!/usr/bin/env bash
# Usage: dues-claude-login   Sign the bill reader in to Claude, or switch to another account or key.
# Writes CLAUDE_CODE_OAUTH_TOKEN (a subscription token) or ANTHROPIC_API_KEY (a Console API key) as the one
# line of /opt/dues/reader.env, which only the worker loads (compose.yaml), and removes both from .env if an
# older setup left them there. Then recreates the worker (the process that reads bills) and tests it.
set -euo pipefail
umask 077
[[ $EUID -eq 0 ]] || { echo "run as root" >&2; exit 1; }
cd /opt/dues
[[ -f .image.env && -f .env ]] || { echo "no Dues stack in /opt/dues yet: deploy first" >&2; exit 1; }
image="$(cut -d= -f2 .image.env)"
bare=()
# A pasted token can arrive wrapped over several lines, and read stops at the first line break: read lines
# until an empty one and join them, dropping whitespace. Nothing is echoed.
read_secret() {
  local line s=""
  echo "$1"
  echo "(Paste it, then press Enter on an empty line. Nothing is shown.)"
  while IFS= read -r -s line; do
    line="${line//[[:space:]]/}"
    if [[ -z "$line" ]]; then [[ -n "$s" ]] && break || continue; fi
    s+="$line"
  done
  echo
  secret="$s"
}

echo "How should the bill reader sign in to Claude?"
echo "  a) a Claude account (subscription token from claude setup-token)"
echo "  b) a Console API key"
read -r -p "a or b: " choice
case "$choice" in
  a)
    var=CLAUDE_CODE_OAUTH_TOKEN
    echo
    echo "Next, claude setup-token runs in a throwaway reader container. It prints a link: open it in any"
    echo "browser signed in to the dedicated Claude account for Dues, approve, and paste the code it shows"
    echo "back here. It then prints a token: copy it. This screen is cleared afterwards."
    read -r -p "Press Enter to start. " _
    # No env file, no log driver: the token it prints goes only to this terminal.
    docker run --rm -it --log-driver none --network bridge --user 65532:65532 \
      -e HOME=/tmp -e DISABLE_UPDATES=1 -e DISABLE_TELEMETRY=1 -e DISABLE_ERROR_REPORTING=1 \
      --entrypoint claude "$image" setup-token || { echo "claude setup-token did not finish; nothing changed" >&2; exit 1; }
    read_secret "Paste the token it printed (all of it; it may wrap over several lines)."
    printf '\033[3J\033[H\033[2J' # clear the screen and scrollback, which held the printed token
    ;;
  b)
    var=ANTHROPIC_API_KEY; bare=(--bare)
    read_secret "Paste the Console API key."
    ;;
  *) echo "nothing changed" >&2; exit 1 ;;
esac
[[ "$secret" =~ ^[A-Za-z0-9_-]{20,}$ ]] || { unset secret; echo "that does not look like a token or key; nothing changed" >&2; exit 1; }

# Test the new credential in a throwaway reader container before saving it; on failure the old one stays.
tmp="$(mktemp /opt/dues/.reader.env.XXXXXX)"
trap 'rm -f "$tmp" "${tmpenv:-}"' EXIT
printf '%s=%s\n' "$var" "$secret" > "$tmp"
unset secret
chown root:root "$tmp"
chmod 0600 "$tmp"
echo "Testing it with one tiny call to Claude..."
out="$(docker run --rm --log-driver none --user 65532:65532 --env-file "$tmp" \
  -e HOME=/tmp/c -e TMPDIR=/tmp/c -e CLAUDE_CONFIG_DIR=/tmp/c -e DISABLE_UPDATES=1 \
  -e CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 -e DISABLE_TELEMETRY=1 -e DISABLE_ERROR_REPORTING=1 \
  --entrypoint sh "$image" -c 'mkdir -p /tmp/c && exec claude "$@"' sh \
  -p "Reply with OK" --output-format json --model claude-opus-5-5 --tools "" --max-turns 1 "${bare[@]}" 2>/dev/null)" || true
if ! jq -e '.is_error == false and (.result | test("OK"))' >/dev/null 2>&1 <<<"$out"; then
  echo "test call failed ($(jq -r '"subtype=\(.subtype // "none") api_status=\(.api_error_status // "none")"' 2>/dev/null <<<"$out" || echo "no result")); nothing changed, the previous credential stays" >&2
  exit 1
fi
echo "test call: pass"
mv "$tmp" reader.env
if grep -q -E '^(CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_API_KEY)=' .env; then
  tmpenv="$(mktemp /opt/dues/.env.XXXXXX)"
  # grep -v exits 1 when every line matched (nothing kept) and 2 on a read error; only 0 or 1 is safe to keep.
  grep -v -E '^(CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_API_KEY)=' .env > "$tmpenv" || [[ $? -eq 1 ]] || { rm -f "$tmpenv"; echo "could not read /opt/dues/.env; nothing changed" >&2; exit 1; }
  chown root:root "$tmpenv"; chmod 0600 "$tmpenv"
  mv "$tmpenv" .env
  echo "Removed an old reader credential from /opt/dues/.env; recreating web so it no longer holds it."
  docker compose --env-file .image.env up -d --no-deps --force-recreate --wait web
fi
logger -t dues-claude-login "bill reader credential set: ${var}"
echo "Saved ${var} in /opt/dues/reader.env (any other one removed)."

echo "Restarting the worker, which reads bills."
docker compose --env-file .image.env up -d --no-deps --force-recreate --wait worker
exec /usr/local/sbin/dues-claude-status
EOF
chmod 0700 /usr/local/sbin/dues-claude-login

cat > /usr/local/sbin/dues-claude-status <<'EOF'
#!/usr/bin/env bash
# Usage: dues-claude-status   Which kind of credential the bill reader has (never its value), the CLI
# version, and whether a tiny test call to Claude succeeds. Exit 0 only if the test call passes.
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo "run as root" >&2; exit 1; }
cd /opt/dues
dc() { docker compose --env-file .image.env "$@"; }
bare=()
if grep -q '^CLAUDE_CODE_OAUTH_TOKEN=.' reader.env 2>/dev/null; then kind="subscription token (CLAUDE_CODE_OAUTH_TOKEN)"
elif grep -q '^ANTHROPIC_API_KEY=.' reader.env 2>/dev/null; then kind="Console API key (ANTHROPIC_API_KEY)"; bare=(--bare)
else echo "credential: none. Run dues-claude-login."; exit 1; fi
echo "credential: ${kind}"
echo "CLI:        $(dc exec -T worker claude --version)"

# The worker's own environment, its credential included; a throwaway config dir where the reader keeps
# its own (the worker's /tmp is noexec); no tools. Under the reader's own lock on /run/dues-reader (see
# src/reading/claude-cli.ts), so it never runs beside a bill's read; bounded, so it can't hold the lock.
d=/run/dues-reader/status
out="$(dc exec -T -e HOME=$d -e TMPDIR=$d -e CLAUDE_CONFIG_DIR=$d \
  -e CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 -e DISABLE_TELEMETRY=1 -e DISABLE_ERROR_REPORTING=1 worker \
  flock -w 600 /run/dues-reader/. timeout -k 5 120 \
  sh -c 'mkdir -p "$HOME"; claude "$@"; s=$?; rm -rf "$HOME"; exit $s' sh \
  -p "Reply with OK" --output-format json --model claude-opus-5-5 --tools "" --max-turns 1 "${bare[@]}" 2>/dev/null)" || true
if jq -e '.is_error == false and (.result | test("OK"))' >/dev/null 2>&1 <<<"$out"; then
  echo "test call: pass"
else
  echo "test call: FAIL ($(jq -r '"subtype=\(.subtype // "none") api_status=\(.api_error_status // "none")"' 2>/dev/null <<<"$out" || echo "no result"))"
  exit 1
fi
EOF
chmod 0700 /usr/local/sbin/dues-claude-status

log "firewall (own table; never flushes Docker's rules)"
block_rules=""
if [[ -n "$BLOCK_HOSTS" ]]; then
  block_rules="ip daddr { ${BLOCK_HOSTS} } drop"
fi
cat > /etc/nftables.conf <<EOF
#!/usr/sbin/nft -f
# Dues host firewall. No "flush ruleset": Docker keeps its own iptables-nft tables.
table inet dues
delete table inet dues
table inet dues {
  set lan4 { type ipv4_addr; flags interval; elements = { 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 100.64.0.0/10, 169.254.0.0/16 } }
  set app_allow { type ipv4_addr; flags interval; elements = { ${APP_ALLOW} } }

  # App port: only the proxy (and listed peers). Covers Docker-published ports (DNAT, forward) and host ports (input).
  chain input {
    type filter hook input priority filter - 10; policy accept;
    iif "lo" accept
    tcp dport ${APP_PORT} ip saddr != @app_allow drop
    meta nfproto ipv6 tcp dport ${APP_PORT} drop
  }
  chain forward {
    type filter hook forward priority filter - 10; policy accept;
    ct status dnat ct original proto-dst ${APP_PORT} ct original ip saddr != @app_allow drop   # original source: replies come from the container
    meta nfproto ipv6 ct status dnat ct original proto-dst ${APP_PORT} drop
    ${block_rules}
  }
  # CI runner may reach the internet (GitHub) and DNS, never the LAN. Limits a hostile job's reach.
  chain output {
    type filter hook output priority filter - 10; policy accept;
    ${block_rules}
    meta skuid "runner" ip daddr ${DNS_SERVER} meta l4proto { tcp, udp } th dport 53 accept
    meta skuid "runner" ip daddr @lan4 drop
    meta skuid "runner" ip6 daddr { fc00::/7, fe80::/10 } drop
  }
}
EOF
nft -c -f /etc/nftables.conf
nft -f /etc/nftables.conf
nft list table inet filter >/dev/null 2>&1 && nft delete table inet filter   # the empty accept-all table from the default config
systemctl enable --now nftables >/dev/null

log "done: $(hostname) ${DUES_ENV}"

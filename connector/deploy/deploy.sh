#!/usr/bin/env bash
# Deploy brain-connector to the VPS (co-located with brain-cloud).
# Layout on the box: /opt/brain-connector/{bin,src,connector,store/lib} so the
# connector's engine bridge resolves ../../bin/recall.js and the OIDC provider
# resolves ../../store/lib/oidc.js. .env is NOT synced (set on the box once).
#
# This is the whole release. Requests reach the connector through a Cloudflare
# Worker and an nginx entry (deploy/README.md); neither changes with the code,
# and this script touches neither. It does say, at the end, when the nginx entry
# on the server is not the one in this commit.
set -euo pipefail

VPS="${VPS:?set VPS=user@host (the box running brain-cloud)}"
DEST=/opt/brain-connector
REPO="$(cd "$(dirname "$0")/../.." && pwd)"   # brain repo root

# Only files from the selected commit are eligible for deployment. Warn about
# pending changes by default; ALLOW_DIRTY=1 still ships the committed bytes.
revision="$(git -C "$REPO" rev-parse --verify 'HEAD^{commit}')"
if [ "${ALLOW_DIRTY:-0}" != "1" ]; then
  dirty="$(git -C "$REPO" status --porcelain -- bin src connector store/lib)"
  if [ -n "$dirty" ]; then
    echo "Refusing to deploy: uncommitted changes under bin/, src/, connector/ or store/lib/:" >&2
    echo "$dirty" >&2
    echo "Deploy from a clean checkout, or set ALLOW_DIRTY=1." >&2
    exit 1
  fi
fi

# The connector needs Node 22+ (tar 8; the MCP SDK v2 needs 20+). Check before
# touching the box, so a too-old runtime fails the deploy instead of the service.
REQUIRED_NODE_MAJOR=22
remote_node="$(ssh "$VPS" "node -p 'process.versions.node' 2>/dev/null" || true)"
if [ -z "$remote_node" ] || [ "${remote_node%%.*}" -lt "$REQUIRED_NODE_MAJOR" ]; then
  echo "Refusing to deploy: $VPS has Node ${remote_node:-(none)}; the connector needs Node $REQUIRED_NODE_MAJOR or newer." >&2
  echo "Nothing was changed on the box." >&2
  exit 1
fi

stage="$(mktemp -d)"
trap 'rm -rf -- "$stage"' EXIT
git -C "$REPO" archive "$revision" -- bin src connector store/lib | tar -xf - -C "$stage"

# A write whose upload the store put off (429) or could not take is held in the
# connector's memory until the retry, and the working copies do not survive a
# restart: restarting now would lose it after its user was told it was saved.
# So wait for the retry first, before anything on the box is changed.
echo "→ checking for uploads the store put off"
if ! ssh "$VPS" bash -s -- http://127.0.0.1:8788/health "${HELD_UPLOAD_WAIT_S:-90}" < "$stage/connector/deploy/wait-held-uploads.sh"; then
  if [ "${RESTART_ANYWAY:-0}" != "1" ]; then
    echo "Not deployed: restarting now would lose those writes. Nothing was changed on the box." >&2
    echo "Run the deploy again in a minute, or set RESTART_ANYWAY=1 to restart and lose them." >&2
    exit 1
  fi
  echo "RESTART_ANYWAY=1: going on; those writes will be lost." >&2
fi

echo "→ syncing $revision to $VPS:$DEST"
rsync -az --delete "$stage/bin/" "$VPS:$DEST/bin/"
rsync -az --delete "$stage/src/" "$VPS:$DEST/src/"
rsync -az --delete --exclude node_modules --exclude .env --exclude '.env.*' "$stage/connector/" "$VPS:$DEST/connector/"
ssh "$VPS" "mkdir -p $DEST/store/lib"
rsync -az --delete "$stage/store/lib/" "$VPS:$DEST/store/lib/"

echo "→ installing deps + (re)starting service"
ssh "$VPS" bash -s <<'REMOTE'
set -euo pipefail
cd /opt/brain-connector/connector
# `npm ci` installs exactly what package-lock.json records and fails if the lock
# and package.json disagree — a deploy can never pick up a dependency version
# that was not tested.
npm ci --silent --no-audit --no-fund

# Dedicated unprivileged service account (no shell, no login) — the connector
# must not run as root (it shares the box with brain-cloud).
if ! id brainconn >/dev/null 2>&1; then
  useradd -r -s /usr/sbin/nologin -d /opt/brain-connector brainconn
fi

# Per-user brain working copies live on a RAM tmpfs (/run/brain-connector), created
# by the systemd RuntimeDirectory — nothing to provision on disk. Remove any stale
# plaintext cache from the pre-tmpfs layout.
rm -rf /opt/brain-connector/users 2>/dev/null || true

# The code tree is read-only to the service; .env holds config (public Firebase
# web values today, but lock it down regardless) and must be readable by it only.
chown -R root:root /opt/brain-connector/bin /opt/brain-connector/src /opt/brain-connector/connector /opt/brain-connector/store 2>/dev/null || true
if [ -f .env ]; then chown brainconn:brainconn .env && chmod 600 .env; fi

# Encryption key for OAuth state at rest (Firebase refresh tokens inside
# /var/lib/brain-connector) — generate once; keeping it in .env (a different
# path from the data) means an exfiltrated state file alone is useless.
if [ -f .env ] && ! grep -q '^CONNECTOR_STATE_KEY=' .env; then
  echo "CONNECTOR_STATE_KEY=$(openssl rand -hex 32)" >> .env
  chown brainconn:brainconn .env && chmod 600 .env
  echo "generated CONNECTOR_STATE_KEY in .env"
fi

cp deploy/brain-connector.service /etc/systemd/system/brain-connector.service
cp deploy/brain-connector.socket /etc/systemd/system/brain-connector.socket
systemctl daemon-reload
systemctl enable brain-connector >/dev/null 2>&1 || true
# Asked once more: the sync and the install took a while. The new files are in
# place by now, so this one only waits; it does not call the deploy off.
bash deploy/wait-held-uploads.sh http://127.0.0.1:8788/health 90 || echo "restarting with uploads still held: the journal will name what was lost" >&2
if systemctl is-active --quiet brain-connector.socket; then
  # The socket unit keeps listening across the restart: requests that arrive
  # meanwhile wait for the new process, none is refused.
  systemctl restart brain-connector
else
  # One-time switch to socket activation. The running service still owns the
  # port, so it has to release it before the socket unit can bind: this restart,
  # and only this one, refuses connections for a moment.
  systemctl stop brain-connector
  systemctl enable --now brain-connector.socket >/dev/null 2>&1
  systemctl start brain-connector
fi
sleep 3
echo "service: $(systemctl is-active brain-connector)"
echo "health:  $(curl -s http://127.0.0.1:8788/health || echo UNREACHABLE)"
# The nginx entry is installed by hand: say when the server's copy is not this commit's.
bash deploy/check-origin-entry.sh deploy/nginx-mcp-origin.conf /etc/nginx/sites-available/mcp-origin || true
REMOTE
echo "→ done"

#!/usr/bin/env bash
# Uploads this working copy to the server, installs it as a new release and restarts Latism.
#
#   bash deploy/deploy.sh [ssh-host]      (default: "latism", a Host entry in ~/.ssh/config)
#
# Uncommitted changes are included; ignored files (.env, data/, node_modules/) are not. Each
# release goes to /opt/latism/releases/<time> and /opt/latism/current points to the running one,
# so a failed install never touches the running app. The three newest releases are kept.
set -euo pipefail

HOST=${1:-${LATISM_HOST:-latism}}
cd "$(dirname "$0")/.."
RELEASE=$(date +%Y%m%d-%H%M%S)

echo "Uploading to $HOST (release $RELEASE)"
git ls-files -z --cached --others --exclude-standard |
  while IFS= read -r -d '' f; do
    case "$f" in graphify-out/*) continue ;; esac
    [ -f "$f" ] && printf '%s\0' "$f"
  done |
  tar --null -T - -czf - |
  ssh "$HOST" "mkdir -p /opt/latism/releases/$RELEASE && tar -xzf - -C /opt/latism/releases/$RELEASE"

ssh "$HOST" bash -s -- "$RELEASE" <<'EOF'
set -euo pipefail
release=/opt/latism/releases/$1
cd "$release"
echo "Installing dependencies"
npm ci --no-audit --no-fund --loglevel=error
echo "Building the client"
npm run build --silent >/dev/null
sudo install -m 644 deploy/latism.service /etc/systemd/system/latism.service
sudo systemctl daemon-reload
ln -sfn "$release" /opt/latism/current.new
mv -T /opt/latism/current.new /opt/latism/current
sudo systemctl enable --quiet latism
sudo systemctl restart latism
ls -1dt /opt/latism/releases/* | tail -n +4 | xargs -r rm -rf
for _ in $(seq 20); do
  curl -fsS -o /dev/null "http://127.0.0.1:3001/" 2>/dev/null && { echo "Latism is running ($1)"; exit 0; }
  sleep 0.5
done
sudo journalctl -u latism -n 40 --no-pager
exit 1
EOF

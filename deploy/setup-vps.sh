#!/usr/bin/env bash
# Prepares an Ubuntu 24.04 server for Latism. Safe to run again (it also updates omp).
#
#   scp deploy/setup-vps.sh latism: && ssh latism sudo bash setup-vps.sh
#
# Installs Docker, Node.js 24, cloudflared, the Microsoft core fonts and omp, creates the
# "latism" service user and downloads the TeX Live image. The code itself is installed by
# deploy/deploy.sh, and the tunnel is set up once by hand (see deploy/README.md).
set -euo pipefail

[ "$(id -u)" -eq 0 ] || { echo "Run as root: sudo bash $0" >&2; exit 1; }

DEPLOY_USER=${SUDO_USER:-ubuntu} # owns /opt/latism and runs deploy.sh
TEX_IMAGE=${TEX_IMAGE:-texlive/texlive:latest}
ENV_FILE=/etc/latism/latism.env
export DEBIAN_FRONTEND=noninteractive

has() { command -v "$1" >/dev/null 2>&1; }
step() { echo; echo "==> $*"; }

case "$(uname -m)" in
  aarch64) ARCH=arm64 ;;
  x86_64) ARCH=x64 ;;
  *) echo "Unsupported CPU: $(uname -m)" >&2; exit 1 ;;
esac

step "Base packages"
apt-get update -q
apt-get install -y -q ca-certificates curl git

if ! has docker; then
  step "Docker"
  curl -fsSL https://get.docker.com | sh
fi
systemctl enable --now docker >/dev/null

if ! has node || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 24 ]; then
  step "Node.js 24"
  curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
  apt-get install -y -q nodejs
fi

if ! has cloudflared; then
  step "cloudflared"
  curl -fsSL https://pkg.cloudflare.com/cloudflare-public-v2.gpg -o /usr/share/keyrings/cloudflare-public-v2.gpg
  echo 'deb [signed-by=/usr/share/keyrings/cloudflare-public-v2.gpg] https://pkg.cloudflare.com/cloudflared any main' \
    > /etc/apt/sources.list.d/cloudflared.list
  apt-get update -q
  apt-get install -y -q cloudflared
fi

# Times New Roman, Arial, ... (many thesis templates ask for them), shown read-only to the sandbox.
step "Microsoft core fonts"
echo 'ttf-mscorefonts-installer msttcorefonts/accepted-mscorefonts-eula select true' | debconf-set-selections
apt-get install -y -q ttf-mscorefonts-installer || echo "WARNING: the fonts could not be downloaded; run this script again later"

step "omp (AI assistant)"
curl -fsSL -o /usr/local/bin/omp.new "https://github.com/can1357/oh-my-pi/releases/latest/download/omp-linux-$ARCH"
chmod 755 /usr/local/bin/omp.new
mv /usr/local/bin/omp.new /usr/local/bin/omp
echo "omp $(/usr/local/bin/omp --version)"

step "Service user and folders"
# Runs the app and owns the projects. Members of "docker" can start the sandbox containers.
id -u latism >/dev/null 2>&1 || useradd --system --create-home --home-dir /var/lib/latism --shell /usr/sbin/nologin latism
usermod -aG docker latism
install -d -o latism -g latism -m 700 /var/lib/latism /var/lib/latism/data
install -d -o "$DEPLOY_USER" -g "$DEPLOY_USER" -m 755 /opt/latism /opt/latism/releases
install -d -m 755 /etc/latism

if [ ! -f "$ENV_FILE" ]; then
  cat > "$ENV_FILE" <<'EOF'
# Latism settings (every option is described in .env.example). After editing:
#   sudo systemctl restart latism
HOST=127.0.0.1
PORT=3001
DATA_DIR=/var/lib/latism/data

# Cloudflare Access sign-in. The app must not be reachable from the Internet while these are empty.
ACCESS_TEAM_DOMAIN=
ACCESS_AUD=
ADMIN_EMAILS=

# Every compile runs in the Docker sandbox; nothing compiles if it is unavailable.
TEX_SANDBOX=docker
TEX_HOST_FONTS=/usr/share/fonts/truetype/msttcorefonts
TEX_IDLE_MINUTES=120

# AI assistant (omp). Free Gemini key: https://aistudio.google.com/apikey
# Any models omp knows (list them with: omp models), tried in turn when one is busy.
AI_AGENT=/usr/local/bin/omp
AI_MODEL=gemini-3-flash-preview,gemini-2.5-flash,gemini-3.5-flash-lite
# Formatting needs little reasoning; minimal answers in about 3 s instead of 10 on gemini-2.5-flash.
AI_THINKING=minimal
GEMINI_API_KEY=
EOF
fi
chown root:latism "$ENV_FILE"
chmod 640 "$ENV_FILE"

step "TeX Live image ($TEX_IMAGE, about 3 GB)"
docker pull -q "$TEX_IMAGE"

echo
echo "Done. Next: bash deploy/deploy.sh from your computer."

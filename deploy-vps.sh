#!/usr/bin/env bash
# One-click deploy & update script for E-Sugoroku on Debian/Ubuntu VPS (e.g., switched.cloud).
# Usage:
#   ./deploy-vps.sh                       # Deploy/update Esugoroku on :26778 (/esugoroku/)
#   ./deploy-vps.sh --with-cybersim       # Also deploy/update CyberSim on /cybersim/
#   NGINX_PORT=26778 BRANCH=main ./deploy-vps.sh

set -euo pipefail

APP_DIR="${APP_DIR:-/opt/Esugoroku}"
CYBERSIM_DIR="${CYBERSIM_DIR:-/opt/CyberSim}"
WEB_ROOT="${WEB_ROOT:-/var/www/games}"
NGINX_PORT="${NGINX_PORT:-26778}"
SUBPATH="${SUBPATH:-esugoroku}"
REPO_URL="${REPO_URL:-https://github.com/wxm0394/Esugoroku.git}"
CYBERSIM_REPO_URL="${CYBERSIM_REPO_URL:-https://github.com/wxm0394/CyberSim.git}"
BRANCH="${BRANCH:-main}"
DEPLOY_CYBERSIM="${DEPLOY_CYBERSIM:-0}"

for arg in "$@"; do
  case "$arg" in
    --with-cybersim) DEPLOY_CYBERSIM=1 ;;
    -h|--help)
      echo "Usage: $0 [--with-cybersim]"
      echo "Env vars: APP_DIR, WEB_ROOT, NGINX_PORT (default 26778), SUBPATH (default esugoroku), BRANCH (default main)"
      exit 0
      ;;
  esac
done

if [ "${EUID:-$(id -u)}" -ne 0 ]; then
  echo "[ERROR] Please run as root (or via sudo)." >&2
  exit 1
fi

echo "==> [1/5] Checking base packages (nginx, git, curl, Node.js 22)..."
MISSING_PKGS=()
command -v nginx >/dev/null 2>&1 || MISSING_PKGS+=(nginx)
command -v git   >/dev/null 2>&1 || MISSING_PKGS+=(git)
command -v curl  >/dev/null 2>&1 || MISSING_PKGS+=(curl)
if [ "${#MISSING_PKGS[@]}" -gt 0 ]; then
  apt-get update -qq
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "${MISSING_PKGS[@]}"
fi

NODE_MAJOR=0
if command -v node >/dev/null 2>&1; then
  NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
fi
if [ "$NODE_MAJOR" -lt 20 ]; then
  echo "==> Installing Node.js 22.x (current major: ${NODE_MAJOR})..."
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq nodejs
fi
echo "    Node: $(node -v), npm: $(npm -v)"

echo "==> [2/5] Syncing Esugoroku (${BRANCH}) -> ${APP_DIR}..."
if [ -d "${APP_DIR}/.git" ]; then
  git -C "$APP_DIR" fetch origin "$BRANCH"
  git -C "$APP_DIR" checkout "$BRANCH"
  git -C "$APP_DIR" pull --ff-only origin "$BRANCH"
else
  mkdir -p "$(dirname "$APP_DIR")"
  git clone --branch "$BRANCH" "$REPO_URL" "$APP_DIR"
fi

echo "==> [3/5] Installing deps, running rules tests, and building Pages bundle..."
cd "$APP_DIR"
npm install --no-audit --no-fund
npm test
npm run build:pages

mkdir -p "$WEB_ROOT"
ln -sfn "${APP_DIR}/dist" "${WEB_ROOT}/${SUBPATH}"

if [ "$DEPLOY_CYBERSIM" = "1" ]; then
  echo "==> [3b/5] Syncing & building CyberSim -> ${CYBERSIM_DIR}..."
  if [ -d "${CYBERSIM_DIR}/.git" ]; then
    git -C "$CYBERSIM_DIR" fetch origin main
    git -C "$CYBERSIM_DIR" checkout main
    git -C "$CYBERSIM_DIR" pull --ff-only origin main
  else
    git clone "$CYBERSIM_REPO_URL" "$CYBERSIM_DIR"
  fi
  cd "$CYBERSIM_DIR"
  npm install --no-audit --no-fund
  npm run build
  ln -sfn "${CYBERSIM_DIR}/dist" "${WEB_ROOT}/cybersim"
fi

echo "==> [4/5] Writing Nginx site config on port ${NGINX_PORT}..."
cat > /etc/nginx/sites-available/games <<EOF
server {
    listen ${NGINX_PORT};
    server_name _;
    root ${WEB_ROOT};
    index index.html;

    gzip on;
    gzip_min_length 1024;
    gzip_types text/plain text/css application/javascript application/json image/svg+xml;

    location = /${SUBPATH} { return 301 /${SUBPATH}/; }
    location /${SUBPATH}/ {
        try_files \$uri \$uri/ /${SUBPATH}/index.html;
    }

    location = /cybersim { return 301 /cybersim/; }
    location /cybersim/ {
        try_files \$uri \$uri/ /cybersim/index.html;
    }
}
EOF

ln -sf /etc/nginx/sites-available/games /etc/nginx/sites-enabled/games
nginx -t

if systemctl is-active --quiet nginx 2>/dev/null; then
  systemctl reload nginx
elif systemctl start nginx 2>/dev/null; then
  true
else
  nginx -s reload 2>/dev/null || nginx
fi

echo "==> [5/5] Verifying local HTTP response..."
if curl -sfI "http://127.0.0.1:${NGINX_PORT}/${SUBPATH}/" >/dev/null; then
  echo "✅ E-Sugoroku is live at: http://<your-host>:${NGINX_PORT}/${SUBPATH}/"
else
  echo "[WARN] Nginx reloaded, but local health check failed on :${NGINX_PORT}/${SUBPATH}/" >&2
  exit 1
fi

if [ "$DEPLOY_CYBERSIM" = "1" ]; then
  if curl -sfI "http://127.0.0.1:${NGINX_PORT}/cybersim/" >/dev/null; then
    echo "✅ CyberSim is live at:   http://<your-host>:${NGINX_PORT}/cybersim/"
  fi
fi

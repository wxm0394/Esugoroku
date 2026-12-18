#!/usr/bin/env bash
# Production deploy, update & rollback script for E-Sugoroku on Debian/Ubuntu VPS (e.g., switched.cloud).
# Runs the Express backend (server.js) under a dedicated low-privilege systemd service,
# proxies /api/ (and /<subpath>/api/) through Nginx, and serves static assets with full-stack rollback.
#
# Usage:
#   DOMAIN=games.example.com ENABLE_TLS=1 ./deploy-vps.sh     # Recommended: HTTPS (Certbot) + HSTS + Cloud Accounts
#   ALLOW_INSECURE_HTTP=1 ./deploy-vps.sh                     # Only when HTTPS is terminated upstream (Cloudflare/CDN)
#   DEPLOY_REF=v2.1.0 DOMAIN=... ENABLE_TLS=1 ./deploy-vps.sh # Deploy a pinned git tag or commit SHA
#   ./deploy-vps.sh --rollback                                # Roll back both static bundle AND Express backend commit
#   ./deploy-vps.sh --static-only                             # Static-only mode over HTTP (no Express backend / cloud saves)
#   ./deploy-vps.sh --with-cybersim                           # Also deploy/update CyberSim on /cybersim/

set -euo pipefail

APP_DIR="${APP_DIR:-/opt/Esugoroku}"
CYBERSIM_DIR="${CYBERSIM_DIR:-/opt/CyberSim}"
WEB_ROOT="${WEB_ROOT:-/var/www/games}"
NGINX_PORT="${NGINX_PORT:-26778}"
NGINX_SITE="${NGINX_SITE:-esugoroku}"
SUBPATH="${SUBPATH:-esugoroku}"
APP_USER="${APP_USER:-esugoroku}"
APP_PORT="${APP_PORT:-3000}"
ENV_FILE="${ENV_FILE:-/etc/esugoroku/env}"
DATA_DIR="${DATA_DIR:-/var/lib/esugoroku}"
REPO_URL="${REPO_URL:-https://github.com/wxm0394/Esugoroku.git}"
CYBERSIM_REPO_URL="${CYBERSIM_REPO_URL:-https://github.com/wxm0394/CyberSim.git}"
DEPLOY_REF="${DEPLOY_REF:-${BRANCH:-main}}"
DOMAIN="${DOMAIN:-}"
ENABLE_TLS="${ENABLE_TLS:-0}"
TLS_CERT="${TLS_CERT:-}"
TLS_KEY="${TLS_KEY:-}"
ALLOW_INSECURE_HTTP="${ALLOW_INSECURE_HTTP:-0}"
SKIP_NODE_INSTALL="${SKIP_NODE_INSTALL:-0}"
STATIC_ONLY="${STATIC_ONLY:-0}"
DEPLOY_CYBERSIM="${DEPLOY_CYBERSIM:-0}"
DO_ROLLBACK=0

for arg in "$@"; do
  case "$arg" in
    --with-cybersim) DEPLOY_CYBERSIM=1 ;;
    --static-only)   STATIC_ONLY=1 ;;
    --rollback)      DO_ROLLBACK=1 ;;
    -h|--help)
      cat <<'HELP'
Usage: deploy-vps.sh [--with-cybersim] [--static-only] [--rollback]
Env vars:
  APP_DIR              Install path (default: /opt/Esugoroku)
  APP_USER             Low-privilege system user for build & runtime (default: esugoroku)
  APP_PORT             Internal loopback port for Express server (default: 3000)
  ENV_FILE             Secrets/env file for systemd (default: /etc/esugoroku/env, mode 0640)
  DATA_DIR             Writable data dir if JSON fallback is enabled (default: /var/lib/esugoroku)
  WEB_ROOT             Static web root (default: /var/www/games)
  NGINX_SITE           Dedicated Nginx site config name (default: esugoroku)
  NGINX_PORT           HTTP listen port when TLS is disabled (default: 26778)
  SUBPATH              URL subpath (default: esugoroku)
  DEPLOY_REF           Git tag, commit SHA, or branch to deploy (default: main)
  DOMAIN               Public domain name (required when ENABLE_TLS=1)
  ENABLE_TLS           Set to 1 with DOMAIN for HTTPS + HSTS (uses TLS_CERT/TLS_KEY or certbot on :80)
  ALLOW_INSECURE_HTTP  Set to 1 only when TLS is terminated upstream (CDN/proxy) for full-stack mode
  SKIP_NODE_INSTALL    Set to 1 to require pre-installed Node.js >= 20
HELP
      exit 0
      ;;
  esac
done

if [ "${EUID:-$(id -u)}" -ne 0 ]; then
  echo "[ERROR] Please run as root (or via sudo). Build and runtime steps drop privileges to '${APP_USER}'." >&2
  exit 1
fi

run_as_app() {
  runuser -u "$APP_USER" -- "$@"
}

# B-1 / N-1 guard: cloud account sessions require HTTPS (Secure HttpOnly cookies).
# Fail fast before changing server state unless TLS is enabled, static-only is chosen,
# or upstream TLS termination is explicitly acknowledged via ALLOW_INSECURE_HTTP=1.
if [ "$DO_ROLLBACK" = "0" ] && [ "$STATIC_ONLY" = "0" ] && [ "$ENABLE_TLS" != "1" ] && [ "$ALLOW_INSECURE_HTTP" != "1" ]; then
  cat >&2 <<'ERR'
[ERROR] Refusing to deploy cloud accounts over plain HTTP (Secure session cookies will be dropped by browsers).
Choose one of:
  1. Enable HTTPS (recommended):
       DOMAIN=your-domain.example.com ENABLE_TLS=1 sudo -E ./deploy-vps.sh
  2. If TLS is already terminated upstream (Cloudflare / external reverse proxy sending X-Forwarded-Proto: https):
       ALLOW_INSECURE_HTTP=1 sudo -E ./deploy-vps.sh
  3. Deploy pure static mode (local browser saves only, no Express backend):
       sudo ./deploy-vps.sh --static-only
ERR
  exit 1
fi

if [ "$DO_ROLLBACK" = "0" ] && [ "$ENABLE_TLS" = "1" ] && [ -z "$DOMAIN" ]; then
  echo "[ERROR] ENABLE_TLS=1 requires DOMAIN to be set." >&2
  exit 1
fi

if [ "$DO_ROLLBACK" = "1" ]; then
  PREV_LINK="${APP_DIR}/releases/previous"
  PREV_SHA_FILE="${APP_DIR}/releases/previous.sha"
  if [ ! -d "$PREV_LINK" ]; then
    echo "[ERROR] No previous release found at ${PREV_LINK}." >&2
    exit 1
  fi
  TARGET="$(readlink -f "$PREV_LINK")"
  echo "==> Rolling back static bundle ${WEB_ROOT}/${SUBPATH} -> ${TARGET}..."
  ln -sfn "$TARGET" "${WEB_ROOT}/${SUBPATH}"

  if [ "$STATIC_ONLY" = "0" ] && [ -f "$PREV_SHA_FILE" ]; then
    PREV_SHA="$(cat "$PREV_SHA_FILE")"
    echo "==> Rolling back Express backend commit -> ${PREV_SHA}..."
    run_as_app git -C "$APP_DIR" checkout --detach "$PREV_SHA"
    if [ -f "${APP_DIR}/package-lock.json" ]; then
      run_as_app bash -c "cd '$APP_DIR' && npm ci --ignore-scripts --no-audit --no-fund"
    else
      run_as_app bash -c "cd '$APP_DIR' && npm install --ignore-scripts --no-audit --no-fund"
    fi
    if systemctl list-unit-files esugoroku.service >/dev/null 2>&1; then
      systemctl restart esugoroku.service
    fi
  fi

  nginx -t && systemctl reload nginx
  echo "✅ Full-stack rollback complete: ${TARGET}"
  exit 0
fi

echo "==> [1/6] Ensuring low-privilege service user (${APP_USER}) & base packages..."
if ! id -u "$APP_USER" >/dev/null 2>&1; then
  useradd --system --create-home --home-dir "$DATA_DIR" --shell /usr/sbin/nologin "$APP_USER"
fi

MISSING_PKGS=()
command -v nginx >/dev/null 2>&1 || MISSING_PKGS+=(nginx)
command -v git   >/dev/null 2>&1 || MISSING_PKGS+=(git)
command -v curl  >/dev/null 2>&1 || MISSING_PKGS+=(curl)
command -v gpg   >/dev/null 2>&1 || MISSING_PKGS+=(gnupg)
[ -f /etc/ssl/certs/ca-certificates.crt ] || MISSING_PKGS+=(ca-certificates)
if [ "${#MISSING_PKGS[@]}" -gt 0 ]; then
  apt-get update -qq
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "${MISSING_PKGS[@]}"
fi

NODE_MAJOR=0
if command -v node >/dev/null 2>&1; then
  NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
fi
if [ "$NODE_MAJOR" -lt 20 ]; then
  if [ "$SKIP_NODE_INSTALL" = "1" ]; then
    echo "[ERROR] Node.js >= 20 is required (found major: ${NODE_MAJOR}) and SKIP_NODE_INSTALL=1." >&2
    exit 1
  fi
  echo "==> Installing Node.js 22.x via signed NodeSource APT keyring (current major: ${NODE_MAJOR})..."
  install -d -m 0755 /etc/apt/keyrings
  curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key \
    | gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg
  chmod 0644 /etc/apt/keyrings/nodesource.gpg
  cat > /etc/apt/sources.list.d/nodesource.list <<'REPO'
deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_22.x nodistro main
REPO
  apt-get update -qq
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq nodejs
fi
echo "    Node: $(node -v), npm: $(npm -v)"

echo "==> [2/6] Syncing E-Sugoroku (${DEPLOY_REF}) -> ${APP_DIR} as ${APP_USER}..."
install -d -o "$APP_USER" -g "$APP_USER" -m 0755 "$APP_DIR" "${APP_DIR}/releases" "$DATA_DIR"
PREVIOUS_SHA=""
if [ -d "${APP_DIR}/.git" ]; then
  PREVIOUS_SHA="$(run_as_app git -C "$APP_DIR" rev-parse HEAD 2>/dev/null || true)"
  run_as_app git -C "$APP_DIR" fetch --tags origin
  if run_as_app git -C "$APP_DIR" show-ref --verify --quiet "refs/remotes/origin/${DEPLOY_REF}"; then
    run_as_app git -C "$APP_DIR" checkout -B "$DEPLOY_REF" "origin/${DEPLOY_REF}"
  else
    run_as_app git -C "$APP_DIR" checkout --detach "$DEPLOY_REF"
  fi
else
  run_as_app git clone "$REPO_URL" "$APP_DIR"
  run_as_app git -C "$APP_DIR" fetch --tags origin
  if run_as_app git -C "$APP_DIR" show-ref --verify --quiet "refs/remotes/origin/${DEPLOY_REF}"; then
    run_as_app git -C "$APP_DIR" checkout -B "$DEPLOY_REF" "origin/${DEPLOY_REF}"
  else
    run_as_app git -C "$APP_DIR" checkout --detach "$DEPLOY_REF"
  fi
fi
DEPLOYED_SHA="$(run_as_app git -C "$APP_DIR" rev-parse --short HEAD)"
echo "    Checked out commit: ${DEPLOYED_SHA}"

echo "==> [3/6] Installing deps, running tests, and building versioned static bundle as ${APP_USER}..."
if [ -f "${APP_DIR}/package-lock.json" ]; then
  run_as_app bash -c "cd '$APP_DIR' && npm ci --ignore-scripts --no-audit --no-fund"
else
  run_as_app bash -c "cd '$APP_DIR' && npm install --ignore-scripts --no-audit --no-fund"
fi
run_as_app bash -c "cd '$APP_DIR' && npm test && npm run build:pages"

STAMP="$(date -u +%Y%m%d-%H%M%S)-${DEPLOYED_SHA}"
RELEASE_DIR="${APP_DIR}/releases/${STAMP}"
run_as_app cp -a "${APP_DIR}/dist" "$RELEASE_DIR"

mkdir -p "$WEB_ROOT"
if [ -L "${WEB_ROOT}/${SUBPATH}" ]; then
  PREV_TARGET="$(readlink -f "${WEB_ROOT}/${SUBPATH}" || true)"
  if [ -n "$PREV_TARGET" ] && [ -d "$PREV_TARGET" ] && [ "$PREV_TARGET" != "$RELEASE_DIR" ]; then
    ln -sfn "$PREV_TARGET" "${APP_DIR}/releases/previous"
    if [ -n "$PREVIOUS_SHA" ]; then
      printf '%s\n' "$PREVIOUS_SHA" > "${APP_DIR}/releases/previous.sha"
      chown "$APP_USER":"$APP_USER" "${APP_DIR}/releases/previous.sha"
    fi
  fi
fi
ln -sfn "$RELEASE_DIR" "${WEB_ROOT}/${SUBPATH}"

# Retain only the 5 most recent release directories
ls -1dt "${APP_DIR}/releases"/20* 2>/dev/null | tail -n +6 | xargs -r rm -rf

if [ "$DEPLOY_CYBERSIM" = "1" ]; then
  echo "==> [3b/6] Syncing & building CyberSim -> ${CYBERSIM_DIR} as ${APP_USER}..."
  install -d -o "$APP_USER" -g "$APP_USER" -m 0755 "$CYBERSIM_DIR"
  if [ -d "${CYBERSIM_DIR}/.git" ]; then
    run_as_app git -C "$CYBERSIM_DIR" fetch origin main
    run_as_app git -C "$CYBERSIM_DIR" checkout -B main origin/main
  else
    run_as_app git clone "$CYBERSIM_REPO_URL" "$CYBERSIM_DIR"
  fi
  if [ -f "${CYBERSIM_DIR}/package-lock.json" ]; then
    run_as_app bash -c "cd '$CYBERSIM_DIR' && npm ci --ignore-scripts --no-audit --no-fund && npm run build"
  else
    run_as_app bash -c "cd '$CYBERSIM_DIR' && npm install --ignore-scripts --no-audit --no-fund && npm run build"
  fi
  ln -sfn "${CYBERSIM_DIR}/dist" "${WEB_ROOT}/cybersim"
fi

if [ "$STATIC_ONLY" = "0" ]; then
  echo "==> [4/6] Configuring systemd service (esugoroku.service) on 127.0.0.1:${APP_PORT}..."
  install -d -o root -g "$APP_USER" -m 0750 "$(dirname "$ENV_FILE")"
  if [ ! -f "$ENV_FILE" ]; then
    cat > "$ENV_FILE" <<ENVEOF
# E-Sugoroku production environment (owned by root:${APP_USER}, mode 0640)
NODE_ENV=production
HOST=127.0.0.1
PORT=${APP_PORT}
TRUST_PROXY=1
# Configure PostgreSQL (recommended: Neon/Supabase or local Postgres with a dedicated role):
# DATABASE_URL=postgresql://esugoroku_app:STRONG_PASSWORD@host/db?sslmode=require
# If deploying single-instance without PostgreSQL, uncomment the next two lines:
# ALLOW_FILE_DB_IN_PRODUCTION=true
# DATA_FILE=${DATA_DIR}/esugoroku-db.json
ENVEOF
    chown root:"$APP_USER" "$ENV_FILE"
    chmod 0640 "$ENV_FILE"
    echo "[NOTE] Created template env file at ${ENV_FILE}. Configure DATABASE_URL (or ALLOW_FILE_DB_IN_PRODUCTION=true) before starting cloud accounts."
  fi

  cat > /etc/systemd/system/esugoroku.service <<UNITEOF
[Unit]
Description=E-Sugoroku Cloud Accounts & Saves Express Server
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${APP_USER}
Group=${APP_USER}
WorkingDirectory=${APP_DIR}
Environment=NODE_ENV=production
Environment=HOST=127.0.0.1
Environment=PORT=${APP_PORT}
Environment=TRUST_PROXY=1
EnvironmentFile=-${ENV_FILE}
ExecStart=$(command -v node) ${APP_DIR}/server.js
Restart=on-failure
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=${DATA_DIR}

[Install]
WantedBy=multi-user.target
UNITEOF

  systemctl daemon-reload
  systemctl enable esugoroku.service
  systemctl restart esugoroku.service
else
  echo "==> [4/6] Skipping Express systemd service (--static-only mode)."
fi

echo "==> [5/6] Writing dedicated Nginx site config (/etc/nginx/sites-available/${NGINX_SITE})..."
# N-6: disable legacy /etc/nginx/sites-enabled/games if it conflicts with this site
LEGACY_GAMES="/etc/nginx/sites-enabled/games"
if [ "$NGINX_SITE" != "games" ] && [ -e "$LEGACY_GAMES" ]; then
  if grep -qE "listen[[:space:]]+${NGINX_PORT}|/${SUBPATH}" "$LEGACY_GAMES" 2>/dev/null; then
    echo "    [WARN] Disabling conflicting legacy Nginx symlink ${LEGACY_GAMES} (original preserved in /etc/nginx/sites-available/games)."
    rm -f "$LEGACY_GAMES"
  fi
fi

SITE_CONF="/etc/nginx/sites-available/${NGINX_SITE}"
if [ -f "$SITE_CONF" ]; then
  BACKUP_CONF="${SITE_CONF}.bak.$(date -u +%Y%m%d-%H%M%S)"
  cp -a "$SITE_CONF" "$BACKUP_CONF"
  echo "    Backed up previous Nginx config to ${BACKUP_CONF}"
fi

SERVER_NAME="${DOMAIN:-_}"
API_PROXY_BLOCK=""
if [ "$STATIC_ONLY" = "0" ]; then
  API_PROXY_BLOCK=$(cat <<PROXYEOF
    location /api/ {
        proxy_pass http://127.0.0.1:${APP_PORT}/api/;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
    }

    location /${SUBPATH}/api/ {
        proxy_pass http://127.0.0.1:${APP_PORT}/api/;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
    }
PROXYEOF
)
fi

CYBERSIM_BLOCK=""
if [ "$DEPLOY_CYBERSIM" = "1" ] || [ -e "${WEB_ROOT}/cybersim" ]; then
  CYBERSIM_BLOCK=$(cat <<CSBLOCK
    location = /cybersim { return 301 /cybersim/; }
    location /cybersim/ {
        try_files \$uri \$uri/ /cybersim/index.html;
    }
CSBLOCK
)
fi

if [ "$ENABLE_TLS" = "1" ] && [ -n "$TLS_CERT" ] && [ -n "$TLS_KEY" ]; then
  cat > "$SITE_CONF" <<EOF
server {
    listen 80;
    server_name ${SERVER_NAME};
    return 301 https://\$host\$request_uri;
}

server {
    listen 443 ssl http2;
    server_name ${SERVER_NAME};
    root ${WEB_ROOT};
    index index.html;

    ssl_certificate ${TLS_CERT};
    ssl_certificate_key ${TLS_KEY};
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_prefer_server_ciphers off;

    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;
    add_header X-Content-Type-Options "nosniff" always;
    add_header X-Frame-Options "SAMEORIGIN" always;
    add_header Referrer-Policy "no-referrer" always;

    gzip on;
    gzip_min_length 1024;
    gzip_types text/plain text/css application/javascript text/javascript application/json image/svg+xml;

${API_PROXY_BLOCK}

    location = /${SUBPATH} { return 301 /${SUBPATH}/; }
    location /${SUBPATH}/ {
        try_files \$uri \$uri/ /${SUBPATH}/index.html;
    }

${CYBERSIM_BLOCK}
}
EOF
else
  # N-1: When ENABLE_TLS=1 (certbot mode), bind port 80 so HTTP-01 challenge succeeds.
  LISTEN_PORT="${NGINX_PORT}"
  if [ "$ENABLE_TLS" = "1" ]; then
    LISTEN_PORT="80"
  fi

  cat > "$SITE_CONF" <<EOF
server {
    listen ${LISTEN_PORT};
    server_name ${SERVER_NAME};
    root ${WEB_ROOT};
    index index.html;

    add_header X-Content-Type-Options "nosniff" always;
    add_header X-Frame-Options "SAMEORIGIN" always;
    add_header Referrer-Policy "no-referrer" always;

    gzip on;
    gzip_min_length 1024;
    gzip_types text/plain text/css application/javascript text/javascript application/json image/svg+xml;

${API_PROXY_BLOCK}

    location = /${SUBPATH} { return 301 /${SUBPATH}/; }
    location /${SUBPATH}/ {
        try_files \$uri \$uri/ /${SUBPATH}/index.html;
    }

${CYBERSIM_BLOCK}
}
EOF
  ln -sf "$SITE_CONF" "/etc/nginx/sites-enabled/${NGINX_SITE}"
  nginx -t
  if systemctl is-active --quiet nginx 2>/dev/null; then
    systemctl reload nginx
  else
    systemctl start nginx
  fi

  if [ "$ENABLE_TLS" = "1" ]; then
    echo "==> Requesting Let's Encrypt certificate via certbot for ${DOMAIN} (HTTP-01 on :80)..."
    if ! command -v certbot >/dev/null 2>&1; then
      apt-get update -qq
      DEBIAN_FRONTEND=noninteractive apt-get install -y -qq certbot python3-certbot-nginx
    fi
    # Fail loudly if certificate issuance fails (never silently fall back to HTTP)
    certbot --nginx -d "$DOMAIN" --redirect --hsts --non-interactive --agree-tos --register-unsafely-without-email
  fi
fi

ln -sf "$SITE_CONF" "/etc/nginx/sites-enabled/${NGINX_SITE}"
nginx -t

if systemctl is-active --quiet nginx 2>/dev/null; then
  systemctl reload nginx
elif systemctl start nginx 2>/dev/null; then
  true
else
  nginx -s reload 2>/dev/null || nginx
fi

echo "==> [6/6] Verifying local HTTP/HTTPS & API health..."
if [ "$ENABLE_TLS" = "1" ]; then
  CHECK_BASE="https://127.0.0.1"
  CURL_HOST_ARGS=(-H "Host: ${DOMAIN}")
else
  CHECK_BASE="http://127.0.0.1:${NGINX_PORT}"
  CURL_HOST_ARGS=()
fi

if curl -skfI "${CURL_HOST_ARGS[@]}" "${CHECK_BASE}/${SUBPATH}/" >/dev/null; then
  echo "✅ E-Sugoroku static bundle is live (${DEPLOYED_SHA}) at: ${CHECK_BASE}/${SUBPATH}/"
else
  echo "[ERROR] Health check failed on ${CHECK_BASE}/${SUBPATH}/" >&2
  exit 1
fi

if [ "$STATIC_ONLY" = "0" ]; then
  if curl -skf "${CURL_HOST_ARGS[@]}" "${CHECK_BASE}/api/health" >/dev/null; then
    echo "✅ E-Sugoroku backend API is live at: ${CHECK_BASE}/api/health"
  else
    echo "[ERROR] Backend API health check failed on ${CHECK_BASE}/api/health. Check 'journalctl -u esugoroku -n 50' and ${ENV_FILE}." >&2
    exit 1
  fi
fi

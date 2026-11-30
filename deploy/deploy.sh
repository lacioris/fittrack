#!/usr/bin/env bash
set -euo pipefail

# Provision an Ubuntu 22.04+ VPS with Docker, Nginx, and Let's Encrypt TLS.
# Usage: sudo bash deploy/deploy.sh <domain> <admin_email> [git_repo_url]

DOMAIN="${1:-}"
EMAIL="${2:-}"
GIT_REPO="${3:-https://github.com/lacioris/fittrack.git}"

if [ -z "$DOMAIN" ] || [ -z "$EMAIL" ]; then
  echo "Usage: sudo $0 <domain> <admin_email> [git_repo_url]"
  exit 1
fi

APP_DIR="/opt/fittrack"
RUN_USER="${SUDO_USER:-root}"

echo "=== Starting FitTrack deployment for $DOMAIN ==="

echo "1) Update system packages and install prerequisites"
apt-get update
apt-get install -y curl gnupg2 ca-certificates lsb-release nginx certbot python3-certbot-nginx ufw

echo "2) Install Docker Engine & Compose plugin (if missing)"
if ! command -v docker >/dev/null 2>&1; then
  mkdir -p /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg | gpg --dearmor -o /etc/apt/keyrings/docker.gpg
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/ubuntu $(lsb_release -cs) stable" \
    | tee /etc/apt/sources.list.d/docker.list >/dev/null
  apt-get update
  apt-get install -y docker-ce docker-ce-cli containerd.io docker-compose-plugin
fi
systemctl enable --now docker

echo "3) Configure firewall (OpenSSH + Nginx Full)"
ufw allow OpenSSH
ufw allow 'Nginx Full'
ufw --force enable

echo "4) Clone or update repository in $APP_DIR"
mkdir -p "$APP_DIR"
chown "$RUN_USER:$RUN_USER" "$APP_DIR"
if [ -d "$APP_DIR/.git" ]; then
  git -C "$APP_DIR" pull --ff-only
else
  git clone "$GIT_REPO" "$APP_DIR"
fi

echo "5) Prepare environment file"
if [ ! -f "$APP_DIR/.env.local" ]; then
  if [ -f "$APP_DIR/.env.example" ]; then
    cp "$APP_DIR/.env.example" "$APP_DIR/.env.local"
    chmod 600 "$APP_DIR/.env.local"
    echo "Created $APP_DIR/.env.local from .env.example."
    echo "Populate Supabase and Gemini keys in $APP_DIR/.env.local, then re-run:"
    echo "  cd $APP_DIR && docker compose up -d --build"
    exit 0
  else
    echo "Missing $APP_DIR/.env.example - create $APP_DIR/.env.local manually."
    exit 1
  fi
fi

echo "6) Build and start application with Docker Compose"
cd "$APP_DIR"
docker compose up -d --build

echo "7) Configure Nginx reverse proxy"
NGINX_SITE="/etc/nginx/sites-available/fittrack"
cp "$APP_DIR/deploy/fittrack.nginx.conf.template" "$NGINX_SITE"
sed -i "s|YOUR_DOMAIN_HERE|$DOMAIN|g" "$NGINX_SITE"
ln -sf "$NGINX_SITE" /etc/nginx/sites-enabled/fittrack
nginx -t
systemctl reload nginx

echo "8) Obtain TLS certificate with Certbot"
certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos --email "$EMAIL" --redirect || true

echo "Deployment finished. Visit https://$DOMAIN"

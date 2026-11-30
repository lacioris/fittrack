# Self-Hosting FitTrack on a VPS

## 1. Clone the repository on your VPS

```bash
git clone https://github.com/lacioris/fittrack.git /opt/fittrack
cd /opt/fittrack
```

## 2. Configure environment variables

```bash
cp .env.example .env.local
# Edit .env.local with your Supabase URL/anon key, Gemini API key,
# and optional Upstash Redis credentials for distributed AI rate limiting.
```

## 3. Run the deployment script

```bash
sudo bash deploy/deploy.sh yourdomain.tld admin@yourdomain.tld
```

The script installs Docker, Nginx, Certbot, and UFW (if missing), builds the local container via `docker compose up -d --build`, installs `deploy/fittrack.nginx.conf.template`, and requests a Let's Encrypt certificate for `yourdomain.tld`.

## Notes

- Point your DNS `A`/`AAAA` record to the server before running Certbot.
- `docker-compose.yml` builds from the local `Dockerfile` and binds port `3000` for Nginx reverse proxying.

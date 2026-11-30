# FitTrack

[![CI](https://github.com/lacioris/fittrack/actions/workflows/ci.yml/badge.svg)](https://github.com/lacioris/fittrack/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Full-stack workout, nutrition, and progress tracking web app built with **Next.js 16**, **React 19**, **Tailwind CSS v4**, **Supabase** (Auth, PostgreSQL with Row Level Security, Storage), and **Gemini AI**.

**Live demo:** [fittrack-iota-three.vercel.app](https://fittrack-iota-three.vercel.app)

---

## Preview

| Landing | Sign In |
|---|---|
| ![FitTrack landing page](docs/screenshots/landing.png) | ![FitTrack sign-in page](docs/screenshots/login.png) |

---

## Key Features

- **Per-Set Workout Logging:** Track reps and weight per set (`jsonb` exercise notes), built-in Web Audio rest timer, workout plans, and offline session queue sync.
- **Volume & Progress Analytics:** Progressive overload charts (Recharts), milestone tracking, and private progress photo uploads via signed Supabase Storage URLs.
- **Nutrition & TDEE Calculator:** Mifflin-St Jeor BMR/TDEE estimation with daily calorie and macro tracking.
- **Context-Aware AI Coach & Suggestions:** Gemini-backed coaching (`/api/ai/coach`) and structured workout/nutrition suggestions (`/api/ai/suggest`) grounded in the authenticated user's profile and recent sessions.
- **PWA & Printable Reports:** Installable web app (`public/manifest.json`, `public/sw.js`) and print-optimized A4 training summaries.

---

## Security & Architecture Highlights

- **PostgreSQL Row Level Security:** Per-user isolation policies across all 5 core tables (`supabase/rls_policies.sql`), paired with a two-user cross-tenant verification script (`supabase/test-rls.mjs`).
- **Hardened AI Endpoints (`src/lib/ai-guard.ts`, `src/lib/ai-rate-limit.ts`):**
  - Authenticated-only access (`401 JSON`, never `307` HTML redirects on `/api/*`).
  - Strict prompt `type` allowlist, input length limits, output token caps, 15s upstream timeout, and `x-goog-api-key` header auth (no API key in URL query strings).
  - Per-user rate limiting (default 20 requests/hour) supporting distributed Upstash Redis with automatic in-memory fallback.
- **HTTP Security Headers (`next.config.ts`):** `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, and `Permissions-Policy`.

---

## Tech Stack

- **Frontend:** Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS v4, Lucide Icons, Recharts
- **Backend & Auth:** Supabase SSR (`@supabase/ssr`), PostgreSQL + RLS, Supabase Storage (`avatars`, `progress-photos`)
- **AI:** Google Gemini REST API (`gemini-2.5-flash`)
- **Deployment:** Vercel, or self-hosted via Docker Compose + Nginx (`deploy/`)

---

## Local Setup

### 1. Install dependencies

```bash
git clone https://github.com/lacioris/fittrack.git
cd fittrack
npm ci
```

### 2. Configure environment variables

```bash
cp .env.example .env.local
```

Fill in `.env.local`:

```env
NEXT_PUBLIC_SUPABASE_URL=https://your-project.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=your-anon-key
GEMINI_API_KEY=your-gemini-api-key

# Optional: shared rate limiting across serverless instances
# UPSTASH_REDIS_REST_URL=
# UPSTASH_REDIS_REST_TOKEN=
```

### 3. Initialize Supabase database

Run the SQL files in order inside the Supabase SQL Editor (or via Supabase CLI):

1. `supabase/migrations/20260520_0000_initial_schema.sql` — creates `profiles`, `workout_plans`, `workout_sessions`, `session_exercises`, `progress_photos`, indexes, and the `handle_new_user` signup trigger.
2. `supabase/migrations/20260523_0001_session_exercises_notes_jsonb.sql` — upgrades `session_exercises.notes` to `jsonb`.
3. `supabase/rls_policies.sql` — enables RLS and applies per-user ownership policies.
4. Create two private Storage buckets in Supabase: `avatars` and `progress-photos`.

### 4. Run locally

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

---

## Self-Hosting with Docker

```bash
docker compose up -d --build
```

For full VPS provisioning with Nginx and Let's Encrypt TLS, see [`deploy/README.md`](deploy/README.md).

---

## Testing & Verification

```bash
npm test                  # Unit tests (middleware routing policy, AI guard & rate limiter)
npx tsc --noEmit          # TypeScript check
npm run lint              # ESLint
npm run build             # Production Next.js build
node supabase/test-rls.mjs # Optional: live two-user RLS isolation test (requires service role key)
```

---

## License

MIT — see [`LICENSE`](LICENSE).

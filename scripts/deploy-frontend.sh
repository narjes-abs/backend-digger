#!/usr/bin/env bash
# Deploy the frontend to Vercel (from the repo root: the build also reads mocks/) (production). Needs vercel logged in.
# Usage: scripts/deploy-frontend.sh https://YOUR-BACKEND.run.app
# Sets only the public VITE_* vars; the Clerk publishable key is read from frontend/.env.local (never the secret key).
set -euo pipefail
api="${1:?usage: $0 BACKEND_URL}"
cd "$(dirname "$0")/.."
pk="$(grep -E '^VITE_CLERK_PUBLISHABLE_KEY=' frontend/.env.local | head -1 | cut -d= -f2- | tr -d '"'"'")"
[ -n "$pk" ] || { echo "VITE_CLERK_PUBLISHABLE_KEY missing in frontend/.env.local" >\&2; exit 1; }
[ -d .vercel ] || vercel link --yes --project backend-digger
setenv() { vercel env rm "$1" production --yes >/dev/null 2>&1 || true; printf '%s' "$2" | vercel env add "$1" production >/dev/null; }
setenv VITE_API_MODE real
setenv VITE_API_URL "$api"
setenv VITE_DEV_API_URL "$api"
setenv VITE_CLERK_PUBLISHABLE_KEY "$pk"
vercel deploy --prod --yes

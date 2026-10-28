#!/usr/bin/env bash
# One command: check tools, install deps, create env files, run backend (:8000) and frontend (:5173).
set -euo pipefail
cd "$(dirname "$0")/.."

fail() { echo "✗ $*" >&2; exit 1; }

command -v uv >/dev/null || fail "uv missing: curl -LsSf https://astral.sh/uv/install.sh | sh"
command -v node >/dev/null || fail "Node.js missing: install Node 20.19+ from https://nodejs.org"
node_major=$(node -p 'process.versions.node.split(".")[0]')
[ "$node_major" -ge 20 ] || fail "Node $(node -v) is too old: need 20.19+"
for port in 8000 5173; do
  ! lsof -iTCP:$port -sTCP:LISTEN >/dev/null 2>&1 || fail "port $port is already in use"
done

echo "→ backend dependencies"
(cd backend && uv sync --quiet)
echo "→ frontend dependencies"
(cd frontend && npm install --no-audit --no-fund --silent)

[ -f backend/.env ] || cp backend/.env.example backend/.env
[ -f frontend/.env.local ] || cp frontend/.env.example frontend/.env.local
# A key given on the command line is saved to backend/.env (git-ignored), so later runs and the ingest CLI have it.
if [ -n "${OPENROUTER_API_KEY:-}" ]; then
  grep -v '^OPENROUTER_API_KEY=' backend/.env > backend/.env.tmp || true
  echo "OPENROUTER_API_KEY=$OPENROUTER_API_KEY" >> backend/.env.tmp && mv backend/.env.tmp backend/.env
fi
if grep -qE '^OPENROUTER_API_KEY=.+' backend/.env; then
  sed -i.bak 's/^VITE_API_MODE=mock/VITE_API_MODE=real/' frontend/.env.local && rm -f frontend/.env.local.bak
else
  echo "! no OPENROUTER_API_KEY: chat runs on demo answers"
fi

(cd backend && uv run uvicorn api.app:app --reload --reload-dir api --reload-dir core --port 8000) &
backend_pid=$!
trap 'kill $backend_pid 2>/dev/null' EXIT INT TERM

echo "→ chat http://localhost:5173  console http://localhost:5173/dev  (Ctrl+C stops both)"
cd frontend && npm run dev -- --port 5173 --strictPort

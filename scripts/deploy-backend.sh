#!/usr/bin/env bash
# Deploy the backend to Cloud Run. Reads backend/.env and passes its non-empty values as env vars.
# Usage: scripts/deploy-backend.sh [extra gcloud flags]   (needs gcloud logged in, project and region set)
set -euo pipefail
cd "$(dirname "$0")/.."
tmp="$(mktemp)"; trap 'rm -f "$tmp"' EXIT
python3 -I - "$tmp" <<'PY'
import json, sys
out = []
for line in open("backend/.env"):
    line = line.strip()
    if not line or line.startswith("#") or "=" not in line:
        continue
    key, value = line.split("=", 1)
    value = value.strip().strip('"').strip("'")
    if key == "CORS_ORIGINS":  # the local list stays local; the live list is CORS_ORIGINS_LIVE
        continue
    if key == "CORS_ORIGINS_LIVE":
        key = "CORS_ORIGINS"
    if value:
        out.append(f"{key}: {json.dumps(value)}")
open(sys.argv[1], "w").write("\n".join(out) + "\n")
PY
gcloud run deploy backend-digger-api --source . --allow-unauthenticated \
  --env-vars-file "$tmp" --memory 2Gi --cpu 2 --timeout 600 --max-instances 1 --quiet "$@"

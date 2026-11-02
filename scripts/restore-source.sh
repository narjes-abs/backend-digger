#!/usr/bin/env bash
# Copy whole sources from another data folder into this one, with their stored vectors (no embedding model is called).
# A source is the first folder of the document names (PSD2/a.json -> PSD2). The reverse of keep-only-source.sh.
# Copies documents, chunks with vectors, keyword rows, ingest runs and stage rows, and the original files; deletes the saved 2D map.
# A source already there with the same documents is skipped (a second run changes nothing); a different one there is refused.
# Usage: scripts/restore-source.sh <from-dir> SOURCE [SOURCE ...] [--dry-run]       (DATA_DIR picks the target, default: data)
# Stop the backend first: the run refuses while a process has the target databases open. Run --dry-run first.
set -euo pipefail
cd "$(dirname "$0")/.."
if [ $# -lt 2 ] || [ "${1#-}" != "$1" ]; then
  echo "usage: scripts/restore-source.sh <from-dir> SOURCE [SOURCE ...] [--dry-run]   (DATA_DIR=data by default)" >&2
  exit 2
fi
from="$1"; shift
dst="${DATA_DIR:-data}"
[ -d "$from/db" ] || { echo "no $from/db folder: the first argument is the data folder to copy from" >&2; exit 2; }
[ -d "$dst/db" ] || { echo "no $dst/db folder: set DATA_DIR to the data folder to copy into" >&2; exit 2; }
from="$(cd "$from" && pwd)"   # absolute, so the Python side never falls back to another folder
dst="$(cd "$dst" && pwd)"
cd backend
# the Python side takes every path from --from-dir / --data-dir; clear the overrides so nothing can point elsewhere
unset DB_DIR RAW_DIR FAILED_DIR LOGS_DIR
PYTHONPATH=. exec .venv/bin/python -m core.ingest.restore_source --from-dir "$from" --data-dir "$dst" "$@"

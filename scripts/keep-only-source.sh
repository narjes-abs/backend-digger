#!/usr/bin/env bash
# Keep only one source in the indexed data, as if every other source was never ingested.
# A source is the first folder of the document names (paypal/a.json -> paypal); files without a folder count as one group that is removed too.
# Removes the other sources from records, vector index, keyword index, raw originals, quarantine, staged uploads and the saved 2D map.
# Chat history, feedback, logs, eval history and profiles are left alone. Safe to run again (a second run removes nothing).
# Usage: scripts/keep-only-source.sh <source> [--dry-run]       (DATA_DIR picks the data folder, default: data)
# Stop the backend first: the run refuses while a process has the databases open. Run --dry-run first.
set -euo pipefail
cd "$(dirname "$0")/.."
if [ $# -lt 1 ] || [ "${1#-}" != "$1" ]; then
  echo "usage: scripts/keep-only-source.sh <source> [--dry-run]   (DATA_DIR=data by default)" >&2
  exit 2
fi
src="${DATA_DIR:-data}"
[ -d "$src/db" ] || { echo "no $src/db folder: set DATA_DIR to the data folder" >&2; exit 2; }
src="$(cd "$src" && pwd)"   # absolute, so the Python side never falls back to another folder
cd backend
# the Python side takes every path from --data-dir; clear the overrides so nothing can point elsewhere
unset DB_DIR RAW_DIR FAILED_DIR LOGS_DIR
PYTHONPATH=. exec .venv/bin/python -m core.ingest.keep_only --data-dir "$src" "$@"

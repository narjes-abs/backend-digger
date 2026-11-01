#!/usr/bin/env bash
# Fill deploy-seed/ with the indexed data of this checkout, so the backend image starts with it.
# Copies the vector index, keyword index, records, profiles and raw originals. Chat history, feedback and logs stay out.
# Usage: scripts/make-deploy-seed.sh   (stop the backend first so nothing writes while it copies)
set -euo pipefail
cd "$(dirname "$0")/.."
src="${DATA_DIR:-data}"
dst="deploy-seed"
rm -rf "$dst/db" "$dst/raw"
mkdir -p "$dst/db" "$dst/raw"
for f in records keywords profiles; do
  sqlite3 "$src/db/$f.sqlite" ".backup '$dst/db/$f.sqlite'"
done
cp -R "$src/db/chroma" "$dst/db/chroma"
cp -R "$src/raw/." "$dst/raw/"
du -sh "$dst"

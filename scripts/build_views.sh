#!/usr/bin/env bash
# Rebuild every view from docs/diagrams/model/system.yaml (check, journey, system map).
set -euo pipefail
cd "$(dirname "$0")/.."
run() { uv run -q --with pyyaml python "$@"; }
run scripts/model_tree.py --depth 1 > /dev/null && echo "model ok"
run scripts/build_journey.py
run scripts/build_system_map.py

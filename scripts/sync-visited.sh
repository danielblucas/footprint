#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
git commit --only -m "Update visited.json" -- public/data/visited.json
git push

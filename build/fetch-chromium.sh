#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
if [[ $# -gt 0 && "$1" != --* ]]; then
  WORKSPACE="$1"; shift
  exec python3 -I "$ROOT/build/fetch-chromium.py" --workspace "$WORKSPACE" "$@"
fi
exec python3 -I "$ROOT/build/fetch-chromium.py" "$@"

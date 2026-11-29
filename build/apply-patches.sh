#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
if [[ $# -gt 0 && "$1" != --* ]]; then
  SRC="$1"; shift
  exec python3 -I "$ROOT/build/apply-patches.py" --chromium-src "$SRC" --schauto-root "$ROOT" "$@"
fi
exec python3 -I "$ROOT/build/apply-patches.py" --schauto-root "$ROOT" "$@"

#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
APP_DIR="$REPO_ROOT/wwwroot/apifeed"
PYTHON=""
NODE=()

if [[ ! -f "$APP_DIR/app.bundle.js" ]]; then
  echo "Build the API Feed bundle first with npm run build." >&2
  exit 1
fi

if command -v node >/dev/null 2>&1; then
  NODE=(node)
elif command -v flatpak-spawn >/dev/null 2>&1 \
  && flatpak-spawn --host node --version >/dev/null 2>&1; then
  NODE=(flatpak-spawn --host node)
fi

if ((${#NODE[@]})); then
  echo "Checking JavaScript syntax with Node..."
  "${NODE[@]}" --check "$REPO_ROOT/wwwroot/common.js"
  "${NODE[@]}" --check "$APP_DIR/app.js"
  "${NODE[@]}" --check "$APP_DIR/app.bundle.js"
  "${NODE[@]}" --test "$REPO_ROOT/tests/apifeed/oauth_protocol.test.mjs"
  "${NODE[@]}" --test "$REPO_ROOT/tests/apifeed/rate_limiting.test.mjs"
else
  echo "Node not found; skipping JavaScript syntax check."
fi

if command -v python3 >/dev/null 2>&1; then
  PYTHON="$(command -v python3)"
elif command -v python >/dev/null 2>&1; then
  PYTHON="$(command -v python)"
else
  echo "Python 3 is required to run the API app contract tests." >&2
  exit 1
fi

echo "Running API app contract tests with $PYTHON..."
"$PYTHON" "$REPO_ROOT/tests/apifeed/test_app.py"

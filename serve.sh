#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
exec python3 -m http.server 4173 --bind 127.0.0.1 --directory "$REPO_ROOT/wwwroot"

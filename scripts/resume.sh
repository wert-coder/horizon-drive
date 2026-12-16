#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

echo "Horizon Drive — resume snapshot"
date
echo
echo "== Git =="
git log --oneline -n 8 2>/dev/null || true
echo
echo "== Working tree =="
git status --short
echo
echo "== Open / in-progress tasks =="
grep -nE '^- \[( |>)\]' docs/TASKS.md || true
echo
echo "== State =="
sed -n '1,60p' docs/STATE.md

if [[ "${1:-}" == "--check" ]]; then
  echo
  echo "== Typecheck =="
  npm run check
fi

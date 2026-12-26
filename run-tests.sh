#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

echo "==> Backend lint (ruff)"
cd "$ROOT_DIR/backend"
if [ -x ".venv/bin/ruff" ]; then
  .venv/bin/ruff check config ticketing
else
  ruff check config ticketing
fi

echo "==> Backend tests (pytest against PostgreSQL)"
if [ -x ".venv/bin/pytest" ]; then
  USE_INMEMORY_CHANNEL_LAYER="${USE_INMEMORY_CHANNEL_LAYER:-1}" .venv/bin/pytest -v
else
  USE_INMEMORY_CHANNEL_LAYER="${USE_INMEMORY_CHANNEL_LAYER:-1}" pytest -v
fi

echo "==> Frontend typecheck & production build"
cd "$ROOT_DIR/frontend"
npm run typecheck
npm run build

echo "==> All checks passed."

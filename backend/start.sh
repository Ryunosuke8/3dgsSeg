#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if [[ ! -d .venv ]]; then
  echo "[Backend] .venv not found."
  echo "  Run ./setup-wsl.sh once, then retry ./start.sh"
  exit 1
fi

source .venv/bin/activate

echo "[Backend] Starting on http://0.0.0.0:8000"
echo "[Backend] Health check: http://localhost:8000/health"
echo "[Backend] Stop with Ctrl+C"
echo

exec uvicorn server:app --host 0.0.0.0 --port 8000 --reload

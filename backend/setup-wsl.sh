#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

echo "[Setup] Installing Python tooling (sudo required once)..."
sudo apt-get update -qq
sudo apt-get install -y python3-venv python3-pip

echo "[Setup] Creating virtual environment..."
python3 -m venv .venv

source .venv/bin/activate

pip install -r requirements.txt

echo
echo "[Setup] Done. Start the server with:"
echo "  ./start.sh"

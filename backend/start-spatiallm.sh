#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

# Use WSL Linux paths - NOT /mnt/c/... for SpatialLM repo
export SPATIALLM_PATH="${SPATIALLM_PATH:-$HOME/SpatialLM}"
export SPATIALLM_MODEL="${SPATIALLM_MODEL:-manycore-research/SpatialLM1.1-Qwen-0.5B}"
export DETECTION_METHOD="${DETECTION_METHOD:-auto}"
export INFERENCE_TIMEOUT="${INFERENCE_TIMEOUT:-600}"

# Parent shell may inherit .venv (source activate) and shadow conda.
if [[ -n "${VIRTUAL_ENV:-}" ]]; then
  echo "[SpatialLM] Dropping inherited .venv: $VIRTUAL_ENV"
  _venv_bin="$VIRTUAL_ENV/bin"
  unset VIRTUAL_ENV
  PATH=":${PATH}:"
  PATH="${PATH//:${_venv_bin}:/:}"
  PATH="${PATH#:}"
  PATH="${PATH%:}"
  export PATH
fi

if ! command -v conda >/dev/null 2>&1; then
  echo "[SpatialLM] conda not found."
  echo "  Run this inside WSL Ubuntu (not Windows PowerShell directly)."
  exit 1
fi

eval "$(conda shell.bash hook)"
conda activate spatiallm

PYTHON_BIN="$(command -v python)"
if [[ "$PYTHON_BIN" == *"/backend/.venv/"* ]]; then
  echo "[SpatialLM] ERROR: still using .venv python: $PYTHON_BIN"
  echo "  In this terminal run:  deactivate"
  echo "  Then run again:        ./start-spatiallm.sh"
  exit 1
fi

echo "[SpatialLM] python: $PYTHON_BIN"
echo "[SpatialLM] SPATIALLM_PATH=$SPATIALLM_PATH"
echo "[SpatialLM] MODEL=$SPATIALLM_MODEL"

if ! python -c "import torch; print('[SpatialLM] torch', torch.__version__, 'cuda=', torch.cuda.is_available())"; then
  echo "[SpatialLM] ERROR: torch not found in conda env 'spatiallm'."
  echo "  conda activate spatiallm"
  echo "  python -c \"import torch\""
  exit 1
fi

pip install -q fastapi uvicorn python-multipart

echo
echo "[Backend] http://0.0.0.0:8000"
echo "[Backend] health  -> /health"
echo "[Backend] debug   -> /debug/spatiallm"
echo "[Backend] lastRun -> /debug/last-run"
echo

exec uvicorn server:app --host 0.0.0.0 --port 8000 --reload

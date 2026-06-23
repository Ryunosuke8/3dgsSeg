"""Backend configuration via environment variables."""

from __future__ import annotations

import os
from pathlib import Path

# SpatialLM repo — use WSL Linux path (e.g. ~/SpatialLM), not /mnt/c/...
SPATIALLM_PATH = Path(
    os.environ.get("SPATIALLM_PATH", str(Path.home() / "SpatialLM"))
).expanduser()

SPATIALLM_MODEL = os.environ.get(
    "SPATIALLM_MODEL",
    "manycore-research/SpatialLM1.1-Qwen-0.5B",
)

INFERENCE_TIMEOUT = int(os.environ.get("INFERENCE_TIMEOUT", "600"))
CONDA_ENV = os.environ.get("CONDA_ENV", "spatiallm")

# auto | spatiallm | ransac
DEFAULT_DETECT_METHOD = os.environ.get("DETECTION_METHOD", "auto")

# Optional override for inference subprocess python binary
SPATIALLM_PYTHON = os.environ.get("SPATIALLM_PYTHON", "").strip()

INFERENCE_SCRIPT = SPATIALLM_PATH / "inference.py"

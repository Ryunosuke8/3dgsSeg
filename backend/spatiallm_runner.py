"""SpatialLM inference runner, layout parsing, and readiness checks."""

from __future__ import annotations

import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

from config import (
    CONDA_ENV,
    INFERENCE_SCRIPT,
    INFERENCE_TIMEOUT,
    SPATIALLM_MODEL,
    SPATIALLM_PATH,
)

_last_run: dict[str, Any] = {}
_readiness_cache: dict[str, Any] | None = None
_readiness_cache_at: float = 0.0
READINESS_CACHE_TTL = 30.0


def get_last_run() -> dict[str, Any]:
    return dict(_last_run)


def _import_check_inprocess(module: str) -> dict[str, Any]:
    try:
        mod = __import__(module)
        return {"ok": True, "version": getattr(mod, "__version__", "ok")}
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "error": str(exc)[:500]}


def _run_cmd(args: list[str], timeout: int = 30) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        args,
        capture_output=True,
        text=True,
        timeout=timeout,
    )


def _import_check(module: str) -> dict[str, Any]:
    code = f"import {module}; print(getattr({module}, '__version__', 'ok'))"
    try:
        proc = _run_cmd([sys.executable, "-c", code], timeout=20)
        if proc.returncode != 0:
            return {"ok": False, "error": (proc.stderr or proc.stdout or "import failed").strip()[:500]}
        return {"ok": True, "version": (proc.stdout or "ok").strip()}
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "error": str(exc)}


def check_spatiallm_ready(*, full: bool = False, use_cache: bool = False) -> dict[str, Any]:
    """Run SpatialLM readiness checks. Use full=True for /debug/spatiallm only."""
    global _readiness_cache, _readiness_cache_at  # noqa: PLW0603

    if use_cache and _readiness_cache is not None:
        if time.time() - _readiness_cache_at < READINESS_CACHE_TTL:
            return dict(_readiness_cache)

    checks: dict[str, Any] = {}

    path_ok = SPATIALLM_PATH.is_dir()
    checks["spatiallm_path"] = {
        "ok": path_ok,
        "value": str(SPATIALLM_PATH),
        "hint": "Set SPATIALLM_PATH to your cloned repo (WSL path, e.g. ~/SpatialLM)",
    }

    script_ok = INFERENCE_SCRIPT.is_file()
    checks["inference_py"] = {
        "ok": script_ok,
        "value": str(INFERENCE_SCRIPT),
    }

    checks["python"] = {
        "ok": True,
        "path": sys.executable,
        "conda_prefix": os.environ.get("CONDA_PREFIX"),
        "conda_env": CONDA_ENV,
    }

    # Fast in-process import (server runs inside conda spatiallm)
    checks["torch"] = _import_check_inprocess("torch")

    if full:
        checks["torchsparse"] = _import_check("torchsparse")
        checks["flash_attn"] = _import_check("flash_attn")
        checks["open3d"] = _import_check("open3d")

        nvcc = shutil.which("nvcc")
        if nvcc:
            try:
                proc = _run_cmd(["nvcc", "--version"], timeout=10)
                version_line = next(
                    (line for line in proc.stdout.splitlines() if "release" in line.lower()),
                    proc.stdout.strip(),
                )
                checks["nvcc"] = {"ok": proc.returncode == 0, "path": nvcc, "version": version_line}
            except Exception as exc:  # noqa: BLE001
                checks["nvcc"] = {"ok": False, "path": nvcc, "error": str(exc)}
        else:
            checks["nvcc"] = {
                "ok": False,
                "hint": "Install cuda-toolkit in WSL: conda install -c nvidia/label/cuda-12.4.0 cuda-toolkit",
            }

        try:
            proc = _run_cmd(["nvidia-smi", "--query-gpu=name", "--format=csv,noheader"], timeout=10)
            checks["nvidia_smi"] = {
                "ok": proc.returncode == 0,
                "gpu": (proc.stdout or proc.stderr).strip()[:200],
            }
        except Exception as exc:  # noqa: BLE001
            checks["nvidia_smi"] = {"ok": False, "error": str(exc)}

    required = ["spatiallm_path", "inference_py", "torch"]
    ready = all(checks[name]["ok"] for name in required)
    result = {
        "ready": ready,
        "model": SPATIALLM_MODEL,
        "timeout_sec": INFERENCE_TIMEOUT,
        "checks": checks,
    }

    if use_cache:
        _readiness_cache = result
        _readiness_cache_at = time.time()

    return result


def swap_yz_ply(src: Path, dst: Path) -> None:
    """Swap Y and Z vertex coords (Y-up <-> Z-up) for SpatialLM input."""
    import open3d as o3d
    import numpy as np

    pcd = o3d.io.read_point_cloud(str(src))
    pts = np.asarray(pcd.points).copy()
    pts[:, [1, 2]] = pts[:, [2, 1]]
    pcd.points = o3d.utility.Vector3dVector(pts)
    o3d.io.write_point_cloud(str(dst), pcd, write_ascii=False)


def parse_layout(text: str) -> list[dict[str, Any]]:
    """Parse SpatialLM text output (Z-up native coordinates)."""
    walls: list[tuple[float, ...]] = []

    for match in re.finditer(r"wall_\d+=Wall\(([^)]+)\)", text):
        try:
            values = [float(x.strip()) for x in match.group(1).split(",")]
            if len(values) < 8:
                continue
            ax, ay, az, bx, by, bz, height, _ = values[:8]
            walls.append((ax, ay, az, bx, by, bz, height))
        except ValueError:
            continue

    planes: list[dict[str, Any]] = []

    for ax, ay, az, bx, by, bz, height in walls:
        dx, dy = bx - ax, by - ay
        length = math.sqrt(dx * dx + dy * dy)
        if length < 0.01:
            continue

        nx, ny, nz = -dy / length, dx / length, 0.0
        planes.append({
            "type": "wall",
            "normal": [round(nx, 6), round(ny, 6), nz],
            "center": [
                round((ax + bx) / 2, 4),
                round((ay + by) / 2, 4),
                round(az + height / 2, 4),
            ],
            "width": round(length, 4),
            "height": round(height, 4),
        })

    if walls:
        all_x = [w[0] for w in walls] + [w[3] for w in walls]
        all_y = [w[1] for w in walls] + [w[4] for w in walls]
        floor_z = min(w[2] for w in walls)
        ceiling_z = floor_z + max(w[6] for w in walls)
        min_x, max_x = min(all_x), max(all_x)
        min_y, max_y = min(all_y), max(all_y)
        cx = (min_x + max_x) / 2
        cy = (min_y + max_y) / 2
        w_sz = max(max_x - min_x, 0.1)
        d_sz = max(max_y - min_y, 0.1)

        planes.extend([
            {
                "type": "floor",
                "normal": [0.0, 0.0, 1.0],
                "center": [round(cx, 4), round(cy, 4), round(floor_z, 4)],
                "width": round(w_sz, 4),
                "height": round(d_sz, 4),
            },
            {
                "type": "ceiling",
                "normal": [0.0, 0.0, -1.0],
                "center": [round(cx, 4), round(cy, 4), round(ceiling_z, 4)],
                "width": round(w_sz, 4),
                "height": round(d_sz, 4),
            },
        ])

    return planes


def zup_to_yup_plane(plane: dict[str, Any]) -> dict[str, Any]:
    """Convert SpatialLM Z-up plane to Babylon.js Y-up DetectedPlane shape."""
    nx, ny, nz = plane["normal"]
    cx, cy, cz = plane["center"]
    return {
        "type": plane["type"],
        "normal": [nx, nz, ny],
        "d": 0.0,
        "cx": cx,
        "cy": cz,
        "cz": cy,
        "width": plane["width"],
        "height": plane["height"],
        "inlierCount": 0,
    }


def run_spatiallm_inference(
    ply_bytes: bytes,
    *,
    y_up: bool = True,
    debug: bool = False,
) -> dict[str, Any]:
    """Run SpatialLM inference.py on uploaded PLY bytes."""
    global _last_run  # noqa: PLW0603

    readiness = check_spatiallm_ready(use_cache=True)
    if not readiness["ready"]:
        raise RuntimeError("SpatialLM is not ready. GET /debug/spatiallm for details.")

    started_at = time.time()

    warnings: list[str] = []
    debug_info: dict[str, Any] = {"model": SPATIALLM_MODEL, "y_up_input": y_up}

    with tempfile.TemporaryDirectory(prefix="spatiallm_") as tmp_dir:
        tmp = Path(tmp_dir)
        original = tmp / "upload.ply"
        original.write_bytes(ply_bytes)

        if y_up:
            input_ply = tmp / "zup.ply"
            try:
                swap_yz_ply(original, input_ply)
            except Exception as exc:  # noqa: BLE001
                raise RuntimeError(f"Y-up to Z-up conversion failed (need open3d): {exc}") from exc
        else:
            input_ply = original
            warnings.append("y_up=false: assuming input PLY is already Z-up")

        output_txt = tmp / "output.txt"

        cmd = [
            sys.executable,
            str(INFERENCE_SCRIPT),
            "--point_cloud", str(input_ply),
            "--output", str(output_txt),
            "--model_path", SPATIALLM_MODEL,
        ]
        debug_info["cmd"] = cmd
        debug_info["cwd"] = str(SPATIALLM_PATH)

        try:
            proc = subprocess.run(
                cmd,
                capture_output=True,
                text=True,
                timeout=INFERENCE_TIMEOUT,
                cwd=str(SPATIALLM_PATH),
            )
        except subprocess.TimeoutExpired as exc:
            _last_run = {
                "ok": False,
                "error": "timeout",
                "timeout_sec": INFERENCE_TIMEOUT,
                "cmd": cmd,
            }
            raise RuntimeError(f"SpatialLM inference timed out after {INFERENCE_TIMEOUT}s") from exc

        debug_info["returncode"] = proc.returncode
        debug_info["stdout_tail"] = (proc.stdout or "")[-2000:]
        debug_info["stderr_tail"] = (proc.stderr or "")[-2000:]

        _last_run = {
            "ok": proc.returncode == 0 and output_txt.exists(),
            "returncode": proc.returncode,
            "stdout_tail": debug_info["stdout_tail"],
            "stderr_tail": debug_info["stderr_tail"],
            "cmd": cmd,
        }

        if proc.returncode != 0:
            raise RuntimeError(
                "SpatialLM inference failed.\n"
                f"stderr tail:\n{(proc.stderr or '(empty)')[-1500:]}"
            )

        if not output_txt.exists():
            raise RuntimeError("inference.py finished but output file was not created")

        raw = output_txt.read_text(encoding="utf-8")
        planes_zup = parse_layout(raw)
        planes = [zup_to_yup_plane(p) for p in planes_zup]

        result: dict[str, Any] = {
            "source": "spatiallm",
            "method": "spatiallm",
            "planes": planes,
            "raw": raw,
            "warnings": warnings,
            "planeCount": len(planes),
            "elapsedSec": round(time.time() - started_at, 2),
        }
        if debug:
            result["debug"] = debug_info
        if not planes:
            result["warnings"].append("Inference succeeded but no floor/ceiling/walls parsed")
        return result

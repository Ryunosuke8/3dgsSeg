from __future__ import annotations

import asyncio
import logging
from typing import Literal

from fastapi import FastAPI, File, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware

from config import DEFAULT_DETECT_METHOD, SPATIALLM_MODEL, SPATIALLM_PATH
from detect_planes import detect_structural_planes
from ply_utils import extract_ply_positions
from spatiallm_runner import (
    check_spatiallm_ready,
    get_last_run,
    run_spatiallm_inference,
)

logging.basicConfig(level=logging.INFO)
log = logging.getLogger("3dgs-backend")

DetectMethod = Literal["auto", "spatiallm", "ransac"]

app = FastAPI(title="3DGS Editor Backend", version="0.3")

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:5174",
        "http://127.0.0.1:5174",
    ],
    allow_methods=["GET", "POST"],
    allow_headers=["*"],
)


@app.get("/health")
def health():
    # Keep this endpoint fast — frontend polls every 5s.
    path_ok = SPATIALLM_PATH.is_dir() and (SPATIALLM_PATH / "inference.py").is_file()
    cached = check_spatiallm_ready(use_cache=True)
    return {
        "status": "ok",
        "stage": "spatiallm",
        "spatiallmReady": cached["ready"] if path_ok else False,
        "model": SPATIALLM_MODEL,
        "spatiallmPath": str(SPATIALLM_PATH),
        "defaultMethod": DEFAULT_DETECT_METHOD,
    }


@app.get("/debug/spatiallm")
def debug_spatiallm():
    """Detailed SpatialLM / CUDA readiness checks for WSL troubleshooting."""
    return check_spatiallm_ready(full=True)


@app.get("/debug/last-run")
def debug_last_run():
    """Return stderr/stdout tail from the most recent SpatialLM subprocess."""
    last = get_last_run()
    if not last:
        return {"ok": False, "message": "No SpatialLM run recorded yet"}
    return last


def _run_ransac(data: bytes) -> dict:
    points = extract_ply_positions(data)
    if not points:
        raise ValueError("Unsupported PLY format (binary_little_endian with x/y/z required)")

    planes = detect_structural_planes(points)
    return {
        "source": "ransac-wsl",
        "method": "ransac",
        "pointCount": len(points),
        "planes": planes,
        "objects": [],
        "warnings": [],
    }


@app.post("/detect")
async def detect(
    file: UploadFile = File(...),
    method: DetectMethod = Query(default=DEFAULT_DETECT_METHOD),  # type: ignore[assignment]
    y_up: bool = Query(default=True),
    debug: bool = Query(default=False),
    fallback: bool = Query(default=True),
    metric_scale: float = Query(default=1.0, gt=0),
    opacity_min: float = Query(default=0.1, ge=0, le=1),
    remove_floaters: bool = Query(default=True),
):
    """
    Plane detection endpoint.

    method:
      - auto: SpatialLM if ready, else RANSAC on WSL
      - spatiallm: force SpatialLM (503/500 on failure)
      - ransac: force WSL RANSAC only
    """
    if not file.filename or not file.filename.lower().endswith(".ply"):
        raise HTTPException(400, "PLY file required")

    data = await file.read()
    if not data:
        raise HTTPException(400, "Empty file")

    use_spatiallm = method in ("auto", "spatiallm")
    use_ransac = method in ("auto", "ransac")

    spatiallm_error: str | None = None

    if use_spatiallm and check_spatiallm_ready(use_cache=True)["ready"]:
        try:
            log.info("Running SpatialLM inference for %s", file.filename)
            result = await asyncio.to_thread(
                run_spatiallm_inference, data,
                y_up=y_up, debug=debug, metric_scale=metric_scale,
                opacity_min=opacity_min, remove_floaters=remove_floaters,
            )
            if result.get("planes") or result.get("objects"):
                return result
            spatiallm_error = "SpatialLM returned no planes or objects"
            log.warning(spatiallm_error)
            if method == "spatiallm":
                return result
        except Exception as exc:  # noqa: BLE001
            spatiallm_error = str(exc)
            log.exception("SpatialLM failed")
            if method == "spatiallm" or not fallback:
                raise HTTPException(500, spatiallm_error) from exc
    elif method == "spatiallm":
        readiness = check_spatiallm_ready(use_cache=True)
        raise HTTPException(
            503,
            "SpatialLM is not ready. Open /debug/spatiallm in browser for checks.",
            headers={"X-Debug-URL": "/debug/spatiallm"},
        )

    if not use_ransac:
        raise HTTPException(500, spatiallm_error or "Detection failed")

    log.info("Running WSL RANSAC fallback for %s", file.filename)
    try:
        result = await asyncio.to_thread(_run_ransac, data)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    if spatiallm_error:
        result["warnings"] = [f"SpatialLM failed, used RANSAC fallback: {spatiallm_error}"]
    if debug:
        result["debug"] = {"spatiallmError": spatiallm_error}
    return result

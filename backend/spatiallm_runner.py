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

import numpy as np

from config import (
    CONDA_ENV,
    INFERENCE_SCRIPT,
    INFERENCE_TIMEOUT,
    SPATIALLM_MODEL,
    SPATIALLM_PATH,
)
from ply_utils import _find_header_end

_last_run: dict[str, Any] = {}
_readiness_cache: dict[str, Any] | None = None
_readiness_cache_at: float = 0.0
READINESS_CACHE_TTL = 30.0

# SH DC term -> base RGB (3DGS colors live in f_dc_*, not red/green/blue).
SH_C0 = 0.28209479177387814
# Safety cap so very large splat clouds don't OOM / time out inference.
SPATIALLM_MAX_POINTS = 600_000

_PLY_NP_TYPE: dict[str, str] = {
    "char": "i1", "int8": "i1", "uchar": "u1", "uint8": "u1",
    "short": "i2", "int16": "i2", "ushort": "u2", "uint16": "u2",
    "int": "i4", "int32": "i4", "uint": "u4", "uint32": "u4",
    "float": "f4", "float32": "f4", "double": "f8", "float64": "f8",
}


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


def _parse_ply_vertices(data: bytes) -> np.ndarray | None:
    """Parse a binary_little_endian PLY vertex element into a structured array."""
    header_end = _find_header_end(data)
    if header_end < 0:
        return None
    header = data[:header_end].decode("ascii", errors="replace")
    if "binary_little_endian" not in header:
        return None
    match = re.search(r"element vertex\s+(\d+)", header)
    if not match:
        return None
    vertex_count = int(match.group(1))

    fields: list[tuple[str, str]] = []
    in_vertex = False
    for raw_line in header.split("\n"):
        line = raw_line.strip()
        if line.startswith("element vertex"):
            in_vertex = True
        elif line.startswith("element "):
            in_vertex = False
        elif in_vertex and line.startswith("property "):
            parts = line.split()
            if len(parts) < 3 or parts[1] == "list":
                continue
            np_t = _PLY_NP_TYPE.get(parts[1])
            if np_t is None:
                return None
            fields.append((parts[2], "<" + np_t))

    if not fields:
        return None
    dtype = np.dtype(fields)
    available = (len(data) - header_end) // dtype.itemsize
    count = min(vertex_count, available)
    if count <= 0:
        return None
    return np.frombuffer(data, dtype=dtype, count=count, offset=header_end)


def _load_points_colors(
    data: bytes, opacity_min: float,
) -> tuple[np.ndarray, np.ndarray, list[str]]:
    """Return (points Nx3 float64, rgb Nx3 uint8, warnings) from raw PLY bytes."""
    body = _parse_ply_vertices(data)
    if body is None or body.dtype.names is None:
        raise RuntimeError("Unsupported PLY (need binary_little_endian with x/y/z)")
    names = set(body.dtype.names)
    if not {"x", "y", "z"}.issubset(names):
        raise RuntimeError("PLY missing x/y/z")

    warnings: list[str] = []

    if "opacity" in names and opacity_min > 0:
        alpha = 1.0 / (1.0 + np.exp(-body["opacity"].astype(np.float64)))
        mask = alpha >= opacity_min
        kept = int(mask.sum())
        if 0 < kept < len(body):
            body = body[mask]
            warnings.append(
                f"Opacity filter: kept {kept}/{len(mask)} pts (alpha>={opacity_min})"
            )

    pts = np.stack([body["x"], body["y"], body["z"]], axis=1).astype(np.float64)

    if {"red", "green", "blue"}.issubset(names):
        rgb = np.stack([body["red"], body["green"], body["blue"]], axis=1)
        rgb = (np.clip(rgb, 0.0, 1.0) * 255 if rgb.dtype.kind == "f" else rgb).astype(np.uint8)
    elif {"f_dc_0", "f_dc_1", "f_dc_2"}.issubset(names):
        fdc = np.stack([body["f_dc_0"], body["f_dc_1"], body["f_dc_2"]], axis=1).astype(np.float64)
        rgb = (np.clip(0.5 + SH_C0 * fdc, 0.0, 1.0) * 255).astype(np.uint8)
        warnings.append("Derived RGB from f_dc (3DGS SH DC term)")
    else:
        rgb = np.full((len(pts), 3), 180, dtype=np.uint8)
        warnings.append("PLY has no color; using neutral gray")

    return pts, rgb, warnings


def _write_ply_xyzrgb(points: np.ndarray, colors: np.ndarray) -> bytes:
    n = len(points)
    header = (
        "ply\n"
        "format binary_little_endian 1.0\n"
        f"element vertex {n}\n"
        "property float x\n"
        "property float y\n"
        "property float z\n"
        "property uchar red\n"
        "property uchar green\n"
        "property uchar blue\n"
        "end_header\n"
    ).encode("ascii")
    arr = np.empty(n, dtype=[
        ("x", "<f4"), ("y", "<f4"), ("z", "<f4"),
        ("red", "u1"), ("green", "u1"), ("blue", "u1"),
    ])
    arr["x"], arr["y"], arr["z"] = points[:, 0], points[:, 1], points[:, 2]
    arr["red"], arr["green"], arr["blue"] = colors[:, 0], colors[:, 1], colors[:, 2]
    return header + arr.tobytes()


def _remove_floaters(
    pts: np.ndarray, rgb: np.ndarray, *,
    nb_neighbors: int = 16, std_ratio: float = 2.0,
) -> tuple[np.ndarray, np.ndarray, str | None]:
    """Drop isolated points (3DGS floaters) via statistical outlier removal.

    Floaters often keep a non-trivial opacity, so an alpha threshold alone does
    not catch them. We flag points whose mean distance to their k nearest
    neighbors is far above the cloud average. Prefers open3d; falls back to
    scipy's KDTree; otherwise no-op. Returns (pts, rgb, warning|None).
    """
    n = len(pts)
    if n < 1000:
        return pts, rgb, None

    # open3d (already a SpatialLM dependency) — fast and robust.
    try:
        import open3d as o3d  # type: ignore

        pcd = o3d.geometry.PointCloud()
        pcd.points = o3d.utility.Vector3dVector(pts)
        _, keep = pcd.remove_statistical_outlier(
            nb_neighbors=nb_neighbors, std_ratio=std_ratio,
        )
        keep = np.asarray(keep, dtype=np.int64)
    except Exception:  # noqa: BLE001
        try:
            from scipy.spatial import cKDTree  # type: ignore

            tree = cKDTree(pts)
            dist, _ = tree.query(pts, k=nb_neighbors + 1)
            mean_d = dist[:, 1:].mean(axis=1)  # skip self (distance 0)
            thresh = mean_d.mean() + std_ratio * mean_d.std()
            keep = np.flatnonzero(mean_d <= thresh)
        except Exception:  # noqa: BLE001
            return pts, rgb, None

    removed = n - len(keep)
    # Skip if nothing to drop, or the filter would be implausibly aggressive.
    if removed <= 0 or len(keep) < n * 0.5:
        return pts, rgb, None
    return pts[keep], rgb[keep], f"Removed {removed}/{n} floater pts (statistical outliers)"


def prepare_spatiallm_ply(
    ply_bytes: bytes, dst: Path, *,
    swap_yz: bool, scale: float = 1.0, opacity_min: float = 0.0,
    remove_floaters: bool = True,
) -> list[str]:
    """Build a clean colored point cloud for SpatialLM and write it to dst.

    - Derives RGB from f_dc (3DGS) when there is no red/green/blue.
    - Drops near-transparent splats (floaters) via opacity_min.
    - Removes geometric outliers (isolated floaters) when remove_floaters.
    - Optional Y<->Z swap (only when the source is Y-up) and metric scaling.
    Returns warnings describing what was applied.
    """
    pts, rgb, warnings = _load_points_colors(ply_bytes, opacity_min)

    if remove_floaters:
        pts, rgb, note = _remove_floaters(pts, rgb)
        if note:
            warnings.append(note)

    if swap_yz:
        pts = pts[:, [0, 2, 1]]
    if scale != 1.0:
        pts = pts * scale

    if len(pts) > SPATIALLM_MAX_POINTS:
        idx = np.linspace(0, len(pts) - 1, SPATIALLM_MAX_POINTS, dtype=np.int64)
        pts, rgb = pts[idx], rgb[idx]
        warnings.append(f"Subsampled to {SPATIALLM_MAX_POINTS} pts for inference")

    dst.write_bytes(_write_ply_xyzrgb(pts, rgb))
    return warnings


def _unscale_plane_zup(plane: dict[str, Any], scale: float) -> dict[str, Any]:
    """Divide a Z-up plane (metric coords) back to file-scale coords."""
    if scale == 1.0 or scale <= 0:
        return plane
    inv = 1.0 / scale
    return {
        **plane,
        "center": [round(c * inv, 4) for c in plane["center"]],
        "width": round(plane["width"] * inv, 4),
        "height": round(plane["height"] * inv, 4),
    }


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


def parse_objects(text: str) -> list[dict[str, Any]]:
    """Parse SpatialLM Bbox entities (Z-up, meters, file frame).

    Output format (from SpatialLM entity.py):
        bbox_<id>=Bbox(class, pos_x, pos_y, pos_z, angle_z, scale_x, scale_y, scale_z)
    inference.py already undiscretizes + translates back to the input frame, so
    values are real meters. Exact duplicates (a common failure mode of the small
    model, which repeats the same box) are collapsed to one entry.
    """
    objects: list[dict[str, Any]] = []
    seen: set[tuple[Any, ...]] = set()

    for match in re.finditer(r"bbox_\d+=Bbox\(([^)]+)\)", text):
        parts = [p.strip() for p in match.group(1).split(",")]
        if len(parts) < 8:
            continue
        cls = parts[0] or "object"
        try:
            px, py, pz, angle, sx, sy, sz = (float(v) for v in parts[1:8])
        except ValueError:
            continue

        key = (
            cls,
            round(px, 2), round(py, 2), round(pz, 2),
            round(sx, 2), round(sy, 2), round(sz, 2),
        )
        if key in seen:
            continue
        seen.add(key)

        objects.append({
            "class": cls,
            "center": [round(px, 4), round(py, 4), round(pz, 4)],
            "angle": round(angle, 5),
            "size": [round(abs(sx), 4), round(abs(sy), 4), round(abs(sz), 4)],
        })

    return objects


def _unscale_object_zup(obj: dict[str, Any], scale: float) -> dict[str, Any]:
    """Divide a Z-up object (metric coords) back to file-scale coords."""
    if scale == 1.0 or scale <= 0:
        return obj
    inv = 1.0 / scale
    return {
        **obj,
        "center": [round(c * inv, 4) for c in obj["center"]],
        "size": [round(s * inv, 4) for s in obj["size"]],
    }


def zup_object_to_detected(obj: dict[str, Any], *, y_up: bool) -> dict[str, Any]:
    """Flatten a Z-up object dict to the editor's DetectedObject shape.

    For a Z-up source (y_up=False) the editor applies its own Z-up -> Y-up
    rotation, so coordinates stay in the file (Z-up) frame. When the source was
    Y-up (input swapped to Z-up for SpatialLM), swap Y<->Z back here.
    """
    cx, cy, cz = obj["center"]
    sx, sy, sz = obj["size"]
    if y_up:
        return {
            "cls": obj["class"],
            "cx": cx, "cy": cz, "cz": cy,
            "angle": obj["angle"],
            "sx": sx, "sy": sz, "sz": sy,
        }
    return {
        "cls": obj["class"],
        "cx": cx, "cy": cy, "cz": cz,
        "angle": obj["angle"],
        "sx": sx, "sy": sy, "sz": sz,
    }


def zup_to_yup_plane(plane: dict[str, Any]) -> dict[str, Any]:
    """Convert SpatialLM Z-up plane to Y-up DetectedPlane shape (Y-up source)."""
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


def zup_plane_to_detected(plane: dict[str, Any]) -> dict[str, Any]:
    """Keep a Z-up plane in file-frame (Z-up) for the editor to rotate itself.

    Used when the source PLY is already Z-up (no swap): planes come back in the
    same frame as the raw file, matching the local/RANSAC contract. The editor
    applies its own Z-up -> Y-up rotation for display.
    """
    nx, ny, nz = plane["normal"]
    cx, cy, cz = plane["center"]
    return {
        "type": plane["type"],
        "normal": [nx, ny, nz],
        "d": 0.0,
        "cx": cx,
        "cy": cy,
        "cz": cz,
        "width": plane["width"],
        "height": plane["height"],
        "inlierCount": 0,
    }


def run_spatiallm_inference(
    ply_bytes: bytes,
    *,
    y_up: bool = True,
    debug: bool = False,
    metric_scale: float = 1.0,
    opacity_min: float = 0.1,
    remove_floaters: bool = True,
) -> dict[str, Any]:
    """Run SpatialLM inference.py on uploaded PLY bytes.

    metric_scale: meters-per-file-unit calibration from the editor. The input
    cloud is scaled by this factor (SpatialLM expects ~1m metric data) and the
    returned planes are divided back so they stay in file-scale coordinates.
    opacity_min: drop splats whose (sigmoid) opacity is below this, removing
    transparent floaters that add noise to segmentation.
    y_up: True if the source PLY is Y-up (swap to Z-up for SpatialLM). For a
    Z-up source pass False; planes are then returned in Z-up file frame.
    """
    global _last_run  # noqa: PLW0603

    readiness = check_spatiallm_ready(use_cache=True)
    if not readiness["ready"]:
        raise RuntimeError("SpatialLM is not ready. GET /debug/spatiallm for details.")

    started_at = time.time()

    warnings: list[str] = []
    debug_info: dict[str, Any] = {
        "model": SPATIALLM_MODEL,
        "y_up_input": y_up,
        "metric_scale": metric_scale,
        "opacity_min": opacity_min,
    }
    if abs(metric_scale - 1.0) > 1e-6:
        warnings.append(f"Applied manual metric scale x{metric_scale:.4f} for SpatialLM input")
    if not y_up:
        warnings.append("y_up=false: treating source as Z-up (no swap)")

    with tempfile.TemporaryDirectory(prefix="spatiallm_") as tmp_dir:
        tmp = Path(tmp_dir)
        input_ply = tmp / "input.ply"
        try:
            warnings.extend(prepare_spatiallm_ply(
                ply_bytes, input_ply,
                swap_yz=y_up, scale=metric_scale, opacity_min=opacity_min,
                remove_floaters=remove_floaters,
            ))
        except Exception as exc:  # noqa: BLE001
            raise RuntimeError(f"PLY preparation failed: {exc}") from exc

        output_txt = tmp / "output.txt"

        # Delegate through run_inference.py so SpatialLM's hardcoded 20s streamer
        # timeout is bumped (first-token latency on cold starts exceeds it).
        wrapper = Path(__file__).resolve().parent / "run_inference.py"
        cmd = [
            sys.executable,
            str(wrapper),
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
        planes_zup = [_unscale_plane_zup(p, metric_scale) for p in planes_zup]
        # If we swapped the input to Z-up (Y-up source), map planes back to the
        # Y-up file frame; otherwise keep Z-up so the editor rotates them itself.
        to_detected = zup_to_yup_plane if y_up else zup_plane_to_detected
        planes = [to_detected(p) for p in planes_zup]

        objects_zup = parse_objects(raw)
        objects_zup = [_unscale_object_zup(o, metric_scale) for o in objects_zup]
        objects = [zup_object_to_detected(o, y_up=y_up) for o in objects_zup]
        if objects:
            classes = sorted({o["cls"] for o in objects})
            warnings.append(
                f"Detected {len(objects)} object(s) across {len(classes)} class(es): "
                + ", ".join(classes)
            )

        result: dict[str, Any] = {
            "source": "spatiallm",
            "method": "spatiallm",
            "planes": planes,
            "objects": objects,
            "raw": raw,
            "warnings": warnings,
            "planeCount": len(planes),
            "objectCount": len(objects),
            "elapsedSec": round(time.time() - started_at, 2),
        }
        if debug:
            result["debug"] = debug_info
        if not planes and not objects:
            result["warnings"].append("Inference succeeded but no walls/objects parsed")
        return result

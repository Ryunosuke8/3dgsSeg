"""PLY preprocessing: axis detection, metric scale, yaw alignment for SpatialLM."""

from __future__ import annotations

import hashlib
import math
import struct
from dataclasses import dataclass, field
from typing import Any

import numpy as np

from ply_utils import PropInfo, TYPE_BYTES, _find_header_end, _read_prop

TARGET_ROOM_HEIGHT_M = 2.5
ANALYSIS_MAX_POINTS = 50_000
SPATIALLM_MAX_POINTS = 400_000
SH_C0 = 0.28209479177387814

_preprocess_cache: dict[str, PreprocessResult] = {}


@dataclass
class PreprocessResult:
    """Result of PLY analysis and SpatialLM-oriented preprocessing."""

    rotation: list[float]  # 3x3 row-major: file -> Y-up oriented (display)
    pivot: list[float]
    metric_scale: float
    min_extent: list[float]  # translation applied before SpatialLM (Z-up)
    detected_up: str
    yaw_deg: float
    preprocessed_ply: bytes
    point_count: int
    warnings: list[str] = field(default_factory=list)

    def to_display_dict(self) -> dict[str, Any]:
        return {
            "rotation": self.rotation,
            "pivot": self.pivot,
            "detectedUp": self.detected_up,
            "yawDeg": round(self.yaw_deg, 2),
            "metricScale": round(self.metric_scale, 6),
            "pointCount": self.point_count,
            "warnings": self.warnings,
        }

    def to_meta_dict(self) -> dict[str, Any]:
        d = self.to_display_dict()
        d["minExtent"] = self.min_extent
        return d


def preprocess_ply(data: bytes, *, use_cache: bool = True) -> PreprocessResult:
    key = hashlib.sha256(data).hexdigest()
    if use_cache and key in _preprocess_cache:
        return _preprocess_cache[key]

    parsed = _parse_ply(data)
    if parsed is None:
        raise ValueError("Unsupported PLY format (binary_little_endian with x/y/z required)")

    points, colors, vertex_count = parsed
    warnings: list[str] = []

    if vertex_count > SPATIALLM_MAX_POINTS:
        idx = np.linspace(0, vertex_count - 1, SPATIALLM_MAX_POINTS, dtype=np.int64)
        points = points[idx]
        colors = colors[idx]
        warnings.append(f"Subsampled {vertex_count} -> {SPATIALLM_MAX_POINTS} points for inference")

    pivot = ((points.min(axis=0) + points.max(axis=0)) * 0.5).tolist()

    analysis_idx = np.linspace(0, len(points) - 1, min(len(points), ANALYSIS_MAX_POINTS), dtype=np.int64)
    sample = points[analysis_idx]

    r0, detected_up = _detect_up_rotation(sample)
    yaw = _estimate_yaw(sample, r0, pivot=np.array(pivot))
    r_yaw = _rotation_y(-yaw)
    rotation = (r_yaw @ r0).astype(np.float64)

    metric_scale = _estimate_metric_scale(sample, rotation, np.array(pivot))
    if abs(metric_scale - 1.0) > 0.05:
        warnings.append(f"Applied metric scale x{metric_scale:.4f} (target height {TARGET_ROOM_HEIGHT_M}m)")

    oriented = _apply_rotation(points, rotation, np.array(pivot))
    scaled = np.array(pivot) + metric_scale * (oriented - np.array(pivot))
    zup = scaled[:, [0, 2, 1]]  # Y-up -> Z-up for SpatialLM
    min_extent = zup.min(axis=0)
    zup_centered = zup - min_extent

    preprocessed_ply = _write_ply_binary(zup_centered, colors)

    result = PreprocessResult(
        rotation=rotation.reshape(-1).tolist(),
        pivot=pivot,
        metric_scale=float(metric_scale),
        min_extent=min_extent.tolist(),
        detected_up=detected_up,
        yaw_deg=math.degrees(yaw),
        preprocessed_ply=preprocessed_ply,
        point_count=len(points),
        warnings=warnings,
    )
    _preprocess_cache[key] = result
    return result


def oriented_points_for_ransac(data: bytes, prep: PreprocessResult) -> list[tuple[float, float, float]]:
    """Return Y-up oriented points in file-scale (for RANSAC in display space)."""
    parsed = _parse_ply(data)
    if parsed is None:
        return []
    points, _, _ = parsed
    r = np.array(prep.rotation, dtype=np.float64).reshape(3, 3)
    pivot = np.array(prep.pivot)
    oriented = _apply_rotation(points, r, pivot)

    step = max(1, (len(oriented) + ANALYSIS_MAX_POINTS - 1) // ANALYSIS_MAX_POINTS)
    out: list[tuple[float, float, float]] = []
    for i in range(0, len(oriented), step):
        p = oriented[i]
        out.append((float(p[0]), float(p[1]), float(p[2])))
    return out


def yup_to_file(
    plane: dict[str, Any],
    prep: PreprocessResult,
    *,
    metric: bool = True,
) -> dict[str, Any]:
    """Map Y-up plane coords back to raw file coordinates (local to alignRoot)."""
    r = np.array(prep.rotation, dtype=np.float64).reshape(3, 3)
    pivot = np.array(prep.pivot)
    s = prep.metric_scale if metric else 1.0

    center = np.array([plane["cx"], plane["cy"], plane["cz"]], dtype=np.float64)
    normal = np.array(plane["normal"], dtype=np.float64)

    if metric:
        center_orient = pivot + (center - pivot) / s
    else:
        center_orient = center
    center_file = pivot + (r.T @ (center_orient - pivot))

    normal_file = r.T @ normal
    n_len = np.linalg.norm(normal_file)
    if n_len > 1e-8:
        normal_file /= n_len

    width = plane["width"] / s
    height = plane["height"] / s

    return {
        "type": plane["type"],
        "normal": [round(float(normal_file[0]), 6), round(float(normal_file[1]), 6), round(float(normal_file[2]), 6)],
        "d": 0.0,
        "cx": round(float(center_file[0]), 4),
        "cy": round(float(center_file[1]), 4),
        "cz": round(float(center_file[2]), 4),
        "width": round(float(width), 4),
        "height": round(float(height), 4),
        "inlierCount": plane.get("inlierCount", 0),
    }


def _parse_ply(data: bytes) -> tuple[np.ndarray, np.ndarray, int] | None:
    header_end = _find_header_end(data)
    if header_end < 0:
        return None

    header = data[:header_end].decode("ascii", errors="replace")
    if "binary_little_endian" not in header:
        return None

    import re
    match = re.search(r"element vertex\s+(\d+)", header)
    if not match:
        return None
    vertex_count = int(match.group(1))

    props: list[PropInfo] = []
    in_vertex = False
    offset = 0
    for raw_line in header.split("\n"):
        line = raw_line.strip()
        if line.startswith("element vertex"):
            in_vertex = True
            offset = 0
        elif line.startswith("element ") and not line.startswith("element vertex"):
            in_vertex = False
        elif in_vertex and line.startswith("property "):
            parts = line.split()
            if len(parts) < 3:
                continue
            if parts[1] == "list":
                in_vertex = False
                continue
            prop_type = parts[1]
            name = parts[2]
            props.append(PropInfo(name=name, type=prop_type, offset=offset))
            offset += TYPE_BYTES.get(prop_type, 0)

    stride = offset
    if stride == 0:
        return None

    prop_map = {p.name: p for p in props}
    for axis in ("x", "y", "z"):
        if axis not in prop_map:
            return None

    has_rgb = all(k in prop_map for k in ("red", "green", "blue"))
    has_fdc = all(k in prop_map for k in ("f_dc_0", "f_dc_1", "f_dc_2"))

    body = memoryview(data)[header_end:]
    points = np.empty((vertex_count, 3), dtype=np.float64)
    colors = np.empty((vertex_count, 3), dtype=np.float64)

    for i in range(vertex_count):
        base = i * stride
        if base + stride > len(body):
            vertex_count = i
            points = points[:i]
            colors = colors[:i]
            break
        chunk = body[base:base + stride]
        points[i, 0] = _read_prop(chunk, prop_map["x"])
        points[i, 1] = _read_prop(chunk, prop_map["y"])
        points[i, 2] = _read_prop(chunk, prop_map["z"])
        if has_rgb:
            colors[i, 0] = _read_prop(chunk, prop_map["red"]) / 255.0
            colors[i, 1] = _read_prop(chunk, prop_map["green"]) / 255.0
            colors[i, 2] = _read_prop(chunk, prop_map["blue"]) / 255.0
        elif has_fdc:
            colors[i, 0] = max(0.0, min(1.0, 0.5 + SH_C0 * _read_prop(chunk, prop_map["f_dc_0"])))
            colors[i, 1] = max(0.0, min(1.0, 0.5 + SH_C0 * _read_prop(chunk, prop_map["f_dc_1"])))
            colors[i, 2] = max(0.0, min(1.0, 0.5 + SH_C0 * _read_prop(chunk, prop_map["f_dc_2"])))
        else:
            colors[i] = (0.7, 0.7, 0.7)

    return points, colors, vertex_count


def _orientation_candidates() -> list[tuple[str, np.ndarray]]:
    yz = np.array([[1.0, 0.0, 0.0], [0.0, 0.0, 1.0], [0.0, 1.0, 0.0]])
    flip_y = np.diag([1.0, -1.0, 1.0])
    return [
        ("y_up", np.eye(3)),
        ("y_down", flip_y),
        ("z_up", yz),
        ("z_down", yz @ flip_y),
    ]


def _detect_up_rotation(sample: np.ndarray) -> tuple[np.ndarray, str]:
    y_already_up = _raw_y_looks_like_up(sample)

    best_score = -1.0
    best_r = np.eye(3)
    best_name = "y_up"

    for name, r in _orientation_candidates():
        score = _score_y_up(sample, r)
        if name == "y_up" and y_already_up:
            score += 0.85
        if name == "z_up" and y_already_up:
            score -= 0.6
        if score > best_score:
            best_score = score
            best_r = r
            best_name = name

    return best_r, best_name


def _raw_y_looks_like_up(sample: np.ndarray) -> bool:
    y_span = float(np.percentile(sample[:, 1], 95) - np.percentile(sample[:, 1], 5))
    x_span = float(np.percentile(sample[:, 0], 95) - np.percentile(sample[:, 0], 5))
    z_span = float(np.percentile(sample[:, 2], 95) - np.percentile(sample[:, 2], 5))
    if y_span < 1e-6:
        return False
    return max(x_span, z_span) / y_span > 1.15


def _score_y_up(sample: np.ndarray, r: np.ndarray) -> float:
    pts = (r @ sample.T).T
    y = pts[:, 1]
    y_lo, y_hi = np.percentile(y, 5), np.percentile(y, 95)
    height = y_hi - y_lo
    if height < 1e-6:
        return 0.0

    x_span = np.percentile(pts[:, 0], 95) - np.percentile(pts[:, 0], 5)
    z_span = np.percentile(pts[:, 2], 95) - np.percentile(pts[:, 2], 5)
    horiz = max(x_span, z_span)
    aspect = horiz / height

    floor_band = y_lo + height * 0.1
    floor_pts = pts[y <= floor_band]
    floor_ratio = len(floor_pts) / max(len(pts), 1)

    median_frac = (float(np.median(y)) - y_lo) / height
    floor_at_bottom = min(1.0, max(0.0, (median_frac - 0.25) * 2.0))

    return aspect * 0.45 + floor_ratio * 1.2 + floor_at_bottom * 0.9


def _estimate_yaw(sample: np.ndarray, r0: np.ndarray, pivot: np.ndarray) -> float:
    pts = _apply_rotation(sample, r0, pivot)
    y_cut = np.percentile(pts[:, 1], 25)
    band = pts[pts[:, 1] <= y_cut + 0.5]
    if len(band) < 50:
        band = pts

    xz = band[:, [0, 2]]
    xz -= xz.mean(axis=0)
    cov = xz.T @ xz / max(len(xz), 1)
    _, vecs = np.linalg.eigh(cov)
    major = vecs[:, 1]
    yaw = math.atan2(float(major[1]), float(major[0]))
    # Snap near 90° multiples for rectangular rooms
    snap = round(yaw / (math.pi / 2)) * (math.pi / 2)
    if abs(yaw - snap) < math.radians(12):
        yaw = snap
    return yaw


def _estimate_metric_scale(sample: np.ndarray, rotation: np.ndarray, pivot: np.ndarray) -> float:
    pts = _apply_rotation(sample, rotation, pivot)
    height = float(np.percentile(pts[:, 1], 95) - np.percentile(pts[:, 1], 5))
    if height < 1e-6:
        return 1.0
    if 1.5 <= height <= 5.0:
        return 1.0
    return TARGET_ROOM_HEIGHT_M / height


def _rotation_y(angle: float) -> np.ndarray:
    c, s = math.cos(angle), math.sin(angle)
    return np.array([[c, 0.0, s], [0.0, 1.0, 0.0], [-s, 0.0, c]], dtype=np.float64)


def _apply_rotation(points: np.ndarray, rotation: np.ndarray, pivot: np.ndarray) -> np.ndarray:
    return (rotation @ (points - pivot).T).T + pivot


def _write_ply_binary(points: np.ndarray, colors: np.ndarray) -> bytes:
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

    body = bytearray()
    for i in range(n):
        x, y, z = points[i]
        r, g, b = colors[i]
        body.extend(struct.pack("<fff", float(x), float(y), float(z)))
        body.extend(struct.pack("<BBB", int(r * 255), int(g * 255), int(b * 255)))
    return header + bytes(body)

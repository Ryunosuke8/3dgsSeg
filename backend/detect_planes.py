from __future__ import annotations

import math
import random
from typing import Literal, TypedDict


PlaneType = Literal["floor", "ceiling", "wall"]


class DetectedPlane(TypedDict):
    type: PlaneType
    normal: list[float]
    d: float
    cx: float
    cy: float
    cz: float
    width: float
    height: float
    inlierCount: int


def _cross3(
    ax: float, ay: float, az: float,
    bx: float, by: float, bz: float,
) -> tuple[float, float, float]:
    return (
        ay * bz - az * by,
        az * bx - ax * bz,
        ax * by - ay * bx,
    )


def _ransac_plane(
    pts: list[tuple[float, float, float]],
    threshold: float,
    max_iter: int,
) -> tuple[float, float, float, float, list[int]] | None:
    n = len(pts)
    best_count = 0
    best_nx, best_ny, best_nz, best_d = 0.0, 1.0, 0.0, 0.0

    for _ in range(max_iter):
        i0 = random.randrange(n)
        i1 = random.randrange(n)
        i2 = random.randrange(n)
        if i1 == i0:
            i1 = (i1 + 1) % n
        if i2 == i0 or i2 == i1:
            i2 = (i2 + 2) % n

        x0, y0, z0 = pts[i0]
        x1, y1, z1 = pts[i1]
        x2, y2, z2 = pts[i2]

        ax, ay, az = x1 - x0, y1 - y0, z1 - z0
        bx, by, bz = x2 - x0, y2 - y0, z2 - z0
        cnx, cny, cnz = _cross3(ax, ay, az, bx, by, bz)
        length = math.sqrt(cnx * cnx + cny * cny + cnz * cnz)
        if length < 1e-10:
            continue

        nx, ny, nz = cnx / length, cny / length, cnz / length
        d = nx * x0 + ny * y0 + nz * z0

        count = 0
        for x, y, z in pts:
            if abs(nx * x + ny * y + nz * z - d) < threshold:
                count += 1

        if count > best_count:
            best_count = count
            best_nx, best_ny, best_nz, best_d = nx, ny, nz, d

    min_inliers = max(30, int(n * 0.03))
    if best_count < min_inliers:
        return None

    inliers: list[int] = []
    for i, (x, y, z) in enumerate(pts):
        if abs(best_nx * x + best_ny * y + best_nz * z - best_d) < threshold:
            inliers.append(i)

    return best_nx, best_ny, best_nz, best_d, inliers


def detect_structural_planes(
    points: list[tuple[float, float, float]],
    max_rounds: int = 10,
    ransac_iter: int = 300,
) -> list[DetectedPlane]:
    total = len(points)
    if total < 100:
        return []

    min_x = min_y = min_z = math.inf
    max_x = max_y = max_z = -math.inf
    for x, y, z in points:
        min_x = min(min_x, x); max_x = max(max_x, x)
        min_y = min(min_y, y); max_y = max(max_y, y)
        min_z = min(min_z, z); max_z = max(max_z, z)

    diag = math.sqrt((max_x - min_x) ** 2 + (max_y - min_y) ** 2 + (max_z - min_z) ** 2)
    threshold = max(0.01, diag * 0.012)
    scene_middle_y = (min_y + max_y) / 2

    planes: list[DetectedPlane] = []
    active_idx = list(range(total))

    found_floor = False
    found_ceiling = False
    wall_count = 0

    for _ in range(max_rounds):
        n = len(active_idx)
        if n < max(50, int(total * 0.02)):
            break

        sub = [points[i] for i in active_idx]
        res = _ransac_plane(sub, threshold, ransac_iter)
        if not res:
            break

        nx, ny, nz, d, inliers = res
        abs_ny = abs(ny)

        inlier_set = {active_idx[i] for i in inliers}
        active_idx = [idx for idx in active_idx if idx not in inlier_set]

        plane_type: PlaneType | None = None
        if abs_ny > 0.82:
            mean_y = sum(sub[i][1] for i in inliers) / len(inliers)
            if not found_floor and mean_y <= scene_middle_y:
                plane_type = "floor"; found_floor = True
            elif not found_ceiling and mean_y > scene_middle_y:
                plane_type = "ceiling"; found_ceiling = True
            elif not found_floor:
                plane_type = "floor"; found_floor = True
            elif not found_ceiling:
                plane_type = "ceiling"; found_ceiling = True
        elif abs_ny < 0.3 and wall_count < 4:
            plane_type = "wall"
            wall_count += 1

        if plane_type is None:
            continue

        cx = sum(sub[i][0] for i in inliers) / len(inliers)
        cy = sum(sub[i][1] for i in inliers) / len(inliers)
        cz = sum(sub[i][2] for i in inliers) / len(inliers)
        k = len(inliers)

        if abs(nx) < 0.9:
            ux, uy, uz = _cross3(nx, ny, nz, 1.0, 0.0, 0.0)
        else:
            ux, uy, uz = _cross3(nx, ny, nz, 0.0, 1.0, 0.0)
        ul = math.sqrt(ux * ux + uy * uy + uz * uz)
        ux, uy, uz = ux / ul, uy / ul, uz / ul
        vx, vy, vz = _cross3(nx, ny, nz, ux, uy, uz)

        u_min = u_max = v_min = v_max = 0.0
        first = True
        for i in inliers:
            px = sub[i][0] - cx
            py = sub[i][1] - cy
            pz = sub[i][2] - cz
            u = px * ux + py * uy + pz * uz
            v = px * vx + py * vy + pz * vz
            if first:
                u_min = u_max = u
                v_min = v_max = v
                first = False
            else:
                u_min = min(u_min, u); u_max = max(u_max, u)
                v_min = min(v_min, v); v_max = max(v_max, v)

        planes.append({
            "type": plane_type,
            "normal": [nx, ny, nz],
            "d": d,
            "cx": cx, "cy": cy, "cz": cz,
            "width": max(0.05, u_max - u_min),
            "height": max(0.05, v_max - v_min),
            "inlierCount": k,
        })

        if found_floor and found_ceiling and wall_count >= 4:
            break

    return planes

from __future__ import annotations

import struct
from dataclasses import dataclass

TYPE_BYTES: dict[str, int] = {
    "char": 1, "uchar": 1, "int8": 1, "uint8": 1,
    "short": 2, "ushort": 2, "int16": 2, "uint16": 2,
    "int": 4, "uint": 4, "float": 4, "int32": 4, "uint32": 4,
    "double": 8, "float64": 8, "int64": 8, "uint64": 8,
}

STRUCT_FMT: dict[str, str] = {
    "char": "b", "int8": "b",
    "uchar": "B", "uint8": "B",
    "short": "h", "int16": "h",
    "ushort": "H", "uint16": "H",
    "int": "i", "int32": "i",
    "uint": "I", "uint32": "I",
    "float": "f", "float32": "f",
    "double": "d", "float64": "d",
}


@dataclass
class PropInfo:
    name: str
    type: str
    offset: int


def _find_header_end(data: bytes) -> int:
    limit = min(len(data) - 11, 65536)
    marker = b"end_header"
    for i in range(limit):
        if data[i:i + len(marker)] != marker:
            continue
        j = i + len(marker)
        if j < len(data) and data[j:j + 1] == b"\r":
            j += 1
        if j < len(data) and data[j:j + 1] == b"\n":
            j += 1
        return j
    return -1


def extract_ply_positions(data: bytes, max_points: int = 30_000) -> list[tuple[float, float, float]] | None:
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

    x_prop = next((p for p in props if p.name == "x"), None)
    y_prop = next((p for p in props if p.name == "y"), None)
    z_prop = next((p for p in props if p.name == "z"), None)
    if not x_prop or not y_prop or not z_prop:
        return None

    step = max(1, (vertex_count + max_points - 1) // max_points)
    body = memoryview(data)[header_end:]
    out: list[tuple[float, float, float]] = []

    for i in range(0, vertex_count, step):
        base = i * stride
        if base + stride > len(body):
            break
        chunk = body[base:base + stride]
        x = _read_prop(chunk, x_prop)
        y = _read_prop(chunk, y_prop)
        z = _read_prop(chunk, z_prop)
        out.append((x, y, z))

    return out or None


def _read_prop(chunk: memoryview, prop: PropInfo) -> float:
    fmt = STRUCT_FMT.get(prop.type)
    if not fmt:
        return 0.0
    size = struct.calcsize(fmt)
    return float(struct.unpack_from("<" + fmt, chunk, prop.offset)[0])

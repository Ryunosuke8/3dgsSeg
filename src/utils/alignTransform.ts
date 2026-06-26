import type { DetectedPlane } from './detectPlanes'

export type AlignTransform = {
  rotation: number[]  // 3x3 row-major: file -> Y-up oriented
  pivot: [number, number, number]
  detectedUp?: string
  yawDeg?: number
  metricScale?: number
  warnings?: string[]
}

function mat3MulVec3(m: number[], x: number, y: number, z: number): [number, number, number] {
  return [
    m[0] * x + m[1] * y + m[2] * z,
    m[3] * x + m[4] * y + m[5] * z,
    m[6] * x + m[7] * y + m[8] * z,
  ]
}

function mat3TransposeMulVec3(m: number[], x: number, y: number, z: number): [number, number, number] {
  return [
    m[0] * x + m[3] * y + m[6] * z,
    m[1] * x + m[4] * y + m[7] * z,
    m[2] * x + m[5] * y + m[8] * z,
  ]
}

/** file -> oriented Y-up: pivot + R * (p - pivot) */
export function fileToOriented(
  x: number, y: number, z: number,
  align: AlignTransform,
): [number, number, number] {
  const [px, py, pz] = align.pivot
  const dx = x - px
  const dy = y - py
  const dz = z - pz
  const [ox, oy, oz] = mat3MulVec3(align.rotation, dx, dy, dz)
  return [px + ox, py + oy, pz + oz]
}

/** oriented Y-up -> file (inverse rotation around pivot) */
export function orientedToFile(
  x: number, y: number, z: number,
  align: AlignTransform,
): [number, number, number] {
  const [px, py, pz] = align.pivot
  const dx = x - px
  const dy = y - py
  const dz = z - pz
  const [fx, fy, fz] = mat3TransposeMulVec3(align.rotation, dx, dy, dz)
  return [px + fx, py + fy, pz + fz]
}

export function transformPointsToOriented(
  pts: Float32Array,
  align: AlignTransform,
): Float32Array {
  const out = new Float32Array(pts.length)
  for (let i = 0; i < pts.length; i += 3) {
    const [ox, oy, oz] = fileToOriented(pts[i], pts[i + 1], pts[i + 2], align)
    out[i] = ox
    out[i + 1] = oy
    out[i + 2] = oz
  }
  return out
}

export function transformPlaneOrientedToFile(
  plane: DetectedPlane,
  align: AlignTransform,
): DetectedPlane {
  const [cx, cy, cz] = orientedToFile(plane.cx, plane.cy, plane.cz, align)
  const [nx, ny, nz] = mat3TransposeMulVec3(align.rotation, ...plane.normal)
  const len = Math.hypot(nx, ny, nz) || 1
  return {
    ...plane,
    cx, cy, cz,
    normal: [nx / len, ny / len, nz / len],
  }
}

export function isIdentityAlign(align: AlignTransform | null): boolean {
  if (!align) return true
  const r = align.rotation
  return (
    Math.abs(r[0] - 1) < 1e-4 && Math.abs(r[4] - 1) < 1e-4 && Math.abs(r[8] - 1) < 1e-4 &&
    Math.abs(r[1]) < 1e-4 && Math.abs(r[2]) < 1e-4 && Math.abs(r[3]) < 1e-4 &&
    Math.abs(r[5]) < 1e-4 && Math.abs(r[6]) < 1e-4 && Math.abs(r[7]) < 1e-4
  )
}

export const IDENTITY_ROTATION = [1, 0, 0, 0, 1, 0, 0, 0, 1]
export const ROT_Y_UP = IDENTITY_ROTATION
/** Z-up file -> Y-up display: (x,y,z)->(x,z,y)  ≈ +90° around X */
export const ROT_Z_TO_Y = [1, 0, 0, 0, 0, 1, 0, 1, 0]

export type UpAxisPreset = 'auto' | 'y_up' | 'z_up'

export function mat3Mul(a: number[], b: number[]): number[] {
  return [
    a[0]*b[0] + a[1]*b[3] + a[2]*b[6], a[0]*b[1] + a[1]*b[4] + a[2]*b[7], a[0]*b[2] + a[1]*b[5] + a[2]*b[8],
    a[3]*b[0] + a[4]*b[3] + a[5]*b[6], a[3]*b[1] + a[4]*b[4] + a[5]*b[7], a[3]*b[2] + a[4]*b[5] + a[5]*b[8],
    a[6]*b[0] + a[7]*b[3] + a[8]*b[6], a[6]*b[1] + a[7]*b[4] + a[8]*b[7], a[6]*b[2] + a[7]*b[5] + a[8]*b[8],
  ]
}

export function rotationMatrixAxis(axis: 'x' | 'y' | 'z', rad: number): number[] {
  const c = Math.cos(rad)
  const s = Math.sin(rad)
  if (axis === 'x') return [1, 0, 0, 0, c, -s, 0, s, c]
  if (axis === 'y') return [c, 0, s, 0, 1, 0, -s, 0, c]
  return [c, -s, 0, s, c, 0, 0, 0, 1]
}

export function combineRotations(manual: number[], base: number[]): number[] {
  return mat3Mul(manual, base)
}

/** True when raw PLY Y axis already looks like the vertical (room height along Y). */
export function rawYLooksLikeUp(pts: Float32Array): boolean {
  let minX = Infinity, maxX = -Infinity
  let minY = Infinity, maxY = -Infinity
  let minZ = Infinity, maxZ = -Infinity
  const step = Math.max(1, Math.floor(pts.length / 3 / 5000))
  for (let i = 0; i < pts.length; i += step * 3) {
    const x = pts[i], y = pts[i + 1], z = pts[i + 2]
    if (x < minX) minX = x; if (x > maxX) maxX = x
    if (y < minY) minY = y; if (y > maxY) maxY = y
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z
  }
  const ySpan = maxY - minY
  const horiz = Math.max(maxX - minX, maxZ - minZ)
  return ySpan > 1e-6 && horiz / ySpan > 1.15
}

export function sanitizeAutoAlign(align: AlignTransform, pts: Float32Array | null): AlignTransform {
  if (!pts || align.detectedUp !== 'z_up' || !rawYLooksLikeUp(pts)) return align
  console.warn('[Align] File looks Y-up already; skipping z_up auto rotation')
  return {
    ...align,
    rotation: [...ROT_Y_UP],
    detectedUp: 'y_up',
    warnings: [...(align.warnings ?? []), 'Auto z_up overridden: Y axis already vertical'],
  }
}

const ROT_Y_DOWN = [1, 0, 0, 0, -1, 0, 0, 0, 1]
const ROT_Z_DOWN = mat3Mul(ROT_Z_TO_Y, ROT_Y_DOWN)

const ORIENTATION_CANDIDATES: [string, number[]][] = [
  ['y_up', ROT_Y_UP],
  ['y_down', ROT_Y_DOWN],
  ['z_up', ROT_Z_TO_Y],
  ['z_down', ROT_Z_DOWN],
]

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0
  const idx = (sorted.length - 1) * p
  const lo = Math.floor(idx)
  const hi = Math.ceil(idx)
  if (lo === hi) return sorted[lo]
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo)
}

function subsamplePoints(pts: Float32Array, maxPoints: number): Float32Array {
  const n = pts.length / 3
  if (n <= maxPoints) return pts
  const step = Math.ceil(n / maxPoints)
  const out = new Float32Array(Math.ceil(n / step) * 3)
  let w = 0
  for (let i = 0; i < n; i += step) {
    out[w++] = pts[i * 3]
    out[w++] = pts[i * 3 + 1]
    out[w++] = pts[i * 3 + 2]
  }
  return out.subarray(0, w)
}

function computePivot(pts: Float32Array): [number, number, number] {
  let minX = Infinity, maxX = -Infinity
  let minY = Infinity, maxY = -Infinity
  let minZ = Infinity, maxZ = -Infinity
  for (let i = 0; i < pts.length; i += 3) {
    const x = pts[i], y = pts[i + 1], z = pts[i + 2]
    if (x < minX) minX = x; if (x > maxX) maxX = x
    if (y < minY) minY = y; if (y > maxY) maxY = y
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z
  }
  return [(minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5]
}

function transformSample(sample: Float32Array, r: number[], pivot: [number, number, number]): Float32Array {
  const out = new Float32Array(sample.length)
  const [px, py, pz] = pivot
  for (let i = 0; i < sample.length; i += 3) {
    const dx = sample[i] - px
    const dy = sample[i + 1] - py
    const dz = sample[i + 2] - pz
    const [ox, oy, oz] = mat3MulVec3(r, dx, dy, dz)
    out[i] = ox + px
    out[i + 1] = oy + py
    out[i + 2] = oz + pz
  }
  return out
}

function scoreYUp(sample: Float32Array, r: number[], pivot: [number, number, number]): number {
  const pts = transformSample(sample, r, pivot)
  const ys: number[] = []
  const xs: number[] = []
  const zs: number[] = []
  for (let i = 0; i < pts.length; i += 3) {
    xs.push(pts[i])
    ys.push(pts[i + 1])
    zs.push(pts[i + 2])
  }
  xs.sort((a, b) => a - b)
  ys.sort((a, b) => a - b)
  zs.sort((a, b) => a - b)
  const yLo = percentile(ys, 0.05)
  const yHi = percentile(ys, 0.95)
  const height = yHi - yLo
  if (height < 1e-6) return 0

  const xSpan = percentile(xs, 0.95) - percentile(xs, 0.05)
  const zSpan = percentile(zs, 0.95) - percentile(zs, 0.05)
  const horiz = Math.max(xSpan, zSpan)
  const aspect = horiz / height

  const floorBand = yLo + height * 0.1
  let floorCount = 0
  for (const y of ys) {
    if (y <= floorBand) floorCount++
  }
  const floorRatio = floorCount / ys.length

  const medianY = percentile(ys, 0.5)
  const medianFrac = (medianY - yLo) / height
  const floorAtBottom = Math.min(1, Math.max(0, (medianFrac - 0.25) * 2))

  return aspect * 0.45 + floorRatio * 1.2 + floorAtBottom * 0.9
}

function detectUpRotation(sample: Float32Array, pivot: [number, number, number]): [number[], string] {
  const yAlreadyUp = rawYLooksLikeUp(sample)
  let bestScore = -1
  let bestR = ROT_Y_UP
  let bestName = 'y_up'

  for (const [name, r] of ORIENTATION_CANDIDATES) {
    let score = scoreYUp(sample, r, pivot)
    if (name === 'y_up' && yAlreadyUp) score += 0.85
    if (name === 'z_up' && yAlreadyUp) score -= 0.6
    if (score > bestScore) {
      bestScore = score
      bestR = r
      bestName = name
    }
  }
  return [bestR, bestName]
}

function estimateYaw(sample: Float32Array, r0: number[], pivot: [number, number, number]): number {
  const pts = transformSample(sample, r0, pivot)
  const ys: number[] = []
  for (let i = 0; i < pts.length; i += 3) ys.push(pts[i + 1])
  ys.sort((a, b) => a - b)
  const yCut = percentile(ys, 0.25)

  const xz: [number, number][] = []
  for (let i = 0; i < pts.length; i += 3) {
    if (pts[i + 1] <= yCut + 0.5) xz.push([pts[i], pts[i + 2]])
  }
  const band = xz.length >= 50 ? xz : []
  if (band.length === 0) {
    for (let i = 0; i < pts.length; i += 3) band.push([pts[i], pts[i + 2]])
  }

  let mx = 0, my = 0
  for (const [x, z] of band) { mx += x; my += z }
  mx /= band.length
  my /= band.length

  let c00 = 0, c01 = 0, c11 = 0
  for (const [x, z] of band) {
    const dx = x - mx, dy = z - my
    c00 += dx * dx
    c01 += dx * dy
    c11 += dy * dy
  }
  c00 /= band.length
  c01 /= band.length
  c11 /= band.length

  const trace = c00 + c11
  const det = c00 * c11 - c01 * c01
  const disc = Math.max(0, trace * trace * 0.25 - det)
  const l1 = trace * 0.5 + Math.sqrt(disc)
  const vx = c01
  const vy = l1 - c00
  const len = Math.hypot(vx, vy) || 1
  let yaw = Math.atan2(vy / len, vx / len)
  const snap = Math.round(yaw / (Math.PI / 2)) * (Math.PI / 2)
  if (Math.abs(yaw - snap) < (12 * Math.PI) / 180) yaw = snap
  return yaw
}

/** Detect display orientation from PLY positions (frontend-only, no backend). */
export function detectAutoAlign(pts: Float32Array): AlignTransform {
  const pivot = computePivot(pts)
  const sample = subsamplePoints(pts, 50_000)
  const [r0, detectedUp] = detectUpRotation(sample, pivot)
  const yaw = estimateYaw(sample, r0, pivot)
  const rYaw = rotationMatrixAxis('y', -yaw)
  const rotation = combineRotations(rYaw, r0)

  let align: AlignTransform = {
    rotation,
    pivot,
    detectedUp,
    yawDeg: (yaw * 180) / Math.PI,
  }
  align = sanitizeAutoAlign(align, pts)
  console.log(`[Align] auto: up=${align.detectedUp} yaw=${align.yawDeg?.toFixed(1)}°`)
  return align
}

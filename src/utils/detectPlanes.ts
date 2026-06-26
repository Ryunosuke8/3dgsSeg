export type PlaneType = 'floor' | 'ceiling' | 'wall'

export interface DetectedPlane {
  type: PlaneType
  normal: [number, number, number]
  d: number
  cx: number
  cy: number
  cz: number
  width: number
  height: number
  inlierCount: number
}

/** Oriented bounding box for a detected object (e.g. SpatialLM Bbox), Z-up file frame. */
export interface DetectedObject {
  cls: string
  cx: number
  cy: number
  cz: number
  angle: number
  sx: number
  sy: number
  sz: number
}

function cross3(
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
): [number, number, number] {
  return [ay*bz - az*by, az*bx - ax*bz, ax*by - ay*bx]
}

function ransacPlane(
  pts: Float32Array,
  n: number,
  threshold: number,
  maxIter: number,
): { nx: number; ny: number; nz: number; d: number; inliers: number[] } | null {
  let bestCount = 0
  let bestNx = 0, bestNy = 1, bestNz = 0, bestD = 0

  for (let iter = 0; iter < maxIter; iter++) {
    let i0 = (Math.random() * n) | 0
    let i1 = (Math.random() * n) | 0
    let i2 = (Math.random() * n) | 0
    if (i1 === i0) i1 = (i1 + 1) % n
    if (i2 === i0 || i2 === i1) i2 = (i2 + 2) % n

    const ax = pts[i1*3]   - pts[i0*3]
    const ay = pts[i1*3+1] - pts[i0*3+1]
    const az = pts[i1*3+2] - pts[i0*3+2]
    const bx = pts[i2*3]   - pts[i0*3]
    const by = pts[i2*3+1] - pts[i0*3+1]
    const bz = pts[i2*3+2] - pts[i0*3+2]

    const [cnx, cny, cnz] = cross3(ax, ay, az, bx, by, bz)
    const len = Math.sqrt(cnx*cnx + cny*cny + cnz*cnz)
    if (len < 1e-10) continue

    const nx = cnx/len, ny = cny/len, nz = cnz/len
    const d  = nx*pts[i0*3] + ny*pts[i0*3+1] + nz*pts[i0*3+2]

    let count = 0
    for (let i = 0; i < n; i++) {
      if (Math.abs(nx*pts[i*3] + ny*pts[i*3+1] + nz*pts[i*3+2] - d) < threshold) count++
    }

    if (count > bestCount) {
      bestCount = count
      bestNx = nx; bestNy = ny; bestNz = nz; bestD = d
    }
  }

  const minInliers = Math.max(30, n * 0.03)
  if (bestCount < minInliers) return null

  const inliers: number[] = []
  for (let i = 0; i < n; i++) {
    if (Math.abs(bestNx*pts[i*3] + bestNy*pts[i*3+1] + bestNz*pts[i*3+2] - bestD) < threshold) {
      inliers.push(i)
    }
  }

  return { nx: bestNx, ny: bestNy, nz: bestNz, d: bestD, inliers }
}

export function detectStructuralPlanes(
  pts: Float32Array,
  maxRounds = 10,
  ransacIter = 300,
): DetectedPlane[] {
  const total = pts.length / 3
  if (total < 100) return []

  let minX = Infinity, minY = Infinity, minZ = Infinity
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
  for (let i = 0; i < total; i++) {
    const x = pts[i*3], y = pts[i*3+1], z = pts[i*3+2]
    if (x < minX) minX = x; if (x > maxX) maxX = x
    if (y < minY) minY = y; if (y > maxY) maxY = y
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z
  }
  const diag = Math.sqrt((maxX-minX)**2 + (maxY-minY)**2 + (maxZ-minZ)**2)
  const threshold = Math.max(0.01, diag * 0.012)
  const sceneMiddleY = (minY + maxY) / 2

  const planes: DetectedPlane[] = []
  let activeIdx = Int32Array.from({ length: total }, (_, i) => i)

  let foundFloor = false
  let foundCeiling = false
  let wallCount = 0

  for (let round = 0; round < maxRounds; round++) {
    const n = activeIdx.length
    if (n < Math.max(50, total * 0.02)) break

    const sub = new Float32Array(n * 3)
    for (let i = 0; i < n; i++) {
      const src = activeIdx[i] * 3
      sub[i*3] = pts[src]; sub[i*3+1] = pts[src+1]; sub[i*3+2] = pts[src+2]
    }

    const res = ransacPlane(sub, n, threshold, ransacIter)
    if (!res) break

    const { nx, ny, nz, d, inliers } = res
    const absNY = Math.abs(ny)

    // Remove inliers regardless of plane type (to make progress)
    const inlierSet = new Set(inliers.map(i => activeIdx[i]))
    const next: number[] = []
    for (let i = 0; i < n; i++) {
      if (!inlierSet.has(activeIdx[i])) next.push(activeIdx[i])
    }
    activeIdx = new Int32Array(next)

    // Classify
    let type: PlaneType | null = null
    if (absNY > 0.82) {
      let meanY = 0
      for (const i of inliers) meanY += sub[i*3+1]
      meanY /= inliers.length
      if (!foundFloor && meanY <= sceneMiddleY) { type = 'floor'; foundFloor = true }
      else if (!foundCeiling && meanY > sceneMiddleY) { type = 'ceiling'; foundCeiling = true }
      else if (!foundFloor) { type = 'floor'; foundFloor = true }
      else if (!foundCeiling) { type = 'ceiling'; foundCeiling = true }
    } else if (absNY < 0.3 && wallCount < 4) {
      type = 'wall'
      wallCount++
    }

    if (!type) continue

    // Centroid
    let cx = 0, cy = 0, cz = 0
    for (const i of inliers) { cx += sub[i*3]; cy += sub[i*3+1]; cz += sub[i*3+2] }
    const k = inliers.length
    cx /= k; cy /= k; cz /= k

    // Tangent frame
    let ux: number, uy: number, uz: number
    if (Math.abs(nx) < 0.9) {
      const [a, b, c] = cross3(nx, ny, nz, 1, 0, 0)
      const l = Math.sqrt(a*a + b*b + c*c)
      ux = a/l; uy = b/l; uz = c/l
    } else {
      const [a, b, c] = cross3(nx, ny, nz, 0, 1, 0)
      const l = Math.sqrt(a*a + b*b + c*c)
      ux = a/l; uy = b/l; uz = c/l
    }
    const [vx, vy, vz] = cross3(nx, ny, nz, ux, uy, uz)

    let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity
    for (const i of inliers) {
      const px = sub[i*3]-cx, py = sub[i*3+1]-cy, pz = sub[i*3+2]-cz
      const u = px*ux + py*uy + pz*uz
      const v = px*vx + py*vy + pz*vz
      if (u < uMin) uMin = u; if (u > uMax) uMax = u
      if (v < vMin) vMin = v; if (v > vMax) vMax = v
    }

    planes.push({
      type,
      normal: [nx, ny, nz],
      d,
      cx, cy, cz,
      width:  Math.max(0.05, uMax - uMin),
      height: Math.max(0.05, vMax - vMin),
      inlierCount: k,
    })

    if (foundFloor && foundCeiling && wallCount >= 4) break
  }

  return planes
}

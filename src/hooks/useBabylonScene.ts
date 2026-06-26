import { useEffect, useRef, useCallback } from 'react'
import {
  Engine,
  Scene,
  ArcRotateCamera,
  Vector3,
  Matrix,
  Color3,
  Color4,
  GaussianSplattingMesh,
  MeshBuilder,
  StandardMaterial,
  Quaternion,
  Mesh,
  LinesMesh,
  TransformNode,
} from '@babylonjs/core'
import { subsamplePLY } from '../utils/subsamplePLY'
import { extractPLYPositions } from '../utils/extractPLYPositions'
import { detectStructuralPlanes, type DetectedPlane, type DetectedObject } from '../utils/detectPlanes'
import { detectPlanesOnBackend, type DetectSource } from '../utils/backendApi'
import { setupSceneEnvironment, type SceneEnvironment } from '../utils/babylonSceneEnvironment'

export type { DetectedPlane, DetectedObject, DetectSource }

/** One toggleable category in the detection list (a plane type or an object class). */
export interface DetectionGroup {
  key: string
  kind: 'plane' | 'object'
  label: string
  count: number
  color: [number, number, number]
}

export interface DetectionResult {
  groups: DetectionGroup[]
  source: DetectSource
}

const PLANE_LABEL: Record<string, string> = { floor: '床', ceiling: '天井', wall: '壁' }

const round4 = (n: number) => Math.round(n * 1e4) / 1e4

const PLANE_STYLE: Record<string, [number, number, number, number]> = {
  floor:   [0.20, 0.50, 1.00, 0.30],
  ceiling: [1.00, 0.35, 0.25, 0.28],
  wall:    [0.25, 0.85, 0.45, 0.22],
}

function buildPlaneMesh(plane: DetectedPlane, scene: Scene): Mesh {
  const { type, normal: [nx, ny, nz], cx, cy, cz, width, height } = plane

  const mesh = MeshBuilder.CreatePlane(`plane_${type}`, {
    width,
    height,
    sideOrientation: Mesh.DOUBLESIDE,
  }, scene)

  // Rotate default normal (0,0,1) to detected normal using half-vector quaternion
  const dot = nz // dot((0,0,1), (nx,ny,nz))
  if (dot > 1 - 1e-6) {
    mesh.rotationQuaternion = Quaternion.Identity()
  } else if (dot < -1 + 1e-6) {
    // 180° around X axis
    mesh.rotationQuaternion = new Quaternion(1, 0, 0, 0)
  } else {
    // cross((0,0,1), (nx,ny,nz)) = (-ny, nx, 0)
    const q = new Quaternion(-ny, nx, 0, 1 + dot)
    q.normalize()
    mesh.rotationQuaternion = q
  }
  mesh.position = new Vector3(cx, cy, cz)

  const [r, g, b, alpha] = PLANE_STYLE[type]
  const mat = new StandardMaterial(`mat_${type}_${Math.random()}`, scene)
  mat.diffuseColor  = new Color3(r, g, b)
  mat.emissiveColor = new Color3(r * 0.55, g * 0.55, b * 0.55)
  mat.alpha         = alpha
  mat.backFaceCulling = false
  mesh.material = mat

  return mesh
}

/** Deterministic vivid color per object class (so toggling stays consistent). */
function colorForClass(cls: string): Color3 {
  let h = 0
  for (let i = 0; i < cls.length; i++) h = (Math.imul(h, 31) + cls.charCodeAt(i)) >>> 0
  const hue = h % 360
  return Color3.FromHSV(hue, 0.62, 1.0)
}

function buildObjectMesh(obj: DetectedObject, scene: Scene): Mesh {
  const box = MeshBuilder.CreateBox(`obj_${obj.cls}`, {
    width:  Math.max(obj.sx, 0.02),
    height: Math.max(obj.sy, 0.02),
    depth:  Math.max(obj.sz, 0.02),
  }, scene)

  box.position = new Vector3(obj.cx, obj.cy, obj.cz)
  // angle_z is yaw about the (Z-up) up axis, in radians. Parent rotates Z-up -> Y-up.
  box.rotation = new Vector3(0, 0, obj.angle)

  const col = colorForClass(obj.cls)
  const mat = new StandardMaterial(`omat_${obj.cls}_${Math.random()}`, scene)
  mat.diffuseColor    = col
  mat.emissiveColor   = col.scale(0.5)
  mat.alpha           = 0.14
  mat.backFaceCulling = false
  box.material   = mat
  box.isPickable = false

  box.enableEdgesRendering()
  box.edgesWidth = 6.0
  box.edgesColor = new Color4(col.r, col.g, col.b, 1)

  return box
}

const SCALE_MIN = 0.001
const SCALE_MAX = 1000

type ConvertedSplat = Awaited<ReturnType<typeof GaussianSplattingMesh.ConvertPLYWithSHToSplatAsync>>

/**
 * 点群は z-up だが Babylon は y-up。X軸まわりに -90° 回すことで
 * 点群の +Z(上) を Babylon の +Y(上) に一致させる。
 */
const Z_UP_TO_Y_UP_ROTATION = new Vector3(-Math.PI / 2, 0, 0)

/**
 * Babylon's GaussianSplattingMesh negates the splat's Y on load
 * (`y = -fBuffer[...]`), so the rendered splat is mirrored across the X-Z plane
 * relative to the raw PLY coords. Detection meshes (boxes/planes) are placed
 * from those raw PLY coords, so we mirror their parent on Y to line them up with
 * the splat. A negative-Y scale is a true reflection, so it fixes positions,
 * wall normals, and box yaw all at once.
 */
const detectionScaling = (s: number) => new Vector3(s, -s, s)

export function useBabylonScene(
  canvasRef: React.RefObject<HTMLCanvasElement | null>,
  onCtrlScroll?: (scale: number) => void,
) {
  const engineRef       = useRef<Engine | null>(null)
  const sceneRef        = useRef<Scene | null>(null)
  const cameraRef       = useRef<ArcRotateCamera | null>(null)
  const splatRef        = useRef<GaussianSplattingMesh | null>(null)
  const scaleRef        = useRef(1)
  const qualityRef      = useRef(1.0)
  const plyFileRef      = useRef<File | null>(null)
  const onCtrlScrollRef = useRef(onCtrlScroll)
  const pointsRef       = useRef<Float32Array | null>(null)
  const planesParentRef = useRef<TransformNode | null>(null)
  const detectionGroupsRef = useRef<Map<string, Mesh[]>>(new Map())
  const lastDetectionRef = useRef<{ source: DetectSource; raw?: string } | null>(null)
  const envRef          = useRef<SceneEnvironment | null>(null)
  const shEnabledRef    = useRef(true)
  const convertedRef    = useRef<ConvertedSplat | null>(null)

  useEffect(() => { onCtrlScrollRef.current = onCtrlScroll }, [onCtrlScroll])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return

    const engine = new Engine(canvas, true, {
      preserveDrawingBuffer: true,
      stencil: true,
      antialias: true,
    })
    engineRef.current = engine

    const scene = new Scene(engine)
    sceneRef.current = scene

    const camera = new ArcRotateCamera('camera', -Math.PI / 2, Math.PI / 3, 5, Vector3.Zero(), scene)
    camera.attachControl(canvas, true)
    camera.lowerRadiusLimit     = 0.1
    camera.upperRadiusLimit     = 500
    camera.wheelDeltaPercentage = 0.01
    camera.minZ = 0.01
    cameraRef.current = camera

    envRef.current = setupSceneEnvironment(scene, camera)

    const handleWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return
      e.preventDefault()
      const direction = e.deltaY > 0 ? -1 : 1
      const factor = Math.pow(2, direction * 0.1)
      const newScale = Math.max(SCALE_MIN, Math.min(SCALE_MAX, scaleRef.current * factor))
      scaleRef.current = newScale
      const splat = splatRef.current
      if (splat) splat.scaling = new Vector3(newScale, newScale, newScale)
      const parent = planesParentRef.current
      if (parent) parent.scaling = detectionScaling(newScale)
      onCtrlScrollRef.current?.(newScale)
    }
    canvas.addEventListener('wheel', handleWheel, { passive: false })

    const resizeObserver = new ResizeObserver(() => engine.resize())
    resizeObserver.observe(canvas)

    engine.runRenderLoop(() => scene.render())

    return () => {
      canvas.removeEventListener('wheel', handleWheel)
      resizeObserver.disconnect()
      engine.stopRenderLoop()
      planesParentRef.current?.dispose()
      planesParentRef.current = null
      envRef.current?.dispose()
      envRef.current = null
      scene.dispose()
      engine.dispose()
      engineRef.current = null
      sceneRef.current  = null
      cameraRef.current = null
      splatRef.current  = null
    }
  }, [canvasRef])

  const setScale = useCallback((value: number) => {
    const clamped = Math.max(SCALE_MIN, Math.min(SCALE_MAX, value))
    scaleRef.current = clamped
    const splat = splatRef.current
    if (splat) splat.scaling = new Vector3(clamped, clamped, clamped)
    const parent = planesParentRef.current
    if (parent) parent.scaling = detectionScaling(clamped)
  }, [])

  const setQuality = useCallback(async (
    ratio: number,
    onProgress?: (label: string) => void,
  ) => {
    qualityRef.current = ratio

    const file = plyFileRef.current
    const scene = sceneRef.current
    if (!file || !scene) return

    if (splatRef.current) {
      splatRef.current.dispose()
      splatRef.current = null
    }

    onProgress?.('ファイル読み込み中...')
    const buffer = await file.arrayBuffer()

    onProgress?.('スプラット間引き中...')
    const processBuffer = ratio < 1.0 ? subsamplePLY(buffer, ratio) : buffer

    onProgress?.('PLY データ変換中...')
    const converted = await GaussianSplattingMesh.ConvertPLYWithSHToSplatAsync(processBuffer)
    convertedRef.current = converted

    onProgress?.('GPU テクスチャ生成中...')
    const splat = new GaussianSplattingMesh('splat', null, scene, true)
    await splat.updateDataAsync(converted.buffer, shEnabledRef.current ? (converted.sh ?? undefined) : undefined)
    splat.rotation = Z_UP_TO_Y_UP_ROTATION.clone()
    splatRef.current = splat

    if (scaleRef.current !== 1) {
      splat.scaling = new Vector3(scaleRef.current, scaleRef.current, scaleRef.current)
    }
  }, [])

  const getSplatCount = useCallback(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (splatRef.current as any)?.splatCount ?? 0
  }, [])

  /** 現在の表示スケールでのワールド実寸 (m): x=幅, y=高さ, z=奥行 */
  const getDimensions = useCallback((): { x: number; y: number; z: number } | null => {
    const splat = splatRef.current
    if (!splat) return null
    splat.computeWorldMatrix(true)
    const bounds = splat.getHierarchyBoundingVectors()
    const size = bounds.max.subtract(bounds.min)
    return { x: size.x, y: size.y, z: size.z }
  }, [])

  const loadFile = useCallback(async (
    file: File,
    onProgress?: (label: string) => void,
  ) => {
    const scene = sceneRef.current
    if (!scene) throw new Error('Scene not initialized')

    plyFileRef.current = file

    if (splatRef.current) {
      splatRef.current.dispose()
      splatRef.current = null
    }

    // Clear old detected planes
    if (planesParentRef.current) {
      planesParentRef.current.getChildMeshes().forEach(m => m.dispose())
    }
    pointsRef.current = null

    scaleRef.current = 1

    onProgress?.('ファイル読み込み中...')
    const buffer = await file.arrayBuffer()

    pointsRef.current = extractPLYPositions(buffer)

    const quality = qualityRef.current
    if (quality < 1.0) {
      onProgress?.('スプラット間引き中...')
    }
    const processBuffer = quality < 1.0 ? subsamplePLY(buffer, quality) : buffer

    onProgress?.('PLY データ変換中...')
    const converted = await GaussianSplattingMesh.ConvertPLYWithSHToSplatAsync(processBuffer)
    convertedRef.current = converted

    onProgress?.('GPU テクスチャ生成中...')
    const splat = new GaussianSplattingMesh('splat', null, scene, true)
    await splat.updateDataAsync(converted.buffer, shEnabledRef.current ? (converted.sh ?? undefined) : undefined)
    splat.rotation = Z_UP_TO_Y_UP_ROTATION.clone()
    splatRef.current = splat

    const camera = cameraRef.current
    if (camera) {
      splat.computeWorldMatrix(true)
      const bounds = splat.getHierarchyBoundingVectors()
      const center = bounds.min.add(bounds.max).scale(0.5)
      const size   = bounds.max.subtract(bounds.min)
      const maxDim = Math.max(size.x, size.y, size.z, 0.1)

      camera.target = center
      camera.radius = maxDim * 1.8
      camera.alpha  = -Math.PI / 2
      camera.beta   = Math.PI / 3
    }
  }, [])

  const resetCamera = useCallback(() => {
    const camera = cameraRef.current
    if (!camera) return
    camera.alpha  = -Math.PI / 2
    camera.beta   = Math.PI / 3
    camera.radius = 5
    camera.target = Vector3.Zero()
  }, [])

  const detectPlanes = useCallback(async (): Promise<DetectionResult | null> => {
    const pts   = pointsRef.current
    const scene = sceneRef.current
    if (!pts || !scene) return null

    // Dispose previous detection meshes
    if (planesParentRef.current) {
      planesParentRef.current.getChildMeshes().forEach(m => m.dispose())
    } else {
      planesParentRef.current = new TransformNode('planesRoot', scene)
    }
    detectionGroupsRef.current.clear()
    const parent = planesParentRef.current
    const s = scaleRef.current
    parent.scaling = detectionScaling(s)
    parent.rotation = Z_UP_TO_Y_UP_ROTATION.clone()

    let planes: DetectedPlane[] = []
    let objects: DetectedObject[] = []
    let source: DetectSource = 'local'
    let raw: string | undefined
    const file = plyFileRef.current
    if (file) {
      const backend = await detectPlanesOnBackend(file, scaleRef.current)
      if (backend && (backend.planes.length > 0 || backend.objects.length > 0)) {
        planes = backend.planes
        objects = backend.objects
        source = backend.source
        raw = backend.raw
      }
    }
    if (planes.length === 0 && objects.length === 0) {
      console.log('[Plane detection] Using local RANSAC')
      planes = detectStructuralPlanes(pts)
      source = 'local'
    }

    const groupsMap = detectionGroupsRef.current
    const addToGroup = (key: string, mesh: Mesh) => {
      mesh.parent = parent
      const arr = groupsMap.get(key)
      if (arr) arr.push(mesh)
      else groupsMap.set(key, [mesh])
    }

    const groups: DetectionGroup[] = []
    const ensureGroup = (
      key: string, kind: 'plane' | 'object', label: string, color: [number, number, number],
    ) => {
      let g = groups.find(x => x.key === key)
      if (!g) {
        g = { key, kind, label, count: 0, color }
        groups.push(g)
      }
      g.count++
    }

    for (const plane of planes) {
      const mesh = buildPlaneMesh(plane, scene)
      addToGroup(`plane:${plane.type}`, mesh)
      const [r, g, b] = PLANE_STYLE[plane.type] ?? [0.6, 0.6, 0.6, 1]
      ensureGroup(
        `plane:${plane.type}`, 'plane', PLANE_LABEL[plane.type] ?? plane.type,
        [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)],
      )
    }

    for (const obj of objects) {
      const mesh = buildObjectMesh(obj, scene)
      addToGroup(`object:${obj.cls}`, mesh)
      const c = colorForClass(obj.cls)
      ensureGroup(
        `object:${obj.cls}`, 'object', obj.cls,
        [Math.round(c.r * 255), Math.round(c.g * 255), Math.round(c.b * 255)],
      )
    }

    // Planes first, then object classes (alphabetical) for a stable list order.
    groups.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'plane' ? -1 : 1
      return a.label.localeCompare(b.label)
    })

    lastDetectionRef.current = groups.length > 0 ? { source, raw } : null
    return groups.length > 0 ? { groups, source } : null
  }, [])

  const getDetectionExport = useCallback((): { json: string; raw: string | null } | null => {
    const groupsMap = detectionGroupsRef.current
    const last = lastDetectionRef.current
    if (groupsMap.size === 0) return null

    const objects: Array<Record<string, unknown>> = []
    const planes: Array<Record<string, unknown>> = []

    groupsMap.forEach((meshes, key) => {
      const sep = key.indexOf(':')
      const kind = key.slice(0, sep)
      const label = key.slice(sep + 1)
      for (const m of meshes) {
        m.computeWorldMatrix(true)
        const half = m.getBoundingInfo().boundingBox.extendSize // local half-size
        const p = m.position // parent-local = file (Z-up) coords
        if (kind === 'object') {
          objects.push({
            class: label,
            center: [round4(p.x), round4(p.y), round4(p.z)],
            size: [round4(half.x * 2), round4(half.y * 2), round4(half.z * 2)],
            angle: round4(m.rotation.z),
          })
        } else {
          planes.push({
            type: label,
            center: [round4(p.x), round4(p.y), round4(p.z)],
            size: [round4(half.x * 2), round4(half.y * 2)],
          })
        }
      }
    })

    const json = JSON.stringify({
      source: last?.source ?? 'unknown',
      frame: 'file Z-up (editor applies Z-up→Y-up + scale for display)',
      scale: scaleRef.current,
      counts: { planes: planes.length, objects: objects.length },
      planes,
      objects,
    }, null, 2)

    return { json, raw: last?.raw ?? null }
  }, [])

  const setDetectionVisibility = useCallback((key: string, visible: boolean) => {
    detectionGroupsRef.current.get(key)?.forEach(m => m.setEnabled(visible))
  }, [])

  const setAllDetectionVisibility = useCallback((visible: boolean) => {
    detectionGroupsRef.current.forEach(meshes => meshes.forEach(m => m.setEnabled(visible)))
  }, [])

  const beginScaleMeasure = useCallback((handlers: {
    onUpdate?: (lengthWorld: number, axis: 'x' | 'y' | 'z') => void
    onComplete?: (newScale: number) => void
    onCancel?: () => void
  }) => {
    const scene  = sceneRef.current
    const camera = cameraRef.current
    const canvas = canvasRef.current
    const engine = engineRef.current
    if (!scene || !camera || !canvas || !engine) return () => {}

    const AXES: { key: 'x' | 'y' | 'z'; dir: Vector3; color: Color3 }[] = [
      { key: 'x', dir: new Vector3(1, 0, 0), color: new Color3(0.95, 0.35, 0.35) },
      { key: 'y', dir: new Vector3(0, 1, 0), color: new Color3(0.45, 0.90, 0.50) },
      { key: 'z', dir: new Vector3(0, 0, 1), color: new Color3(0.40, 0.60, 1.00) },
    ]

    let p0: Vector3 | null = null
    let lastP1: Vector3 | null = null
    let downX = 0
    let downY = 0
    let line: LinesMesh | null = null
    let finished = false

    camera.detachControl()
    canvas.style.cursor = 'crosshair'

    const pickRay = () => scene.createPickingRay(scene.pointerX, scene.pointerY, Matrix.Identity(), camera)

    const project = (p: Vector3) =>
      Vector3.Project(
        p, Matrix.Identity(), camera.getViewMatrix().multiply(camera.getProjectionMatrix()),
        camera.viewport.toGlobal(engine.getRenderWidth(), engine.getRenderHeight()),
      )

    const groundPick = (): Vector3 | null => {
      const ray = pickRay()
      if (Math.abs(ray.direction.y) < 1e-6) return null
      const t = -ray.origin.y / ray.direction.y
      if (t <= 0) return null
      return ray.origin.add(ray.direction.scale(t))
    }

    const closestOnAxis = (anchor: Vector3, dir: Vector3): Vector3 | null => {
      const ray = pickRay()
      const v = ray.direction
      const b = Vector3.Dot(dir, v)
      const denom = 1 - b * b
      if (Math.abs(denom) < 1e-5) return null
      const w0 = anchor.subtract(ray.origin)
      const d = Vector3.Dot(dir, w0)
      const e = Vector3.Dot(v, w0)
      const t = (b * e - d) / denom
      return anchor.add(dir.scale(t))
    }

    function cleanup() {
      canvas!.removeEventListener('pointerdown', onDown)
      canvas!.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('keydown', onKey)
      line?.dispose()
      line = null
      canvas!.style.cursor = ''
      camera!.attachControl(canvas, true)
    }

    function onDown(e: PointerEvent) {
      if (e.button !== 0) return
      e.preventDefault()
      p0 = groundPick()
      lastP1 = null
      downX = scene!.pointerX
      downY = scene!.pointerY
    }

    function onMove() {
      if (!p0) return
      const dragX = scene!.pointerX - downX
      const dragY = scene!.pointerY - downY
      const dragLen = Math.hypot(dragX, dragY)
      const s0 = project(p0)

      let best: { p1: Vector3; key: 'x' | 'y' | 'z'; color: Color3 } | null = null
      let bestScore = -1
      for (const a of AXES) {
        const p1 = closestOnAxis(p0, a.dir)
        if (!p1) continue
        let score: number
        if (dragLen < 4) {
          score = 1 - Math.abs(Vector3.Dot(a.dir, pickRay().direction))
        } else {
          const s1 = project(p1)
          const sdx = s1.x - s0.x
          const sdy = s1.y - s0.y
          const slen = Math.hypot(sdx, sdy)
          if (slen < 1e-3) continue
          score = Math.abs((sdx * dragX + sdy * dragY) / (slen * dragLen))
        }
        if (score > bestScore) { bestScore = score; best = { p1, key: a.key, color: a.color } }
      }
      if (!best) return

      lastP1 = best.p1
      line?.dispose()
      line = MeshBuilder.CreateLines('scaleMeasure', { points: [p0, best.p1] }, scene!)
      line.color = best.color
      line.isPickable = false
      line.renderingGroupId = 1
      handlers.onUpdate?.(Vector3.Distance(p0, best.p1), best.key)
    }

    function onUp() {
      if (finished) return
      finished = true
      const d = p0 && lastP1 ? Vector3.Distance(p0, lastP1) : 0
      cleanup()
      if (d > 1e-4) {
        const newScale = Math.max(SCALE_MIN, Math.min(SCALE_MAX, scaleRef.current / d))
        setScale(newScale)
        handlers.onComplete?.(newScale)
      } else {
        handlers.onCancel?.()
      }
    }

    function onKey(e: KeyboardEvent) {
      if (e.key !== 'Escape' || finished) return
      finished = true
      cleanup()
      handlers.onCancel?.()
    }

    canvas.addEventListener('pointerdown', onDown)
    canvas.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('keydown', onKey)

    return () => {
      if (finished) return
      finished = true
      cleanup()
      handlers.onCancel?.()
    }
  }, [setScale])

  const setSHEnabled = useCallback(async (enabled: boolean) => {
    shEnabledRef.current = enabled
    const splat     = splatRef.current
    const converted = convertedRef.current
    if (!splat || !converted) return
    await splat.updateDataAsync(converted.buffer, enabled ? (converted.sh ?? undefined) : undefined)
  }, [])

  return { loadFile, resetCamera, setScale, setQuality, getSplatCount, getDimensions, detectPlanes, getDetectionExport, setDetectionVisibility, setAllDetectionVisibility, setSHEnabled, beginScaleMeasure }
}

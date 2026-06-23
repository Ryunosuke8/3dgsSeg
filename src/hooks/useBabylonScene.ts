import { useEffect, useRef, useCallback } from 'react'
import {
  Engine,
  Scene,
  ArcRotateCamera,
  Vector3,
  Color3,
  Color4,
  GaussianSplattingMesh,
  HemisphericLight,
  MeshBuilder,
  StandardMaterial,
  Quaternion,
  Mesh,
  TransformNode,
} from '@babylonjs/core'
import { subsamplePLY } from '../utils/subsamplePLY'
import { extractPLYPositions } from '../utils/extractPLYPositions'
import { detectStructuralPlanes, type DetectedPlane } from '../utils/detectPlanes'
import { detectPlanesOnBackend, type DetectSource } from '../utils/backendApi'

export type { DetectedPlane, DetectSource }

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

function buildLights(scene: Scene) {
  const hemi = new HemisphericLight('hemi', new Vector3(0, 1, 0), scene)
  hemi.diffuse     = new Color3(1, 1, 1)
  hemi.groundColor = new Color3(1, 1, 1)
  hemi.specular    = new Color3(0, 0, 0)
  hemi.intensity   = 1.0
}

const SCALE_MIN = 0.001
const SCALE_MAX = 1000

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
    scene.clearColor = new Color4(1, 1, 1, 1)
    sceneRef.current = scene

    buildLights(scene)

    const camera = new ArcRotateCamera('camera', -Math.PI / 2, Math.PI / 3, 5, Vector3.Zero(), scene)
    camera.attachControl(canvas, true)
    camera.lowerRadiusLimit     = 0.1
    camera.upperRadiusLimit     = 500
    camera.wheelDeltaPercentage = 0.01
    camera.minZ = 0.01
    cameraRef.current = camera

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
      if (parent) parent.scaling = new Vector3(newScale, newScale, newScale)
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
    if (parent) parent.scaling = new Vector3(clamped, clamped, clamped)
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
    const { buffer: splatBuffer, sh } = await GaussianSplattingMesh.ConvertPLYWithSHToSplatAsync(processBuffer)

    onProgress?.('GPU テクスチャ生成中...')
    const splat = new GaussianSplattingMesh('splat', null, scene, true)
    await splat.updateDataAsync(splatBuffer, sh ?? undefined)
    splatRef.current = splat

    if (scaleRef.current !== 1) {
      splat.scaling = new Vector3(scaleRef.current, scaleRef.current, scaleRef.current)
    }
  }, [])

  const getSplatCount = useCallback(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (splatRef.current as any)?.splatCount ?? 0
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
    const { buffer: splatBuffer, sh } = await GaussianSplattingMesh.ConvertPLYWithSHToSplatAsync(processBuffer)

    onProgress?.('GPU テクスチャ生成中...')
    const splat = new GaussianSplattingMesh('splat', null, scene, true)
    await splat.updateDataAsync(splatBuffer, sh ?? undefined)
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

  const detectPlanes = useCallback(async (): Promise<{
    planes: DetectedPlane[]
    source: DetectSource
  } | null> => {
    const pts   = pointsRef.current
    const scene = sceneRef.current
    if (!pts || !scene) return null

    // Dispose previous plane meshes
    if (planesParentRef.current) {
      planesParentRef.current.getChildMeshes().forEach(m => m.dispose())
    } else {
      planesParentRef.current = new TransformNode('planesRoot', scene)
    }
    const parent = planesParentRef.current
    const s = scaleRef.current
    parent.scaling = new Vector3(s, s, s)

    let detected: DetectedPlane[] | null = null
    let source: DetectSource = 'local'
    const file = plyFileRef.current
    if (file) {
      const backend = await detectPlanesOnBackend(file)
      if (backend && backend.planes.length > 0) {
        detected = backend.planes
        source = backend.source
      }
    }
    if (!detected || detected.length === 0) {
      console.log('[Plane detection] Using local RANSAC')
      detected = detectStructuralPlanes(pts)
      source = 'local'
    }

    for (const plane of detected) {
      const mesh = buildPlaneMesh(plane, scene)
      mesh.parent = parent
    }

    return detected.length > 0 ? { planes: detected, source } : null
  }, [])

  const setPlaneVisibility = useCallback((visible: boolean) => {
    const parent = planesParentRef.current
    if (!parent) return
    parent.getChildMeshes().forEach(m => { m.isVisible = visible })
  }, [])

  return { loadFile, resetCamera, setScale, setQuality, getSplatCount, detectPlanes, setPlaneVisibility }
}

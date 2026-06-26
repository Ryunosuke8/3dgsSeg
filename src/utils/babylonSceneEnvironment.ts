import {
  Scene,
  ArcRotateCamera,
  Camera,
  Viewport,
  Vector3,
  Color3,
  Color4,
  MeshBuilder,
  Mesh,
  HemisphericLight,
} from '@babylonjs/core'
import { AxesViewer } from '@babylonjs/core/Debug/axesViewer'

/** Babylon Sandbox の定番背景色 (#3F3461) */
export const BABYLON_SANDBOX_CLEAR = new Color4(0.247, 0.204, 0.380, 1)

const GRID_SIZE = 40
const GRID_DIVISIONS = 40

function buildGrid(scene: Scene): Mesh {
  const half = GRID_SIZE / 2
  const step = GRID_SIZE / GRID_DIVISIONS
  const lines: Vector3[][] = []

  for (let i = 0; i <= GRID_DIVISIONS; i++) {
    const o = -half + i * step
    lines.push(
      [new Vector3(-half, 0, o), new Vector3(half, 0, o)],
      [new Vector3(o, 0, -half), new Vector3(o, 0, half)],
    )
  }

  const colors = lines.map((_, i) => {
    const major = (i >> 1) % 5 === 0
    return [
      new Color4(0.72, 0.68, 0.82, major ? 0.55 : 0.28),
      new Color4(0.72, 0.68, 0.82, major ? 0.55 : 0.28),
    ]
  })

  const grid = MeshBuilder.CreateLineSystem('grid', { lines, colors }, scene)
  grid.isPickable = false
  grid.renderingGroupId = 0
  return grid
}

function buildLights(scene: Scene): HemisphericLight {
  const hemi = new HemisphericLight('hemi', new Vector3(0, 1, 0), scene)
  hemi.diffuse     = new Color3(0.75, 0.73, 0.82)
  hemi.groundColor = new Color3(0.12, 0.10, 0.16)
  hemi.specular    = new Color3(0, 0, 0)
  hemi.intensity   = 0.38
  return hemi
}

export type SceneEnvironment = {
  grid: Mesh
  worldAxes: AxesViewer
  cornerCamera: ArcRotateCamera
  cornerAxes: AxesViewer
  dispose: () => void
}

/** グリッド・ワールド軸・右下コーナー軸ギズモ・控えめライトをセットアップ */
export function setupSceneEnvironment(
  scene: Scene,
  mainCamera: ArcRotateCamera,
): SceneEnvironment {
  scene.clearColor = BABYLON_SANDBOX_CLEAR.clone()
  buildLights(scene)

  const grid = buildGrid(scene)

  const worldAxes = new AxesViewer(scene, 1.0, 2, undefined, undefined, undefined, 0.5)
  worldAxes.xAxis.getChildMeshes().forEach(m => { m.isPickable = false })
  worldAxes.yAxis.getChildMeshes().forEach(m => { m.isPickable = false })
  worldAxes.zAxis.getChildMeshes().forEach(m => { m.isPickable = false })

  const cornerCamera = new ArcRotateCamera(
    'cornerAxisCam', -Math.PI / 2, Math.PI / 3, 6, Vector3.Zero(), scene,
  )
  cornerCamera.mode = Camera.ORTHOGRAPHIC_CAMERA
  cornerCamera.orthoLeft   = -1.6
  cornerCamera.orthoRight  =  1.6
  cornerCamera.orthoTop    =  1.6
  cornerCamera.orthoBottom = -1.6
  cornerCamera.viewport = new Viewport(0, 0, 0.1, 0.1)
  cornerCamera.inputs.clear()
  cornerCamera.minZ = 0.01

  const cornerAxes = new AxesViewer(scene, 1.0, 3, undefined, undefined, undefined, 1.0)
  cornerAxes.xAxis.getChildMeshes().forEach(m => { m.isPickable = false })
  cornerAxes.yAxis.getChildMeshes().forEach(m => { m.isPickable = false })
  cornerAxes.zAxis.getChildMeshes().forEach(m => { m.isPickable = false })

  scene.activeCameras = [mainCamera, cornerCamera]

  const syncCorner = () => {
    cornerCamera.alpha = mainCamera.alpha
    cornerCamera.beta  = mainCamera.beta
  }
  syncCorner()
  const obs = scene.onBeforeRenderObservable.add(syncCorner)

  return {
    grid,
    worldAxes,
    cornerCamera,
    cornerAxes,
    dispose: () => {
      scene.onBeforeRenderObservable.remove(obs)
      scene.activeCameras = [mainCamera]
      grid.dispose()
      worldAxes.dispose()
      cornerAxes.dispose()
      cornerCamera.dispose()
    },
  }
}

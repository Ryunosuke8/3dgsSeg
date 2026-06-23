# 3DGS 機能実装ガイド

Babylon.js + React (TypeScript) で以下の3機能を実装する手順書。

- **PLY / 3DGS 読み込み** — ファイルを GaussianSplattingMesh として GPU に展開
- **スケール調整** — 数値入力・ラベルドラッグ・Ctrl+スクロールで XYZ 均等拡縮
- **均等サンプリング** — 読み込み前に頂点を間引いて GPU 負荷・VRAM を削減

---

## 前提

| 項目 | バージョン |
|---|---|
| `@babylonjs/core` | 7.x |
| React | 18.x |
| TypeScript | 5.x |

```bash
npm install @babylonjs/core
```

`@babylonjs/loaders` は不要（`GaussianSplattingMesh` は `@babylonjs/core` に含まれる）。

---

## 1. 均等サンプリングユーティリティ

binary_little_endian 形式の PLY を `ratio` 割合に間引いて新しい ArrayBuffer を返す。  
`ratio >= 1.0` や対応外フォーマットの場合は元のバッファをそのまま返す。

```typescript
/**
 * Subsample a binary-little-endian PLY by keeping 1-of-every-N vertices.
 * Returns the original buffer unchanged if ratio >= 1.0 or the format is unsupported.
 */
export function subsamplePLY(buffer: ArrayBuffer, ratio: number): ArrayBuffer {
  if (ratio >= 1.0) return buffer

  const view = new Uint8Array(buffer)

  // 'end_header' + 改行 の位置を探す（\n / \r\n 両対応）
  let headerEnd = -1
  const limit = Math.min(view.length - 11, 65536)
  for (let i = 0; i < limit; i++) {
    if (view[i]   === 0x65 && view[i+1] === 0x6e && view[i+2] === 0x64 &&
        view[i+3] === 0x5f && view[i+4] === 0x68 && view[i+5] === 0x65 &&
        view[i+6] === 0x61 && view[i+7] === 0x64 && view[i+8] === 0x65 &&
        view[i+9] === 0x72) {
      let j = i + 10
      if (j < view.length && view[j] === 0x0d) j++ // \r
      if (j < view.length && view[j] === 0x0a) j++ // \n
      headerEnd = j
      break
    }
  }
  if (headerEnd < 0) return buffer

  const header = new TextDecoder('ascii').decode(view.subarray(0, headerEnd))

  if (!header.includes('binary_little_endian')) return buffer

  const vtxMatch = header.match(/element vertex\s+(\d+)/)
  if (!vtxMatch) return buffer
  const vertexCount = parseInt(vtxMatch[1], 10)

  const TYPE_BYTES: Record<string, number> = {
    char: 1, uchar: 1, int8: 1, uint8: 1,
    short: 2, ushort: 2, int16: 2, uint16: 2,
    int: 4, uint: 4, float: 4, int32: 4, uint32: 4,
    double: 8, float64: 8, int64: 8, uint64: 8,
  }

  let inVertex = false
  let stride = 0
  let hasListProp = false

  for (const line of header.split('\n')) {
    const t = line.trim()
    if (t.startsWith('element vertex')) {
      inVertex = true
    } else if (t.startsWith('element ')) {
      inVertex = false
    } else if (inVertex && t.startsWith('property ')) {
      const parts = t.split(/\s+/)
      if (parts[1] === 'list') { hasListProp = true; break }
      stride += TYPE_BYTES[parts[1]] ?? 0
    }
  }

  if (hasListProp || stride === 0) return buffer
  if (headerEnd + vertexCount * stride > view.length + 4) return buffer

  const step = Math.max(1, Math.round(1.0 / ratio))
  const newCount = Math.ceil(vertexCount / step)

  const newHeader = header.replace(/element vertex\s+\d+/, `element vertex ${newCount}`)
  const newHeaderBytes = new TextEncoder().encode(newHeader)

  const out = new Uint8Array(newHeaderBytes.length + newCount * stride)
  out.set(newHeaderBytes)

  let w = 0
  for (let i = 0; i < vertexCount && w < newCount; i += step) {
    const src = headerEnd + i * stride
    out.set(view.subarray(src, src + stride), newHeaderBytes.length + w * stride)
    w++
  }

  return out.buffer
}
```

### 動作仕様

| ratio | step | 効果 |
|---|---|---|
| `1.0` | — | 元のバッファをそのまま返す |
| `0.5` | 2 | 1件おきに取得（50%） |
| `0.25` | 4 | 3件おきに取得（25%） |
| `0.1` | 10 | 9件おきに取得（10%） |

- **ASCII PLY・binary_big_endian** は非対応（元バッファ返却）
- **`property list`** を持つ PLY は非対応（3DGS PLY は通常 list なし）
- 3DGS PLY の全プロパティは `float` (4 byte) なので、典型的な stride は `プロパティ数 × 4`

---

## 2. Babylon.js シーンフック

3機能すべてのロジックを含む React カスタムフック。

```typescript
import { useEffect, useRef, useCallback } from 'react'
import {
  Engine, Scene, ArcRotateCamera,
  Vector3, Color3, Color4,
  GaussianSplattingMesh, HemisphericLight,
} from '@babylonjs/core'
// subsamplePLY は適宜インポート

const SCALE_MIN = 0.001
const SCALE_MAX = 1000

export function useBabylonScene(
  canvasRef: React.RefObject<HTMLCanvasElement | null>,
  /** Ctrl+スクロールでスケールが変わったときに呼ばれるコールバック */
  onCtrlScroll?: (scale: number) => void,
) {
  const engineRef       = useRef<Engine | null>(null)
  const sceneRef        = useRef<Scene | null>(null)
  const cameraRef       = useRef<ArcRotateCamera | null>(null)
  const splatRef        = useRef<GaussianSplattingMesh | null>(null)
  const scaleRef        = useRef(1)
  const qualityRef      = useRef(1.0)
  const plyFileRef      = useRef<File | null>(null)  // 元ファイル参照（品質変更時の再変換用）
  const onCtrlScrollRef = useRef(onCtrlScroll)

  useEffect(() => { onCtrlScrollRef.current = onCtrlScroll }, [onCtrlScroll])

  // ── シーン初期化 ──────────────────────────────────────────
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

    const hemi = new HemisphericLight('hemi', new Vector3(0, 1, 0), scene)
    hemi.diffuse     = new Color3(1, 1, 1)
    hemi.groundColor = new Color3(1, 1, 1)
    hemi.specular    = new Color3(0, 0, 0)
    hemi.intensity   = 1.0

    // 左ドラッグ:回転 / 右ドラッグ:パン / スクロール:ズーム
    const camera = new ArcRotateCamera(
      'camera', -Math.PI / 2, Math.PI / 3, 5, Vector3.Zero(), scene,
    )
    camera.attachControl(canvas, true)
    camera.lowerRadiusLimit     = 0.1
    camera.upperRadiusLimit     = 500
    camera.wheelDeltaPercentage = 0.01
    camera.minZ = 0.01
    cameraRef.current = camera

    // Ctrl+スクロール → スケール変更（通常のズームとは独立）
    const handleWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return
      e.preventDefault()
      const direction = e.deltaY > 0 ? -1 : 1
      const factor = Math.pow(2, direction * 0.1)
      const newScale = Math.max(SCALE_MIN, Math.min(SCALE_MAX, scaleRef.current * factor))
      scaleRef.current = newScale
      const splat = splatRef.current
      if (splat) splat.scaling = new Vector3(newScale, newScale, newScale)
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
      scene.dispose()
      engine.dispose()
      engineRef.current = null
      sceneRef.current  = null
      cameraRef.current = null
      splatRef.current  = null
    }
  }, [canvasRef])

  // ── スケール適用 ──────────────────────────────────────────
  const setScale = useCallback((value: number) => {
    const clamped = Math.max(SCALE_MIN, Math.min(SCALE_MAX, value))
    scaleRef.current = clamped
    const splat = splatRef.current
    if (splat) splat.scaling = new Vector3(clamped, clamped, clamped)
  }, [])

  // ── 品質変更（ファイルを再読み込みして再変換） ─────────────
  const setQuality = useCallback(async (
    ratio: number,
    onProgress?: (label: string) => void,
  ) => {
    qualityRef.current = ratio

    const file = plyFileRef.current
    const scene = sceneRef.current
    if (!file || !scene) return  // ファイル未読み込みなら次回 loadFile に反映される

    if (splatRef.current) {
      splatRef.current.dispose()
      splatRef.current = null
    }

    onProgress?.('ファイル読み込み中...')
    const buffer = await file.arrayBuffer()

    onProgress?.('スプラット間引き中...')
    const processBuffer = ratio < 1.0 ? subsamplePLY(buffer, ratio) : buffer

    onProgress?.('PLY データ変換中...')
    const { buffer: splatBuffer, sh } =
      await GaussianSplattingMesh.ConvertPLYWithSHToSplatAsync(processBuffer)

    onProgress?.('GPU テクスチャ生成中...')
    const splat = new GaussianSplattingMesh('splat', null, scene, true)
    await splat.updateDataAsync(splatBuffer, sh ?? undefined)
    splatRef.current = splat

    // 品質変更前のスケールを維持
    if (scaleRef.current !== 1) {
      splat.scaling = new Vector3(scaleRef.current, scaleRef.current, scaleRef.current)
    }
  }, [])

  const getSplatCount = useCallback(() => {
    return splatRef.current?.splatCount ?? 0
  }, [])

  // ── ファイル読み込み ──────────────────────────────────────
  const loadFile = useCallback(async (
    file: File,
    onProgress?: (label: string) => void,
  ) => {
    const scene = sceneRef.current
    if (!scene) throw new Error('Scene not initialized')

    plyFileRef.current = file  // 品質変更時の再変換のために保持

    if (splatRef.current) {
      splatRef.current.dispose()
      splatRef.current = null
    }
    scaleRef.current = 1

    onProgress?.('ファイル読み込み中...')
    const buffer = await file.arrayBuffer()

    const quality = qualityRef.current
    if (quality < 1.0) onProgress?.('スプラット間引き中...')
    const processBuffer = quality < 1.0 ? subsamplePLY(buffer, quality) : buffer

    onProgress?.('PLY データ変換中...')
    const { buffer: splatBuffer, sh } =
      await GaussianSplattingMesh.ConvertPLYWithSHToSplatAsync(processBuffer)

    onProgress?.('GPU テクスチャ生成中...')
    const splat = new GaussianSplattingMesh('splat', null, scene, true)
    await splat.updateDataAsync(splatBuffer, sh ?? undefined)
    splatRef.current = splat

    // バウンディングボックスに合わせてカメラを自動フィット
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

  return { loadFile, resetCamera, setScale, setQuality, getSplatCount }
}
```

---

## 3. スケール調整 UI

| 操作 | 動作 |
|---|---|
| ラベルを左右ドラッグ | 対数スケールで変更（200px = ×2 / ÷2） |
| 数値入力 → Enter / フォーカスアウト | 入力値を即時適用 |
| Escape | 直前の値に戻す |
| ↺ ボタン | 1.0 にリセット |

```tsx
import { useState, useRef, useEffect, useCallback } from 'react'

interface ScalePanelProps {
  scale: number
  onScale: (value: number) => void
}

const SCALE_MIN = 0.001
const SCALE_MAX = 1000

function clampScale(v: number) {
  return Math.max(SCALE_MIN, Math.min(SCALE_MAX, v))
}

function fmt(v: number) {
  if (v < 0.01) return v.toFixed(4)
  if (v < 10)   return v.toFixed(3)
  return v.toFixed(2)
}

export function ScalePanel({ scale, onScale }: ScalePanelProps) {
  const [inputText, setInputText] = useState(fmt(scale))
  const editingRef = useRef(false)
  const dragRef    = useRef<{ startX: number; startScale: number } | null>(null)

  // Ctrl+スクロール等、外部から scale が変わったときに入力欄を同期
  useEffect(() => {
    if (!editingRef.current && !dragRef.current) {
      setInputText(fmt(scale))
    }
  }, [scale])

  const handleLabelPointerDown = useCallback((e: React.PointerEvent<HTMLSpanElement>) => {
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    dragRef.current = { startX: e.clientX, startScale: scale }
  }, [scale])

  const handleLabelPointerMove = useCallback((e: React.PointerEvent<HTMLSpanElement>) => {
    if (!dragRef.current) return
    const dx = e.clientX - dragRef.current.startX
    const factor = Math.pow(2, dx / 200)
    const newScale = clampScale(dragRef.current.startScale * factor)
    onScale(newScale)
    setInputText(fmt(newScale))
  }, [onScale])

  const handleLabelPointerUp = useCallback(() => {
    dragRef.current = null
  }, [])

  const applyText = useCallback((text: string) => {
    const v = parseFloat(text)
    if (!isNaN(v) && v > 0) {
      const c = clampScale(v)
      onScale(c)
      setInputText(fmt(c))
    } else {
      setInputText(fmt(scale))
    }
  }, [scale, onScale])

  return (
    <div>
      {/* ↔ はドラッグ可能であることを示すヒント。cursor: ew-resize を CSS で指定する */}
      <span
        onPointerDown={handleLabelPointerDown}
        onPointerMove={handleLabelPointerMove}
        onPointerUp={handleLabelPointerUp}
        onPointerCancel={handleLabelPointerUp}
        style={{ cursor: 'ew-resize', userSelect: 'none' }}
        title="左右にドラッグでスケール変更"
      >
        スケール ↔
      </span>
      <input
        type="text"
        inputMode="decimal"
        value={inputText}
        onChange={e => setInputText(e.target.value)}
        onFocus={() => { editingRef.current = true }}
        onBlur={e => { editingRef.current = false; applyText(e.target.value) }}
        onKeyDown={e => {
          if (e.key === 'Enter')  { applyText(inputText); e.currentTarget.blur() }
          if (e.key === 'Escape') {
            editingRef.current = false
            setInputText(fmt(scale))
            e.currentTarget.blur()
          }
        }}
      />
      <button onClick={() => { onScale(1); setInputText('1.000') }} title="1.0 にリセット">
        ↺
      </button>
    </div>
  )
}
```

---

## 4. 品質（サンプリング）UI

既存 UI に組み込むためのコードスニペット。

```tsx
const QUALITY_LEVELS = [
  { label: '高',   ratio: 1.0,  title: '100% 全スプラット' },
  { label: '中',   ratio: 0.5,  title: '50%' },
  { label: '低',   ratio: 0.25, title: '25%' },
  { label: '最低', ratio: 0.1,  title: '10%' },
] as const

// JSX（currentQuality / onQualityChange / isLoading を props で受け取る想定）
{QUALITY_LEVELS.map(({ label, ratio, title }) => (
  <button
    key={ratio}
    data-active={currentQuality === ratio}  // アクティブ状態のハイライトに使う
    onClick={() => onQualityChange(ratio)}
    disabled={isLoading}
    title={title}
  >
    {label}
  </button>
))}

// スプラット数フォーマット（ファイル名横などに表示）
function formatSplatCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000)     return `${(n / 1_000).toFixed(0)}K`
  return String(n)
}
// 例: <span>{formatSplatCount(splatCount)} splats</span>
```

---

## 5. 親コンポーネントでの統合

```tsx
import { useRef, useState, useCallback } from 'react'

type SceneControls = ReturnType<typeof useBabylonScene>

export default function App() {
  const sceneControlsRef = useRef<SceneControls | null>(null)
  const [isLoading, setIsLoading]       = useState(false)
  const [loadProgress, setLoadProgress] = useState('')
  const [hasFile, setHasFile]           = useState(false)
  const [scale, setScaleState]          = useState(1)
  const [quality, setQualityState]      = useState(1.0)
  const [splatCount, setSplatCount]     = useState<number | null>(null)

  const handleSceneReady = useCallback((controls: SceneControls) => {
    sceneControlsRef.current = controls
  }, [])

  // UI ドラッグ/入力 → シーンに反映
  const handleScaleChange = useCallback((value: number) => {
    setScaleState(value)
    sceneControlsRef.current?.setScale(value)
  }, [])

  // Ctrl+スクロール → シーン側は更新済みなので UI だけ同期
  const handleCtrlScroll = useCallback((value: number) => {
    setScaleState(value)
  }, [])

  const handleQualityChange = useCallback(async (ratio: number) => {
    setQualityState(ratio)

    const controls = sceneControlsRef.current
    if (!controls) return

    if (!hasFile) {
      // ファイル未読み込みなら次回 loadFile に反映されるだけ
      await controls.setQuality(ratio)
      return
    }

    setIsLoading(true)
    setLoadProgress('')
    setSplatCount(null)
    try {
      await controls.setQuality(ratio, (label) => setLoadProgress(label))
      setSplatCount(controls.getSplatCount())
    } finally {
      setIsLoading(false)
      setLoadProgress('')
    }
  }, [hasFile])

  const handleFile = useCallback(async (file: File) => {
    const controls = sceneControlsRef.current
    if (!controls) return

    setIsLoading(true)
    setLoadProgress('')
    setSplatCount(null)
    setScaleState(1)

    try {
      await controls.loadFile(file, (label) => setLoadProgress(label))
      setHasFile(true)
      setSplatCount(controls.getSplatCount())
    } catch (err) {
      console.error(err)
    } finally {
      setIsLoading(false)
      setLoadProgress('')
    }
  }, [])

  return (
    <div style={{ position: 'relative', width: '100%', height: '100%' }}>
      <Viewer onSceneReady={handleSceneReady} onCtrlScroll={handleCtrlScroll} />
      {/* 品質ボタン: quality / handleQualityChange / isLoading を渡す */}
      {hasFile && <ScalePanel scale={scale} onScale={handleScaleChange} />}
    </div>
  )
}
```

### Viewer（canvas ラッパー）

```tsx
import { useRef, useEffect } from 'react'

interface ViewerProps {
  onSceneReady: (controls: ReturnType<typeof useBabylonScene>) => void
  onCtrlScroll?: (scale: number) => void
}

export function Viewer({ onSceneReady, onCtrlScroll }: ViewerProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const controls  = useBabylonScene(canvasRef, onCtrlScroll)
  const notified  = useRef(false)

  useEffect(() => {
    if (!notified.current) {
      notified.current = true
      onSceneReady(controls)
    }
  }, [controls, onSceneReady])

  return (
    <canvas
      ref={canvasRef}
      style={{ width: '100%', height: '100%', display: 'block', touchAction: 'none' }}
    />
  )
}
```

---

## 6. 設計上の注意点

### メモリ管理

| 項目 | 方針 |
|---|---|
| 元ファイル | `File` オブジェクトの参照だけ保持（JS ヒープに乗らない） |
| 品質変更時 | `file.arrayBuffer()` で再読み込み → 変換後に GC で解放される |
| 前のメッシュ | `splatRef.current.dispose()` で GPU リソースを明示的に解放 |

### スケールと品質の独立性

- スケールはメッシュの `scaling` プロパティ操作のみ（再変換不要・即時反映）
- 品質変更は PLY 再変換が必要（ファイルサイズにより数秒かかる）
- 品質変更後もスケール値は維持される

### 均等サンプリングの限界

- 空間的な密度は考慮しない均等間引きのため、密集部分は過剰に残り疎な部分はさらに薄くなる
- opacity / scale ベースのスマートフィルタリングは非対応
- 形状の把握・確認用途には十分実用的

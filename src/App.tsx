import { useRef, useState, useCallback } from 'react'
import { Viewer } from './components/Viewer'
import { Toolbar } from './components/Toolbar'
import { InfoPanel } from './components/InfoPanel'
import { ScalePanel } from './components/ScalePanel'
import { DetectionPanel } from './components/DetectionPanel'
import { DropZone } from './components/DropZone'
import type { useBabylonScene, DetectSource, DetectionGroup } from './hooks/useBabylonScene'
import styles from './App.module.css'

type SceneControls = ReturnType<typeof useBabylonScene>

export default function App() {
  const sceneControlsRef = useRef<SceneControls | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [loadProgress, setLoadProgress] = useState('')
  const [fileName, setFileName] = useState<string | null>(null)
  const [hasFile, setHasFile] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [scale, setScaleState] = useState(1)
  const [quality, setQualityState] = useState(1.0)
  const [splatCount, setSplatCount] = useState<number | null>(null)
  const [dimensions, setDimensions] = useState<{ x: number; y: number; z: number } | null>(null)
  const [planeDetectState, setPlaneDetectState] = useState<'idle' | 'detecting' | 'done'>('idle')
  const [shEnabled, setShEnabled] = useState(true)
  const [measureActive, setMeasureActive] = useState(false)
  const [measureLive, setMeasureLive] = useState<{ length: number; axis: 'x' | 'y' | 'z' } | null>(null)
  const measureCancelRef = useRef<(() => void) | null>(null)
  const [detectionGroups, setDetectionGroups] = useState<DetectionGroup[]>([])
  const [detectionVisibility, setDetectionVisibility] = useState<Record<string, boolean>>({})
  const [detectionSource, setDetectionSource] = useState<DetectSource | null>(null)
  const [detectionPanelOpen, setDetectionPanelOpen] = useState(false)

  const handleSceneReady = useCallback((controls: SceneControls) => {
    sceneControlsRef.current = controls
  }, [])

  const refreshDimensions = useCallback(() => {
    setDimensions(sceneControlsRef.current?.getDimensions() ?? null)
  }, [])

  const handleScaleChange = useCallback((value: number) => {
    setScaleState(value)
    sceneControlsRef.current?.setScale(value)
    refreshDimensions()
  }, [refreshDimensions])

  const handleCtrlScroll = useCallback((value: number) => {
    setScaleState(value)
    refreshDimensions()
  }, [refreshDimensions])

  const handleQualityChange = useCallback(async (ratio: number) => {
    setQualityState(ratio)

    const controls = sceneControlsRef.current
    if (!controls) return

    if (!hasFile) {
      await controls.setQuality(ratio)
      return
    }

    setIsLoading(true)
    setLoadProgress('')
    setLoadError(null)
    setSplatCount(null)

    try {
      await controls.setQuality(ratio, (label) => setLoadProgress(label))
      setSplatCount(controls.getSplatCount())
      refreshDimensions()
    } catch (err) {
      const msg = err instanceof Error ? err.message : '品質変更に失敗しました'
      setLoadError(msg)
    } finally {
      setIsLoading(false)
      setLoadProgress('')
    }
  }, [hasFile, refreshDimensions])

  const handleFile = useCallback(async (file: File) => {
    const controls = sceneControlsRef.current
    if (!controls) return

    setIsLoading(true)
    setLoadProgress('')
    setLoadError(null)
    setFileName(file.name)
    setScaleState(1)
    setPlaneDetectState('idle')
    setDetectionGroups([])
    setDetectionVisibility({})
    setDetectionSource(null)
    setDetectionPanelOpen(false)

    try {
      await controls.loadFile(file, (label) => setLoadProgress(label))
      setHasFile(true)
      setSplatCount(controls.getSplatCount())
      refreshDimensions()
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'ファイルの読み込みに失敗しました'
      setLoadError(msg)
      setHasFile(false)
      setFileName(null)
    } finally {
      setIsLoading(false)
      setLoadProgress('')
    }
  }, [refreshDimensions])

  const handleResetCamera = useCallback(() => {
    sceneControlsRef.current?.resetCamera()
  }, [])

  const handleDetectPlanes = useCallback(() => {
    const controls = sceneControlsRef.current
    if (!controls) return
    setPlaneDetectState('detecting')
    // Use setTimeout so the 'detecting' spinner renders before async work starts
    setTimeout(async () => {
      try {
        const result = await controls.detectPlanes()
        if (result) {
          setDetectionGroups(result.groups)
          setDetectionVisibility(
            Object.fromEntries(result.groups.map(g => [g.key, true])),
          )
          setDetectionSource(result.source)
          setDetectionPanelOpen(true)
        }
        setPlaneDetectState(result ? 'done' : 'idle')
      } catch {
        setPlaneDetectState('idle')
      }
    }, 60)
  }, [])

  const handleToggleGroup = useCallback((key: string, visible: boolean) => {
    setDetectionVisibility(prev => ({ ...prev, [key]: visible }))
    sceneControlsRef.current?.setDetectionVisibility(key, visible)
  }, [])

  const handleSetAllGroups = useCallback((visible: boolean) => {
    setDetectionVisibility(Object.fromEntries(detectionGroups.map(g => [g.key, visible])))
    sceneControlsRef.current?.setAllDetectionVisibility(visible)
  }, [detectionGroups])

  const handleSoloGroup = useCallback((key: string) => {
    const controls = sceneControlsRef.current
    setDetectionVisibility(Object.fromEntries(detectionGroups.map(g => [g.key, g.key === key])))
    detectionGroups.forEach(g => controls?.setDetectionVisibility(g.key, g.key === key))
  }, [detectionGroups])

  const handleToggleDetectionPanel = useCallback(() => {
    setDetectionPanelOpen(prev => !prev)
  }, [])

  const handleExportDetection = useCallback(() => {
    const data = sceneControlsRef.current?.getDetectionExport()
    if (!data) return
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
    const base = (fileName?.replace(/\.ply$/i, '') ?? 'scene') + `_detection_${stamp}`

    const download = (content: string, ext: string, type: string) => {
      const url = URL.createObjectURL(new Blob([content], { type }))
      const a = document.createElement('a')
      a.href = url
      a.download = `${base}.${ext}`
      a.click()
      URL.revokeObjectURL(url)
    }

    download(data.json, 'json', 'application/json')
    if (data.raw) download(data.raw, 'txt', 'text/plain')
  }, [fileName])

  const handleToggleSH = useCallback(() => {
    const next = !shEnabled
    setShEnabled(next)
    sceneControlsRef.current?.setSHEnabled(next)
  }, [shEnabled])

  const endMeasure = useCallback(() => {
    setMeasureActive(false)
    setMeasureLive(null)
    measureCancelRef.current = null
  }, [])

  const handleMeasureScale = useCallback(() => {
    const controls = sceneControlsRef.current
    if (!controls) return
    if (measureActive) {
      measureCancelRef.current?.()
      endMeasure()
      return
    }
    setMeasureActive(true)
    setMeasureLive(null)
    measureCancelRef.current = controls.beginScaleMeasure({
      onUpdate: (length, axis) => setMeasureLive({ length, axis }),
      onComplete: (newScale) => {
        setScaleState(newScale)
        refreshDimensions()
        endMeasure()
      },
      onCancel: endMeasure,
    })
  }, [measureActive, endMeasure, refreshDimensions])

  return (
    <div className={styles.app}>
      <Viewer onSceneReady={handleSceneReady} onCtrlScroll={handleCtrlScroll} />

      <Toolbar
        onFile={handleFile}
        onResetCamera={handleResetCamera}
        isLoading={isLoading}
        fileName={fileName}
        quality={quality}
        onQuality={handleQualityChange}
        splatCount={splatCount}
        hasFile={hasFile}
        planeDetectState={planeDetectState}
        detectionCount={detectionGroups.reduce((s, g) => s + g.count, 0)}
        detectionClassCount={detectionGroups.length}
        detectionPanelOpen={detectionPanelOpen}
        onDetectPlanes={handleDetectPlanes}
        onToggleDetectionPanel={handleToggleDetectionPanel}
        shEnabled={shEnabled}
        onToggleSH={handleToggleSH}
      />

      {!hasFile && !isLoading && (
        <DropZone onFile={handleFile} />
      )}

      {isLoading && (
        <div className={styles.loadingOverlay}>
          <div className={styles.loadingBox}>
            <div className={styles.loadingSpinner} />
            <p className={styles.loadingText}>{loadProgress || '3DGS データを読み込み中...'}</p>
            <p className={styles.loadingFile}>{fileName}</p>
          </div>
        </div>
      )}

      {loadError && (
        <div className={styles.errorBanner}>
          <span className={styles.errorIcon}>⚠</span>
          <span>{loadError}</span>
          <button className={styles.errorClose} onClick={() => setLoadError(null)}>✕</button>
        </div>
      )}

      {hasFile && (
        <ScalePanel
          scale={scale}
          onScale={handleScaleChange}
          dimensions={dimensions}
          measureActive={measureActive}
          onMeasureScale={handleMeasureScale}
        />
      )}

      {detectionPanelOpen && detectionSource && detectionGroups.length > 0 && (
        <DetectionPanel
          groups={detectionGroups}
          visibility={detectionVisibility}
          source={detectionSource}
          onToggle={handleToggleGroup}
          onSetAll={handleSetAllGroups}
          onSolo={handleSoloGroup}
          onExport={handleExportDetection}
          onClose={() => setDetectionPanelOpen(false)}
        />
      )}

      {measureActive && (
        <div className={styles.measureOverlay}>
          {measureLive ? (
            <>
              <strong>
                {measureLive.axis === 'x' ? 'X軸(幅)' : measureLive.axis === 'y' ? 'Y軸(高さ)' : 'Z軸(奥行)'}
              </strong>
              {` ${measureLive.length.toFixed(3)} m → これを 1m に設定`}
            </>
          ) : (
            'グリッド上でドラッグ → 基準にする長さ(=1m)を XYZ 軸に沿って引く'
          )}
          <span className={styles.measureHint}> · Esc で中止</span>
        </div>
      )}
      <InfoPanel inferring={planeDetectState === 'detecting'} />
    </div>
  )
}

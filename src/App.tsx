import { useRef, useState, useCallback } from 'react'
import { Viewer } from './components/Viewer'
import { Toolbar } from './components/Toolbar'
import { InfoPanel } from './components/InfoPanel'
import { ScalePanel } from './components/ScalePanel'
import { DropZone } from './components/DropZone'
import type { useBabylonScene, DetectSource } from './hooks/useBabylonScene'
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
  const [planeDetectState, setPlaneDetectState] = useState<'idle' | 'detecting' | 'done'>('idle')
  const [planesVisible, setPlanesVisible] = useState(true)
  const [detectedPlaneInfo, setDetectedPlaneInfo] = useState<{
    hasFloor: boolean; hasCeiling: boolean; wallCount: number; source: DetectSource
  } | null>(null)

  const handleSceneReady = useCallback((controls: SceneControls) => {
    sceneControlsRef.current = controls
  }, [])

  const handleScaleChange = useCallback((value: number) => {
    setScaleState(value)
    sceneControlsRef.current?.setScale(value)
  }, [])

  const handleCtrlScroll = useCallback((value: number) => {
    setScaleState(value)
  }, [])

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
    } catch (err) {
      const msg = err instanceof Error ? err.message : '品質変更に失敗しました'
      setLoadError(msg)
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
    setLoadError(null)
    setFileName(file.name)
    setScaleState(1)
    setPlaneDetectState('idle')
    setDetectedPlaneInfo(null)

    try {
      await controls.loadFile(file, (label) => setLoadProgress(label))
      setHasFile(true)
      setSplatCount(controls.getSplatCount())
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'ファイルの読み込みに失敗しました'
      setLoadError(msg)
      setHasFile(false)
      setFileName(null)
    } finally {
      setIsLoading(false)
      setLoadProgress('')
    }
  }, [])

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
          const { planes, source } = result
          setDetectedPlaneInfo({
            hasFloor:   planes.some(p => p.type === 'floor'),
            hasCeiling: planes.some(p => p.type === 'ceiling'),
            wallCount:  planes.filter(p => p.type === 'wall').length,
            source,
          })
          setPlanesVisible(true)
        }
        setPlaneDetectState(result ? 'done' : 'idle')
      } catch {
        setPlaneDetectState('idle')
      }
    }, 60)
  }, [])

  const handleTogglePlanes = useCallback(() => {
    const next = !planesVisible
    setPlanesVisible(next)
    sceneControlsRef.current?.setPlaneVisibility(next)
  }, [planesVisible])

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
        detectedPlaneInfo={detectedPlaneInfo}
        planesVisible={planesVisible}
        onDetectPlanes={handleDetectPlanes}
        onTogglePlanes={handleTogglePlanes}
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

      {hasFile && <ScalePanel scale={scale} onScale={handleScaleChange} />}
      <InfoPanel inferring={planeDetectState === 'detecting'} />
    </div>
  )
}

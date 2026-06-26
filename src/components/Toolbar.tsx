import { useRef, useState } from 'react'
import styles from './Toolbar.module.css'

const QUALITY_LEVELS = [
  { label: '高', ratio: 1.0,  title: '100% — 全スプラット (高画質)' },
  { label: '中', ratio: 0.5,  title: '50% — スプラット半減 (中画質)' },
  { label: '低', ratio: 0.25, title: '25% — スプラット 1/4 (低画質・軽量)' },
  { label: '最低', ratio: 0.1, title: '10% — スプラット 1/10 (最軽量)' },
] as const

function formatSplatCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000)     return `${(n / 1_000).toFixed(0)}K`
  return String(n)
}

interface ToolbarProps {
  onFile: (file: File) => void
  onResetCamera: () => void
  isLoading: boolean
  fileName: string | null
  quality: number
  onQuality: (ratio: number) => void
  splatCount: number | null
  hasFile: boolean
  planeDetectState: 'idle' | 'detecting' | 'done'
  detectionCount: number
  detectionClassCount: number
  detectionPanelOpen: boolean
  onDetectPlanes: () => void
  onToggleDetectionPanel: () => void
  shEnabled: boolean
  onToggleSH: () => void
}

export function Toolbar({
  onFile, onResetCamera, isLoading, fileName, quality, onQuality, splatCount,
  hasFile, planeDetectState, detectionCount, detectionClassCount,
  detectionPanelOpen, onDetectPlanes, onToggleDetectionPanel,
  shEnabled, onToggleSH,
}: ToolbarProps) {
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [isDragging, setIsDragging] = useState(false)

  const handleFile = (file: File) => {
    if (!file.name.toLowerCase().endsWith('.ply')) {
      alert('PLY ファイルを選択してください')
      return
    }
    onFile(file)
  }

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (file) handleFile(file)
    e.target.value = ''
  }

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault()
    setIsDragging(false)
    const file = e.dataTransfer.files[0]
    if (file) handleFile(file)
  }

  return (
    <div className={styles.toolbar}>
      <div className={styles.brand}>
        <span className={styles.brandIcon}>◈</span>
        <span className={styles.brandName}>3DGS Viewer</span>
      </div>

      <div className={styles.controls}>
        <button
          className={styles.uploadBtn}
          onClick={() => fileInputRef.current?.click()}
          disabled={isLoading}
          onDragOver={(e) => { e.preventDefault(); setIsDragging(true) }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDrop}
          data-dragging={isDragging}
        >
          {isLoading ? (
            <><span className={styles.spinner} /> 読み込み中...</>
          ) : (
            <><span className={styles.uploadIcon}>↑</span> PLY ファイルを開く</>
          )}
        </button>

        <input
          ref={fileInputRef}
          type="file"
          accept=".ply"
          onChange={handleFileChange}
          className={styles.hiddenInput}
        />

        <button
          className={styles.iconBtn}
          onClick={onResetCamera}
          title="カメラをリセット"
        >
          ⌖
        </button>
      </div>

      {fileName && (
        <div className={styles.fileInfo}>
          <span className={styles.fileIcon}>◉</span>
          <span className={styles.fileName}>{fileName}</span>
          {splatCount !== null && splatCount > 0 && (
            <span className={styles.splatCount}>{formatSplatCount(splatCount)} splats</span>
          )}
        </div>
      )}

      {hasFile && !isLoading && (
        <div className={styles.planeGroup}>
          {planeDetectState === 'idle' && (
            <button className={styles.planeBtn} onClick={onDetectPlanes} title="床・天井・壁を自動検出">
              ⬚ 平面検出
            </button>
          )}
          {planeDetectState === 'detecting' && (
            <div className={styles.planeDetecting}>
              <span className={styles.spinner} /> 検出中...
            </div>
          )}
          {planeDetectState === 'done' && (
            <button
              className={styles.planeToggleBtn}
              onClick={onToggleDetectionPanel}
              data-visible={detectionPanelOpen}
              title="検出結果の一覧と表示切替"
            >
              <span>{detectionPanelOpen ? '◉' : '○'}</span>
              検出結果
              <span className={styles.planeSource}>
                {detectionClassCount}種 / {detectionCount}個
              </span>
            </button>
          )}
        </div>
      )}

      {hasFile && !isLoading && (
        <div className={styles.qualityGroup}>
          <span className={styles.qualityLabel}>SH</span>
          <button
            className={styles.qualityBtn}
            data-active={shEnabled}
            onClick={onToggleSH}
            title="球面調和(視点依存カラー)の有効/無効。白飛びが出る場合はオフにすると安定します"
          >
            {shEnabled ? 'ON' : 'OFF'}
          </button>
        </div>
      )}

      <div className={styles.qualityGroup}>
        <span className={styles.qualityLabel}>品質</span>
        {QUALITY_LEVELS.map(({ label, ratio, title }) => (
          <button
            key={ratio}
            className={styles.qualityBtn}
            data-active={quality === ratio}
            onClick={() => onQuality(ratio)}
            disabled={isLoading}
            title={title}
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  )
}

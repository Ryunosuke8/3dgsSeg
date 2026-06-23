import { useEffect, useRef, useState } from 'react'
import { checkBackendHealth } from '../utils/backendApi'
import styles from './InfoPanel.module.css'

interface InfoPanelProps {
  inferring?: boolean
}

export function InfoPanel({ inferring = false }: InfoPanelProps) {
  const [backendOk, setBackendOk] = useState<boolean | null>(null)
  const [backendStage, setBackendStage] = useState<string | null>(null)
  const [spatiallmReady, setSpatiallmReady] = useState<boolean | null>(null)
  const [model, setModel] = useState<string | null>(null)
  const failStreak = useRef(0)

  useEffect(() => {
    let cancelled = false

    const poll = async () => {
      const health = await checkBackendHealth()
      if (cancelled) return

      if (health.ok) {
        failStreak.current = 0
        setBackendOk(true)
        setBackendStage(health.stage ?? null)
        setSpatiallmReady(health.spatiallmReady ?? null)
        setModel(health.model ?? null)
        return
      }

      // During long SpatialLM inference the server may be slow to respond — don't panic.
      if (inferring) return

      failStreak.current += 1
      if (failStreak.current >= 3) {
        setBackendOk(false)
      }
    }

    poll()
    const id = window.setInterval(poll, 5000)
    return () => {
      cancelled = true
      window.clearInterval(id)
    }
  }, [inferring])

  const backendLabel = (() => {
    if (inferring && backendOk) return '推論中...'
    if (backendOk === null) return '確認中...'
    if (backendOk) return `接続 OK${backendStage ? ` (${backendStage})` : ''}`
    return '未接続'
  })()

  const backendClass = inferring && backendOk
    ? styles.valWarn
    : backendOk
      ? styles.valOk
      : styles.valErr

  return (
    <div className={styles.panel}>
      <div className={styles.row}>
        <span className={styles.key}>Backend</span>
        <span className={backendClass}>{backendLabel}</span>
      </div>
      {backendOk && spatiallmReady != null && (
        <div className={styles.row}>
          <span className={styles.key}>SpatialLM</span>
          <span className={spatiallmReady ? styles.valOk : styles.valWarn}>
            {inferring ? 'running' : spatiallmReady ? 'ready' : '未ready'}
          </span>
        </div>
      )}
      {backendOk && model && (
        <div className={styles.row}>
          <span className={styles.key}>Model</span>
          <span className={styles.valSmall}>{model.split('/').pop()}</span>
        </div>
      )}
      <div className={styles.row}>
        <span className={styles.key}>回転</span>
        <span className={styles.val}>左ドラッグ</span>
      </div>
      <div className={styles.row}>
        <span className={styles.key}>パン</span>
        <span className={styles.val}>右ドラッグ / 中ドラッグ</span>
      </div>
      <div className={styles.row}>
        <span className={styles.key}>ズーム</span>
        <span className={styles.val}>スクロール / ピンチ</span>
      </div>
      <div className={styles.row}>
        <span className={styles.key}>スケール</span>
        <span className={styles.val}>Ctrl+スクロール / パネルドラッグ</span>
      </div>
    </div>
  )
}

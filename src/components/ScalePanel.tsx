import { useState, useRef, useEffect, useCallback } from 'react'
import styles from './ScalePanel.module.css'

interface ScalePanelProps {
  scale: number
  onScale: (value: number) => void
  dimensions: { x: number; y: number; z: number } | null
  measureActive: boolean
  onMeasureScale: () => void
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

function fmtM(v: number) {
  return v >= 100 ? v.toFixed(0) : v.toFixed(2)
}

export function ScalePanel({ scale, onScale, dimensions, measureActive, onMeasureScale }: ScalePanelProps) {
  const [inputText, setInputText] = useState(fmt(scale))
  const [heightText, setHeightText] = useState('')
  const editingRef = useRef(false)
  const dragRef    = useRef<{ startX: number; startScale: number } | null>(null)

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

  const handleReset = useCallback(() => {
    onScale(1)
    setInputText('1.000')
  }, [onScale])

  const applyHeight = useCallback(() => {
    const known = parseFloat(heightText)
    const worldHeight = dimensions?.y ?? 0
    if (isNaN(known) || known <= 0 || worldHeight <= 1e-9) return
    const newScale = clampScale((known * scale) / worldHeight)
    onScale(newScale)
    setInputText(fmt(newScale))
    setHeightText('')
  }, [heightText, dimensions, scale, onScale])

  return (
    <div className={styles.panel}>
      <span className={styles.title}>オブジェクト</span>
      <div className={styles.row}>
        <span
          className={styles.label}
          onPointerDown={handleLabelPointerDown}
          onPointerMove={handleLabelPointerMove}
          onPointerUp={handleLabelPointerUp}
          onPointerCancel={handleLabelPointerUp}
          title="左右にドラッグでスケール変更"
        >
          スケール ↔
        </span>
        <input
          className={styles.input}
          type="text"
          inputMode="decimal"
          value={inputText}
          onChange={e => setInputText(e.target.value)}
          onFocus={() => { editingRef.current = true }}
          onBlur={e => { editingRef.current = false; applyText(e.target.value) }}
          onKeyDown={e => {
            if (e.key === 'Enter') { applyText(inputText); e.currentTarget.blur() }
            if (e.key === 'Escape') {
              editingRef.current = false
              setInputText(fmt(scale))
              e.currentTarget.blur()
            }
          }}
        />
        <button
          className={styles.resetBtn}
          onClick={handleReset}
          title="1.0 にリセット"
        >
          ↺
        </button>
      </div>

      <div className={styles.divider} />

      <span className={styles.title}>メートル校正</span>

      {dimensions && (
        <div className={styles.dims}>
          実寸
          <span className={styles.dimsValue}>
            {fmtM(dimensions.x)} × {fmtM(dimensions.z)} × {fmtM(dimensions.y)}
          </span>
          m (幅×奥行×高さ)
        </div>
      )}

      <div className={styles.row}>
        <span className={styles.calibLabel}>高さを</span>
        <input
          className={styles.input}
          type="text"
          inputMode="decimal"
          placeholder="例: 2.5"
          value={heightText}
          onChange={e => setHeightText(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter') { applyHeight(); e.currentTarget.blur() }
            if (e.key === 'Escape') { setHeightText(''); e.currentTarget.blur() }
          }}
          title="既知の実際の高さ(m)を入力して合わせる"
        />
        <span className={styles.unit}>m</span>
        <button
          className={styles.applyBtn}
          onClick={applyHeight}
          title="入力した高さに合わせてスケールを校正"
        >
          ✓
        </button>
      </div>

      <button
        className={styles.measureBtn}
        onClick={onMeasureScale}
        data-active={measureActive}
        title="グリッド上で XYZ 軸に沿って線を引き、その長さを 1m として基準化"
      >
        {measureActive ? '計測中… (クリックで中止)' : '📏 線を引いて 1m を指定'}
      </button>

      <div className={styles.hint}>
        グリッド1マス=1m。実寸を実際の寸法に合わせると<br />
        平面検出(SpatialLM)もこのスケールで実行されます。
      </div>
    </div>
  )
}

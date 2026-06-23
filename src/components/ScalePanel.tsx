import { useState, useRef, useEffect, useCallback } from 'react'
import styles from './ScalePanel.module.css'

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
    </div>
  )
}

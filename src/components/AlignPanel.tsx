import styles from './ScalePanel.module.css'

export type AlignInfo = {
  detectedUp?: string
  hasManual: boolean
  upPreset: 'auto' | 'y_up' | 'z_up'
}

interface AlignPanelProps {
  info: AlignInfo
  onRotate: (axis: 'x' | 'y' | 'z', degrees: number) => void
  onResetManual: () => void
  onUpPreset: (preset: 'auto' | 'y_up' | 'z_up') => void
}

function RotBtn({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" className={styles.resetBtn} style={{ width: 'auto', padding: '0 8px', fontSize: 11 }} onClick={onClick}>
      {label}
    </button>
  )
}

export function AlignPanel({ info, onRotate, onResetManual, onUpPreset }: AlignPanelProps) {
  const upLabel = info.detectedUp ?? '—'

  return (
    <div className={styles.panel} style={{ bottom: 'auto', top: 20, left: 20, maxWidth: 280 }}>
      <span className={styles.title}>Orientation</span>
      <div className={styles.row} style={{ fontSize: 11, color: '#888' }}>
        auto: <span style={{ color: '#c0b8f0' }}>{upLabel}</span>
        {info.hasManual && <span style={{ color: '#7c6af7' }}> + manual</span>}
      </div>
      <div className={styles.row} style={{ flexWrap: 'wrap', gap: 4 }}>
        <span className={styles.label} style={{ cursor: 'default', minWidth: 28 }}>Up</span>
        {(['auto', 'y_up', 'z_up'] as const).map(p => (
          <button
            key={p}
            type="button"
            className={styles.resetBtn}
            style={{
              width: 'auto',
              padding: '0 8px',
              fontSize: 11,
              color: info.upPreset === p ? '#c0b8f0' : '#666',
              borderColor: info.upPreset === p ? 'rgba(124,106,247,0.5)' : undefined,
            }}
            onClick={() => onUpPreset(p)}
          >
            {p === 'auto' ? 'Auto' : p === 'y_up' ? 'Y' : 'Z'}
          </button>
        ))}
      </div>
      <div className={styles.row} style={{ flexWrap: 'wrap', gap: 4 }}>
        <RotBtn label="X−90" onClick={() => onRotate('x', -90)} />
        <RotBtn label="X+90" onClick={() => onRotate('x', 90)} />
        <RotBtn label="Y−90" onClick={() => onRotate('y', -90)} />
        <RotBtn label="Y+90" onClick={() => onRotate('y', 90)} />
        <RotBtn label="Z−90" onClick={() => onRotate('z', -90)} />
        <RotBtn label="Z+90" onClick={() => onRotate('z', 90)} />
        <button type="button" className={styles.resetBtn} title="手動回転をリセット" onClick={onResetManual}>↺</button>
      </div>
    </div>
  )
}

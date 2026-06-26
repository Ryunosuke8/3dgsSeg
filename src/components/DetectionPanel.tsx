import styles from './DetectionPanel.module.css'
import type { DetectionGroup, DetectSource } from '../hooks/useBabylonScene'

interface DetectionPanelProps {
  groups: DetectionGroup[]
  visibility: Record<string, boolean>
  source: DetectSource
  onToggle: (key: string, visible: boolean) => void
  onSetAll: (visible: boolean) => void
  onSolo: (key: string) => void
  onExport: () => void
  onClose: () => void
}

const SOURCE_LABEL: Record<DetectSource, string> = {
  spatiallm: 'SpatialLM',
  'ransac-wsl': 'WSL RANSAC',
  local: 'ローカル',
}

export function DetectionPanel({
  groups, visibility, source, onToggle, onSetAll, onSolo, onExport, onClose,
}: DetectionPanelProps) {
  const total = groups.reduce((sum, g) => sum + g.count, 0)
  const planeGroups = groups.filter(g => g.kind === 'plane')
  const objectGroups = groups.filter(g => g.kind === 'object')

  const renderRow = (g: DetectionGroup) => {
    const visible = visibility[g.key] !== false
    return (
      <div key={g.key} className={styles.row} data-visible={visible}>
        <label className={styles.check}>
          <input
            type="checkbox"
            checked={visible}
            onChange={e => onToggle(g.key, e.target.checked)}
          />
          <span
            className={styles.swatch}
            style={{ background: `rgb(${g.color[0]}, ${g.color[1]}, ${g.color[2]})` }}
          />
          <span className={styles.name} title={g.label}>{g.label}</span>
        </label>
        <span className={styles.count}>×{g.count}</span>
        <button
          className={styles.soloBtn}
          onClick={() => onSolo(g.key)}
          title="これだけ表示"
        >
          ◎
        </button>
      </div>
    )
  }

  return (
    <div className={styles.panel}>
      <div className={styles.header}>
        <span className={styles.title}>検出結果</span>
        <span className={styles.badge}>{SOURCE_LABEL[source]}</span>
        <button className={styles.closeBtn} onClick={onClose} title="閉じる">✕</button>
      </div>

      <div className={styles.toolbar}>
        <span className={styles.summary}>{groups.length} 種 / {total} 個</span>
        <button className={styles.miniBtn} onClick={() => onSetAll(true)}>全表示</button>
        <button className={styles.miniBtn} onClick={() => onSetAll(false)}>全非表示</button>
        <button className={styles.miniBtn} onClick={onExport} title="検出結果を JSON / txt で保存">💾 保存</button>
      </div>

      <div className={styles.list}>
        {planeGroups.length > 0 && <div className={styles.section}>構造</div>}
        {planeGroups.map(renderRow)}

        <div className={styles.section}>物体</div>
        {objectGroups.length > 0
          ? objectGroups.map(renderRow)
          : <div className={styles.empty}>物体は検出されませんでした</div>}
      </div>
    </div>
  )
}

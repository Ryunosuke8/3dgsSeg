import { useState } from 'react'
import styles from './DropZone.module.css'

interface DropZoneProps {
  onFile: (file: File) => void
}

export function DropZone({ onFile }: DropZoneProps) {
  const [isDragging, setIsDragging] = useState(false)

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault()
    setIsDragging(false)
    const file = e.dataTransfer.files[0]
    if (file?.name.toLowerCase().endsWith('.ply')) {
      onFile(file)
    }
  }

  return (
    <div
      className={styles.zone}
      data-dragging={isDragging}
      onDragOver={(e) => { e.preventDefault(); setIsDragging(true) }}
      onDragLeave={() => setIsDragging(false)}
      onDrop={handleDrop}
    >
      <div className={styles.content}>
        <div className={styles.icon}>◈</div>
        <p className={styles.title}>PLY ファイルをドロップ</p>
        <p className={styles.sub}>またはツールバーの「PLY ファイルを開く」をクリック</p>
        <p className={styles.formats}>対応形式: .ply (3D Gaussian Splatting)</p>
      </div>
    </div>
  )
}

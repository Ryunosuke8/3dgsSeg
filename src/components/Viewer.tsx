import { useRef, useEffect } from 'react'
import { useBabylonScene } from '../hooks/useBabylonScene'
import styles from './Viewer.module.css'

interface ViewerProps {
  onSceneReady: (controls: ReturnType<typeof useBabylonScene>) => void
  onCtrlScroll?: (scale: number) => void
}

export function Viewer({ onSceneReady, onCtrlScroll }: ViewerProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const controls = useBabylonScene(canvasRef, onCtrlScroll)
  const notifiedRef = useRef(false)

  useEffect(() => {
    if (!notifiedRef.current) {
      notifiedRef.current = true
      onSceneReady(controls)
    }
  }, [controls, onSceneReady])

  return (
    <canvas
      ref={canvasRef}
      className={styles.canvas}
    />
  )
}

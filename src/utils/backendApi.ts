import type { DetectedPlane, DetectedObject } from './detectPlanes'

const BACKEND_URL = import.meta.env.VITE_BACKEND_URL ?? 'http://localhost:8000'

export type BackendHealth = {
  ok: boolean
  status?: string
  stage?: string
  spatiallmReady?: boolean
  model?: string
}

export type DetectSource = 'spatiallm' | 'ransac-wsl' | 'local'

export type BackendDetectResult = {
  planes: DetectedPlane[]
  objects: DetectedObject[]
  source: DetectSource
  warnings?: string[]
  raw?: string
}

/** Returns whether the WSL/Python backend responds to /health. */
export async function checkBackendHealth(): Promise<BackendHealth> {
  try {
    const res = await fetch(`${BACKEND_URL}/health`, {
      signal: AbortSignal.timeout(8000),
    })
    if (!res.ok) return { ok: false }
    const data = (await res.json()) as {
      status?: string
      stage?: string
      spatiallmReady?: boolean
      model?: string
    }
    return {
      ok: true,
      status: data.status,
      stage: data.stage,
      spatiallmReady: data.spatiallmReady,
      model: data.model,
    }
  } catch {
    return { ok: false }
  }
}

/**
 * Send PLY to WSL backend for plane detection (SpatialLM auto, fallback server-side).
 * Returns null if backend is unavailable or finds no planes.
 */
export async function detectPlanesOnBackend(
  file: File,
  metricScale = 1,
): Promise<BackendDetectResult | null> {
  const form = new FormData()
  form.append('file', file)

  const scaleParam = metricScale > 0 ? metricScale : 1
  let res: Response
  try {
    res = await fetch(
      `${BACKEND_URL}/detect?method=auto&y_up=false&metric_scale=${scaleParam}`,
      {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(600_000),
      },
    )
  } catch {
    return null
  }

  if (!res.ok) {
    const detail = await res.text().catch(() => '')
    console.warn(`[Backend] /detect error ${res.status}`, detail.slice(0, 500))
    return null
  }

  let data: {
    planes?: DetectedPlane[]
    objects?: DetectedObject[]
    source?: string
    warnings?: string[]
    pointCount?: number
    elapsedSec?: number
    raw?: string
  }
  try {
    data = await res.json()
  } catch {
    return null
  }

  const planes = Array.isArray(data.planes) ? data.planes : []
  const objects = Array.isArray(data.objects) ? data.objects : []

  if (planes.length === 0 && objects.length === 0) {
    console.warn('[Backend] no planes/objects:', data.warnings)
    return null
  }

  const source: DetectSource =
    data.source === 'spatiallm' ? 'spatiallm'
    : data.source === 'ransac-wsl' ? 'ransac-wsl'
    : 'ransac-wsl'

  console.log(
    `[Backend] ${planes.length} planes, ${objects.length} objects via ${source}` +
    (data.elapsedSec != null ? ` (${data.elapsedSec}s)` : ''),
  )
  if (data.warnings?.length) {
    console.warn('[Backend]', data.warnings.join('; '))
  }

  return { planes, objects, source, warnings: data.warnings, raw: data.raw }
}

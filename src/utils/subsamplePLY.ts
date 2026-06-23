/**
 * Subsample a binary-little-endian PLY by keeping 1-of-every-N vertices.
 * Returns the original buffer unchanged if ratio >= 1.0 or the format is unsupported.
 */
export function subsamplePLY(buffer: ArrayBuffer, ratio: number): ArrayBuffer {
  if (ratio >= 1.0) return buffer

  const view = new Uint8Array(buffer)

  // Locate 'end_header' + newline (handles \n and \r\n)
  let headerEnd = -1
  const limit = Math.min(view.length - 11, 65536)
  for (let i = 0; i < limit; i++) {
    if (view[i]   === 0x65 && view[i+1] === 0x6e && view[i+2] === 0x64 &&
        view[i+3] === 0x5f && view[i+4] === 0x68 && view[i+5] === 0x65 &&
        view[i+6] === 0x61 && view[i+7] === 0x64 && view[i+8] === 0x65 &&
        view[i+9] === 0x72) {
      let j = i + 10
      if (j < view.length && view[j] === 0x0d) j++ // \r
      if (j < view.length && view[j] === 0x0a) j++ // \n
      headerEnd = j
      break
    }
  }
  if (headerEnd < 0) return buffer

  const header = new TextDecoder('ascii').decode(view.subarray(0, headerEnd))

  if (!header.includes('binary_little_endian')) return buffer

  const vtxMatch = header.match(/element vertex\s+(\d+)/)
  if (!vtxMatch) return buffer
  const vertexCount = parseInt(vtxMatch[1], 10)

  const TYPE_BYTES: Record<string, number> = {
    char: 1, uchar: 1, int8: 1, uint8: 1,
    short: 2, ushort: 2, int16: 2, uint16: 2,
    int: 4, uint: 4, float: 4, int32: 4, uint32: 4,
    double: 8, float64: 8, int64: 8, uint64: 8,
  }

  let inVertex = false
  let stride = 0
  let hasListProp = false

  for (const line of header.split('\n')) {
    const t = line.trim()
    if (t.startsWith('element vertex')) {
      inVertex = true
    } else if (t.startsWith('element ')) {
      inVertex = false
    } else if (inVertex && t.startsWith('property ')) {
      const parts = t.split(/\s+/)
      if (parts[1] === 'list') { hasListProp = true; break }
      stride += TYPE_BYTES[parts[1]] ?? 0
    }
  }

  if (hasListProp || stride === 0) return buffer
  if (headerEnd + vertexCount * stride > view.length + 4) return buffer

  const step = Math.max(1, Math.round(1.0 / ratio))
  const newCount = Math.ceil(vertexCount / step)

  const newHeader = header.replace(/element vertex\s+\d+/, `element vertex ${newCount}`)
  const newHeaderBytes = new TextEncoder().encode(newHeader)

  const out = new Uint8Array(newHeaderBytes.length + newCount * stride)
  out.set(newHeaderBytes)

  let w = 0
  for (let i = 0; i < vertexCount && w < newCount; i += step) {
    const src = headerEnd + i * stride
    out.set(view.subarray(src, src + stride), newHeaderBytes.length + w * stride)
    w++
  }

  return out.buffer
}

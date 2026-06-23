const TYPE_BYTES: Record<string, number> = {
  char: 1, uchar: 1, int8: 1, uint8: 1,
  short: 2, ushort: 2, int16: 2, uint16: 2,
  int: 4, uint: 4, float: 4, int32: 4, uint32: 4,
  double: 8, float64: 8, int64: 8, uint64: 8,
}

interface PropInfo {
  name: string
  type: string
  offset: number
}

function readProp(dv: DataView, base: number, type: string): number {
  switch (type) {
    case 'float': case 'float32': return dv.getFloat32(base, true)
    case 'double': case 'float64': return dv.getFloat64(base, true)
    case 'int': case 'int32': return dv.getInt32(base, true)
    case 'uint': case 'uint32': return dv.getUint32(base, true)
    case 'short': case 'int16': return dv.getInt16(base, true)
    case 'ushort': case 'uint16': return dv.getUint16(base, true)
    case 'char': case 'int8': return dv.getInt8(base)
    case 'uchar': case 'uint8': return dv.getUint8(base)
    default: return 0
  }
}

export function extractPLYPositions(buffer: ArrayBuffer, maxPoints = 30000): Float32Array | null {
  const bytes = new Uint8Array(buffer)

  let headerEnd = -1
  const limit = Math.min(bytes.length - 11, 65536)
  for (let i = 0; i < limit; i++) {
    if (
      bytes[i]   === 0x65 && bytes[i+1] === 0x6e && bytes[i+2] === 0x64 &&
      bytes[i+3] === 0x5f && bytes[i+4] === 0x68 && bytes[i+5] === 0x65 &&
      bytes[i+6] === 0x61 && bytes[i+7] === 0x64 && bytes[i+8] === 0x65 &&
      bytes[i+9] === 0x72
    ) {
      let j = i + 10
      if (j < bytes.length && bytes[j] === 0x0d) j++
      if (j < bytes.length && bytes[j] === 0x0a) j++
      headerEnd = j
      break
    }
  }
  if (headerEnd < 0) return null

  const header = new TextDecoder('ascii').decode(bytes.subarray(0, headerEnd))
  if (!header.includes('binary_little_endian')) return null

  const vtxMatch = header.match(/element vertex\s+(\d+)/)
  if (!vtxMatch) return null
  const vertexCount = parseInt(vtxMatch[1], 10)

  const props: PropInfo[] = []
  let inVertex = false
  let offset = 0

  for (const rawLine of header.split('\n')) {
    const t = rawLine.trim()
    if (t.startsWith('element vertex')) {
      inVertex = true
      offset = 0
    } else if (t.startsWith('element ') && !t.startsWith('element vertex')) {
      inVertex = false
    } else if (inVertex && t.startsWith('property ')) {
      const parts = t.split(/\s+/)
      if (parts[1] === 'list') { inVertex = false; continue }
      const type = parts[1]
      const name = parts[2]
      props.push({ name, type, offset })
      offset += TYPE_BYTES[type] ?? 0
    }
  }

  const stride = offset
  if (stride === 0) return null

  const xProp = props.find(p => p.name === 'x')
  const yProp = props.find(p => p.name === 'y')
  const zProp = props.find(p => p.name === 'z')
  if (!xProp || !yProp || !zProp) return null

  const step = Math.max(1, Math.ceil(vertexCount / maxPoints))
  const count = Math.ceil(vertexCount / step)
  const out = new Float32Array(count * 3)
  const dv = new DataView(buffer, headerEnd)
  let w = 0

  for (let i = 0; i < vertexCount && w < count; i += step) {
    const base = i * stride
    out[w*3]   = readProp(dv, base + xProp.offset, xProp.type)
    out[w*3+1] = readProp(dv, base + yProp.offset, yProp.type)
    out[w*3+2] = readProp(dv, base + zProp.offset, zProp.type)
    w++
  }

  return w > 0 ? out.subarray(0, w * 3) : null
}

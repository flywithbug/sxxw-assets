const ascii = new TextDecoder('utf-8', {fatal: true})
const utf16 = new TextDecoder('utf-16be', {fatal: true})
const svgNS = 'http://www.w3.org/2000/svg'
const argumentCounts = {M: 2, L: 2, Q: 4, C: 6, Z: 0}

// GlobeLandmarks.plist is a binary property list containing [String: Data].
export function readCityLandmarks(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
  const trailer = bytes.length - 32
  const invalid = () => { throw new Error('地标绘图文件格式无效') }

  function unsigned(start, size, end = bytes.length) {
    if (start < 0 || size < 1 || size > 8 || start + size > end) invalid()
    let value = 0
    for (let i = start; i < start + size; i++) value = value * 256 + bytes[i]
    if (!Number.isSafeInteger(value)) invalid()
    return value
  }

  if (trailer < 9 || ascii.decode(bytes.subarray(0, 8)) !== 'bplist00') invalid()
  const offsetSize = bytes[trailer + 6]
  const referenceSize = bytes[trailer + 7]
  const objectCount = unsigned(trailer + 8, 8)
  const root = unsigned(trailer + 16, 8)
  const offsetTable = unsigned(trailer + 24, 8)
  if (!offsetSize || offsetSize > 8 || !referenceSize || referenceSize > 8 ||
      offsetTable < 8 || offsetTable >= trailer ||
      objectCount !== (trailer - offsetTable) / offsetSize || root >= objectCount) invalid()

  function object(reference) {
    if (reference >= objectCount) invalid()
    const offset = unsigned(offsetTable + reference * offsetSize, offsetSize, trailer)
    if (offset < 8 || offset >= offsetTable) invalid()
    const marker = bytes[offset]
    let start = offset + 1
    let size = marker & 15
    if (size === 15) {
      if (start >= offsetTable) invalid()
      const lengthMarker = bytes[start++]
      if (lengthMarker >> 4 !== 1 || (lengthMarker & 15) > 3) invalid()
      const lengthSize = 2 ** (lengthMarker & 15)
      size = unsigned(start, lengthSize, offsetTable)
      start += lengthSize
    }
    return {kind: marker >> 4, start, size}
  }

  function payload({start, size}, scale = 1) {
    if (size > (offsetTable - start) / scale) invalid()
    return bytes.subarray(start, start + size * scale)
  }

  const dictionary = object(root)
  if (dictionary.kind !== 13 || dictionary.size > (offsetTable - dictionary.start) / (2 * referenceSize)) invalid()
  const records = new Map()
  const valueRefs = dictionary.start + dictionary.size * referenceSize
  for (let index = 0; index < dictionary.size; index++) {
    const position = index * referenceSize
    const key = object(unsigned(dictionary.start + position, referenceSize, offsetTable))
    const value = object(unsigned(valueRefs + position, referenceSize, offsetTable))
    if ((key.kind !== 5 && key.kind !== 6) || value.kind !== 4) invalid()
    const id = key.kind === 5 ? ascii.decode(payload(key)) : utf16.decode(payload(key, 2))
    if (!id || records.has(id)) invalid()
    records.set(id, payload(value))
  }

  // Decode only the drawing requested by the viewer.
  return {
    size: records.size,
    has: id => records.has(id),
    get(id) {
      const drawing = records.get(id)
      if (drawing) return JSON.parse(ascii.decode(drawing))
    }
  }
}

function strokeElement(document, data) {
  const {ops, values, matrix, fill = 0, stroke = 1.4, opacity = 1} = data ?? {}
  if (typeof ops !== 'string' || !Array.isArray(values) || !values.every(Number.isFinite) ||
      !Number.isFinite(fill) || fill < 0 || fill > 1 ||
      !Number.isFinite(stroke) || stroke < 0 ||
      !Number.isFinite(opacity) || opacity < 0 || opacity > 1 ||
      (matrix !== undefined &&
        (!Array.isArray(matrix) || matrix.length !== 6 || !matrix.every(Number.isFinite)))) return null

  let element
  if (ops === 'O') {
    const [x, y, radius] = values
    if (values.length !== 3 || radius <= 0) return null
    element = document.createElementNS(svgNS, 'circle')
    element.setAttribute('cx', x)
    element.setAttribute('cy', y)
    element.setAttribute('r', radius)
  } else {
    if (!ops.startsWith('M')) return null
    let offset = 0
    const path = []
    for (const command of ops) {
      const count = argumentCounts[command]
      if (count === undefined || offset + count > values.length) return null
      path.push(command, ...values.slice(offset, offset + count))
      offset += count
    }
    if (offset !== values.length) return null
    element = document.createElementNS(svgNS, 'path')
    element.setAttribute('d', path.join(' '))
  }

  element.setAttribute('fill', fill ? 'currentColor' : 'none')
  element.setAttribute('fill-opacity', fill)
  element.setAttribute('stroke', stroke ? 'currentColor' : 'none')
  element.setAttribute('stroke-width', stroke)
  element.setAttribute('opacity', opacity)
  if (matrix) element.setAttribute('transform', `matrix(${matrix.join(' ')})`)
  return element
}

export function renderCityLandmark(container, strokes, label) {
  container.replaceChildren()
  if (!Array.isArray(strokes) || !strokes.length) return null
  const document = container.ownerDocument
  const svg = document.createElementNS(svgNS, 'svg')
  svg.setAttribute('viewBox', '0 0 200 91')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  if (label) {
    svg.setAttribute('role', 'img')
    svg.setAttribute('aria-label', label)
  } else {
    svg.setAttribute('aria-hidden', 'true')
  }
  for (const stroke of strokes) {
    const element = strokeElement(document, stroke)
    if (!element) return null
    svg.append(element)
  }
  container.append(svg)
  return svg
}

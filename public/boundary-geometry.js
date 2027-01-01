const coordinateScale = 1_000_000
const maxFeatures = 500
const defaultPointBudget = 140_000
// A selected city may span many small islands. The current archives peak at
// 2,424 polygons and 63,167 vertices per target, including subordinate counties.
const maxCityFeatures = 4096
const cityPointBudget = 300_000

const boundaryColumns = `
  SELECT a.id AS areaID, a.atlasID, COALESCE(a.visitID, a.atlasID) AS visitID,
         a.priority, a.layer, a.countyCode, c.name AS countyName, a.rings,
         b.minX, b.minY, b.maxX, b.maxY,
         CAST(b.maxX - b.minX AS REAL) * (b.maxY - b.minY) AS areaSize
`
const boundarySort = 'ORDER BY areaSize DESC, a.priority DESC, a.id LIMIT ?'
const administrative = "a.administrative = 1 AND COALESCE(a.visitID, a.atlasID) <> ''"
const viewportQuery = `
  ${boundaryColumns}
  FROM bounds AS b
  CROSS JOIN areas AS a ON a.id = b.id
  LEFT JOIN counties AS c ON c.code = a.countyCode
  WHERE b.minX <= ? AND b.maxX >= ? AND b.minY <= ? AND b.maxY >= ?
    AND ${administrative}
  ${boundarySort}
`
function cityQuery(scope) {
  // atlas_areas includes the area's own polygons and those of its children.
  // A visit ID can cover several atlas entries. Only use it for a shared link.
  let match = 'a.atlasID = ?'
  if (scope === 'region') match = 'a.id IN (SELECT areaID FROM atlas_areas WHERE atlasID = ?)'
  if (scope === 'shared') match = 'COALESCE(a.visitID, a.atlasID) = ?'
  return `
  ${boundaryColumns}
  FROM areas AS a
  CROSS JOIN bounds AS b ON b.id = a.id
  LEFT JOIN counties AS c ON c.code = a.countyCode
  WHERE ${match} AND ${administrative}
  ${boundarySort}
  `
}

// Each polygon stores an exterior ring and zero or more holes. Each ring
// starts at the origin and accumulates ZigZag-encoded E6 coordinate deltas.
export function decodeBoundaryRings(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length > 8 * 1024 * 1024) return null
  let offset = 0
  function readUnsigned() {
    let value = 0
    for (let shift = 0; shift <= 28 && offset < bytes.length; shift += 7) {
      const byte = bytes[offset++]
      value += (byte & 127) * 2 ** shift
      if (byte < 128) return value
    }
    return null
  }
  const delta = encoded => encoded % 2 ? -(encoded + 1) / 2 : encoded / 2

  const ringCount = readUnsigned()
  if (!ringCount || ringCount > (bytes.length - offset) / 7) return null
  const rings = []
  for (let index = 0; index < ringCount; index++) {
    const pointCount = readUnsigned()
    if (pointCount === null || pointCount < 3 || pointCount > (bytes.length - offset) / 2) return null

    let longitude = 0
    let latitude = 0
    const ring = []
    for (let point = 0; point < pointCount; point++) {
      const x = readUnsigned()
      const y = readUnsigned()
      if (x === null || y === null) return null
      longitude += delta(x)
      latitude += delta(y)
      if (Math.abs(longitude) > 180 * coordinateScale || Math.abs(latitude) > 90 * coordinateScale) return null
      ring.push([longitude / coordinateScale, latitude / coordinateScale])
    }
    ring.push(ring[0])
    rings.push(ring)
  }
  return offset === bytes.length ? rings : null
}

function viewportIntervals({west, south, east, north}) {
  if (![west, south, east, north].every(Number.isFinite)) throw new TypeError('Invalid boundary viewport')
  const top = Math.min(north, 90)
  const bottom = Math.max(south, -90)
  if (bottom > top) return []

  const span = east - west
  if (Math.abs(span) >= 360) return [[-180, bottom, 180, top]]
  const normalizedWest = ((west + 180) % 360 + 360) % 360 - 180
  const normalizedEast = normalizedWest + (span >= 0 ? span : span + 360)
  if (normalizedEast <= 180) return [[normalizedWest, bottom, normalizedEast, top]]
  return [[normalizedWest, bottom, 180, top], [-180, bottom, normalizedEast - 360, top]]
}

function squaredDistance(point, start, end) {
  const dx = end[0] - start[0]
  const dy = end[1] - start[1]
  const length = dx * dx + dy * dy
  const t = length ? Math.max(0, Math.min(1, ((point[0] - start[0]) * dx + (point[1] - start[1]) * dy) / length)) : 0
  const x = point[0] - start[0] - dx * t
  const y = point[1] - start[1] - dy * t
  return x * x + y * y
}

function simplifyRing(ring, tolerance) {
  if (!tolerance || ring.length <= 4) return ring

  const last = ring.length - 1
  const kept = new Uint8Array(ring.length)
  kept[0] = kept[last] = 1
  const ranges = [[0, last]]
  const threshold = tolerance * tolerance
  while (ranges.length) {
    const [start, end] = ranges.pop()
    let split = -1
    let greatest = threshold
    for (let index = start + 1; index < end; index++) {
      const distance = squaredDistance(ring[index], ring[start], ring[end])
      if (distance <= greatest) continue
      greatest = distance
      split = index
    }
    if (split < 0) continue
    kept[split] = 1
    ranges.push([start, split], [split, end])
  }
  const simplified = ring.filter((_, index) => kept[index])
  // A narrow island or hole may collapse at this display scale. Keep its
  // original ring rather than removing the island or filling the hole.
  return simplified.length >= 4 ? simplified : ring
}

function boundaryName(row, names) {
  const named = names instanceof Map ? names.get(row.visitID) : names?.[row.visitID]
  return row.countyName || (typeof named === 'string' && named) || row.visitID
}

function decodeFeatures(rows, count, {tolerance = 0, names = null, pointBudget = defaultPointBudget}) {
  const budget = Number.isFinite(pointBudget) ? Math.max(4, Math.floor(pointBudget)) : defaultPointBudget
  const simplify = Number.isFinite(tolerance) && tolerance > 0 ? tolerance : 0

  const features = []
  let truncated = rows.length > count
  let usedPoints = 0
  for (const row of rows.slice(0, count)) {
    const decoded = decodeBoundaryRings(row.rings)
    if (!decoded) {
      truncated = true
      continue
    }
    const rings = simplify ? decoded.map(ring => simplifyRing(ring, simplify)) : decoded
    const pointCount = rings.reduce((total, ring) => total + ring.length, 0)
    if (usedPoints + pointCount > budget) {
      truncated = true
      continue
    }
    usedPoints += pointCount
    features.push({
      key: String(row.areaID),
      id: row.visitID,
      atlasID: row.atlasID,
      name: boundaryName(row, names),
      priority: row.priority,
      layer: row.layer,
      countyCode: row.countyCode,
      bbox: [row.minX, row.minY, row.maxX, row.maxY].map(value => value / coordinateScale),
      rings
    })
  }
  return {features, truncated}
}

function featureLimit(limit, maximum = maxFeatures) {
  return Number.isFinite(limit) ? Math.max(1, Math.min(maximum, Math.floor(limit))) : maximum
}

/**
 * Query one administrative SQLite database in an E6 R-tree. Geometry and
 * bounding boxes are returned in WGS84 degrees, with the largest faces first.
 */
export function queryBoundaryFeatures(db, viewport, options = {}) {
  const count = featureLimit(options.limit)
  const uniqueRows = new Map()
  for (const [west, south, east, north] of viewportIntervals(viewport)) {
    const rows = db.selectObjects(viewportQuery, [
      Math.ceil(east * coordinateScale), Math.floor(west * coordinateScale),
      Math.ceil(north * coordinateScale), Math.floor(south * coordinateScale), count + 1
    ])
    for (const row of rows) uniqueRows.set(row.areaID, row)
  }
  const rows = [...uniqueRows.values()].sort((a, b) =>
    b.areaSize - a.areaSize || b.priority - a.priority || a.areaID - b.areaID
  )
  return decodeFeatures(rows, count, options)
}

export function queryBoundaryCity(db, id, options = {}) {
  const count = featureLimit(options.limit, maxCityFeatures)
  const rows = db.selectObjects(cityQuery(options.scope), [id, count + 1])
  return decodeFeatures(rows, count, {pointBudget: cityPointBudget, ...options})
}

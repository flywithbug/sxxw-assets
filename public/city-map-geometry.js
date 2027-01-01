// Use a local origin so very small shapes retain their precision in Path2D.
// Keep each ring continuous even when its longitudes cross the date line.
export function outline(rings, longitude, latitude) {
  const path = new Path2D()
  const bounds = [Infinity, Infinity, -Infinity, -Infinity]
  for (const ring of rings) {
    let x = 0
    for (let i = 0; i < ring.length; i++) {
      const raw = ring[i][0] - longitude
      x = raw + 360 * Math.round((x - raw) / 360)
      const y = latitude - ring[i][1]
      if (i) path.lineTo(x, y)
      else path.moveTo(x, y)
      bounds[0] = Math.min(bounds[0], x)
      bounds[1] = Math.min(bounds[1], y)
      bounds[2] = Math.max(bounds[2], x)
      bounds[3] = Math.max(bounds[3], y)
    }
    path.closePath()
  }
  return {path, bounds}
}

function include(box, [left, top, right, bottom]) {
  return [Math.min(box[0], left), Math.min(box[1], top), Math.max(box[2], right), Math.max(box[3], bottom)]
}

const origin = [0, 0, 0, 0]
const size = ([left, top, right, bottom]) => (right - left) * (bottom - top)

function countryOutline(rings, lon, lat) {
  const path = new Path2D()
  const parts = rings.map(ring => {
    const part = outline([ring], lon, lat)
    path.addPath(part.path)
    return part.bounds
  })
  // Remote overseas rocks can shrink the mainland to a few pixels. Keep all
  // coastlines in the path, frame the main group and always include the pin.
  const main = parts.reduce((a, b) => size(a) >= size(b) ? a : b)
  const margin = Math.max(main[2] - main[0], main[3] - main[1]) * .8
  let bounds = include(main, origin)
  for (const part of parts) {
    if (part[0] < main[2] + margin && part[2] > main[0] - margin &&
        part[1] < main[3] + margin && part[3] > main[1] - margin) bounds = include(bounds, part)
  }
  return {path, bounds}
}

export function prepareMap(city, rings, shape) {
  const lon = city.mapLongitude ?? city.longitude
  const lat = city.mapLatitude ?? city.latitude
  const country = rings?.length ? countryOutline(rings, lon, lat) : null
  const areas = []
  let bounds = null
  for (const polygon of shape?.polygons ?? []) {
    const area = outline(polygon.rings, lon, lat)
    areas.push({...area, code: polygon.code})
    bounds = bounds ? include(bounds, area.bounds) : area.bounds
  }
  const pin = city.boundary?.scope === 'shared' && !shape?.download
  if (bounds && pin) bounds = include(bounds, origin)
  if (country && bounds) country.bounds = include(country.bounds, bounds)
  return {city, lat, country, areas, bounds, pin, shape}
}

// Choose the larger of the two unobscured rectangles beside or below the inset.
export function fitMap(bounds, latitude, width, height, insetWidth, insetHeight, small) {
  const [left, top, right, bottom] = bounds
  const x = (left + right) / 2
  const y = (top + bottom) / 2
  const ratio = Math.max(.05, Math.cos((latitude - y) * Math.PI / 180))
  const pad = small ? 7 : 17
  const boxWidth = Math.max((right - left) * ratio, .000001)
  const boxHeight = Math.max(bottom - top, .000001)
  const scale = (w, h) => Math.min((w - 2 * pad) / boxWidth, (h - 2 * pad) / boxHeight)
  const beside = scale(width - insetWidth, height)
  const below = scale(width, height - insetHeight)
  const sy = Math.max(beside, below)
  const sx = sy * ratio
  const cx = beside >= below ? Math.min(width / 2, width - insetWidth - pad - boxWidth * sy / 2) : width / 2
  const cy = beside >= below ? height / 2 : Math.max(height / 2, insetHeight + pad + boxHeight * sy / 2)
  return {sx, sy, tx: cx - x * sx, ty: cy - y * sy}
}

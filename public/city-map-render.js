import {fitMap} from './city-map-geometry.js'

const miss = () => ''

// Aim for a readable 1, 2 or 5 × 10ⁿ interval at the map's central latitude.
function interval(maximum) {
  const unit = 10 ** Math.floor(Math.log10(maximum))
  return (maximum >= 5 * unit ? 5 : maximum >= 2 * unit ? 2 : 1) * unit
}

function decorations(ctx, width, height, sy, ink, halo) {
  // The left and bottom margins stay clear even when fitMap places the
  // entire region below the inset on a narrow screen.
  ctx.fillStyle = ink
  ctx.strokeStyle = halo
  ctx.lineWidth = 2.5
  ctx.font = 'bold 10px system-ui, sans-serif'
  ctx.textAlign = 'center'
  ctx.strokeText('N', 10, 16)
  ctx.fillText('N', 10, 16)
  ctx.beginPath()
  ctx.moveTo(10, 19)
  ctx.lineTo(15, 34)
  ctx.lineTo(10, 30)
  ctx.lineTo(5, 34)
  ctx.closePath()
  ctx.stroke()
  ctx.fill()

  const metersPerPixel = 111195 / sy
  const meters = interval(Math.min(72, width * .24) * metersPerPixel)
  const length = meters / metersPerPixel
  const label = meters >= 1000 ? `${meters / 1000} km` : `${Number(meters.toPrecision(3))} m`
  const y = height - 6
  ctx.beginPath()
  ctx.moveTo(10, y - 4)
  ctx.lineTo(10, y)
  ctx.lineTo(10 + length, y)
  ctx.lineTo(10 + length, y - 4)
  ctx.font = '600 10px system-ui, sans-serif'
  ctx.textAlign = 'left'
  ctx.strokeText(label, 16 + length, y + 1)
  ctx.fillText(label, 16 + length, y + 1)
  ctx.lineWidth = 3.5
  ctx.stroke()
  ctx.strokeStyle = ink
  ctx.lineWidth = 1.5
  ctx.stroke()
}

function marker(ctx, x, y, radius, color, halo) {
  ctx.beginPath()
  ctx.arc(x, y, radius, 0, 2 * Math.PI)
  ctx.strokeStyle = halo
  ctx.lineWidth = radius * .85
  ctx.stroke()
  ctx.fillStyle = color
  ctx.fill()
}

export function paintMap(canvas, map, {
  national = false, small = false, selected = '', insetWidth = 0, insetHeight = 0
} = {}) {
  const {width, height} = canvas.getBoundingClientRect()
  const ctx = canvas.getContext('2d')
  if (!ctx || !width || !height) return miss
  const density = Math.min(3, window.devicePixelRatio || 1)
  const w = Math.round(width * density), h = Math.round(height * density)
  if (canvas.width !== w) canvas.width = w
  if (canvas.height !== h) canvas.height = h
  const style = getComputedStyle(canvas)
  const tone = key => style.getPropertyValue('--map-' + key).trim()
  const {country, areas} = map
  const bounds = (national && country?.bounds) || map.bounds || country?.bounds
  ctx.save()
  ctx.setTransform(w / width, 0, 0, h / height, 0, 0)
  ctx.fillStyle = tone('water')
  ctx.fillRect(0, 0, width, height)
  if (!bounds) {
    marker(ctx, width / 2, height / 2, small ? 3 : 5, tone('pin'), tone('land'))
    ctx.restore()
    return miss
  }

  const {sx, sy, tx, ty} = fitMap(bounds, map.lat, width, height, insetWidth, insetHeight, small)
  const matrix = {a: sx, d: sy, e: tx, f: ty}
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'
  // Project the geometry before stroking so the outline has the same visual
  // weight along both axes, including at high latitudes.
  function draw(item, fill, stroke, weight) {
    const path = new Path2D()
    path.addPath(item.path, matrix)
    ctx.fillStyle = fill
    ctx.strokeStyle = stroke
    ctx.lineWidth = weight
    ctx.fill(path, 'evenodd')
    ctx.stroke(path)
  }
  if (country) {
    draw(country, tone('land'), tone(national ? 'detail-edge' : 'country-edge'), small ? .8 : national ? 1.4 : 1)
  }
  const green = tone('area'), edge = tone('outline')
  const yellow = tone('highlight'), accent = tone('accent')
  const weight = small || national ? .55 : 1.1
  const active = []
  for (const area of areas) {
    if (selected && area.code === selected) active.push(area)
    else draw(area, green, edge, weight)
  }
  for (const area of active) draw(area, yellow, accent, weight * 1.8)
  if (national || map.pin || !areas.length) {
    marker(ctx, tx, ty, small ? 2.8 : 4.6, tone('pin'), tone('land'))
  }
  if (!small) decorations(ctx, width, height, sy, tone('outline'), tone('land'))
  ctx.restore()

  // Use the original paths for picking. The input and the fitted transform
  // are both in CSS pixels, independent of the canvas backing resolution.
  return (x, y) => {
    const px = (x - tx) / sx, py = (y - ty) / sy
    const hit = ({path, code, bounds: [left, top, right, bottom]}) => code &&
      px >= left && px <= right && py >= top && py <= bottom && ctx.isPointInPath(path, px, py, 'evenodd')
    return (active.find(hit) || areas.findLast(hit))?.code || ''
  }
}

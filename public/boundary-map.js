import {loadCountryOutlines} from './country-outlines.js'

const get = id => document.getElementById(id)
const manifestURL = new URL(get('boundary-manifest').href)
const workerURL = new URL('./boundary-worker.js?v=city-scope', import.meta.url)
const canvas = get('boundary-map')
const context = canvas.getContext('2d')
const selector = get('map-dataset')
const loadButton = get('map-load')
const status = get('map-status')
const selection = get('map-selection')
const cityLink = get('map-city-link')
const home = {longitude: 0, latitude: 9, zoom: 1}
const places = {
  'CityBoundaries.sqlite': {name: '主库', longitude: 107, latitude: 34, zoom: 5.5},
  'CityBoundaries-US.sqlite': {name: '美国', longitude: -98, latitude: 39, zoom: 5.5},
  'CityBoundaries-World.sqlite': {name: '境外补充', longitude: 16, latitude: 47, zoom: 7}
}
const databaseNames = new Map([
  ['main', 'CityBoundaries.sqlite'],
  ['us', 'CityBoundaries-US.sqlite'],
  ['world', 'CityBoundaries-World.sqlite']
])
const displayNames = new Intl.DisplayNames(['zh-CN'], {type: 'region'})
const number = new Intl.NumberFormat('zh-CN')
const darkMode = matchMedia('(prefers-color-scheme: dark)')
const clamp = (value, min, max) => Math.max(min, Math.min(max, value))
const wrapLongitude = value => ((value + 180) % 360 + 360) % 360 - 180

let manifest
let worker
let ready = false
let lastRequest = 0
let queryTimer
let countries = []
let details = []
let hits = []
let countryError = ''
let selected
let linkedPlace = readLinkedPlace()
let linkedShapes = []
let linkedKeys = new Set()
let linkedMessage = ''
let findingCity = false
let fitPending = false
let pointer
let raf
let width = 0, height = 0, density = 1
const view = {...home}

function readLinkedPlace() {
  const params = new URLSearchParams(location.search)
  const database = databaseNames.get(params.get('db'))
  const readId = value => /^[a-z0-9][a-z0-9_.-]{0,63}$/i.test(value ?? '') ? value : null
  const atlasID = database ? readId(params.get('city')) : null
  const directoryID = readId(params.get('place')) ?? atlasID
  const getCoordinate = (param, limit) => {
    const value = params.get(param)?.trim()
    const degrees = value ? Number(value) : NaN
    return Number.isFinite(degrees) && Math.abs(degrees) <= limit ? degrees : null
  }
  const latitude = getCoordinate('lat', 90)
  const longitude = getCoordinate('lon', 180)
  const coordinate = latitude !== null && longitude !== null ? {latitude, longitude} : null
  if (!coordinate && !atlasID) return null
  const scope = atlasID && ['region', 'shared'].includes(params.get('scope')) ? params.get('scope') : 'direct'
  const name = params.get('name')?.trim().slice(0, 100) || atlasID || '目录地点'
  const owner = params.get('owner')?.trim().slice(0, 100) || atlasID
  return {database, atlasID, coordinate, name, scope, owner, directoryID}
}

function distanceFromLongitude(longitude, reference) {
  return wrapLongitude(longitude - reference)
}

function pathFeature(item) {
  const path = new Path2D()
  const bounds = [Infinity, Infinity, -Infinity, -Infinity]
  const reference = item.rings[0][0][0]
  for (const ring of item.rings) {
    let last = reference
    ring.forEach(([longitude, latitude], index) => {
      last += distanceFromLongitude(longitude, last)
      const y = -latitude
      if (index === 0) path.moveTo(last, y)
      else path.lineTo(last, y)
      bounds[0] = Math.min(bounds[0], last)
      bounds[1] = Math.min(bounds[1], y)
      bounds[2] = Math.max(bounds[2], last)
      bounds[3] = Math.max(bounds[3], y)
    })
    path.closePath()
  }
  return {path, bounds, name: item.name, id: item.id, atlasID: item.atlasID, key: item.key, layer: item.layer, region: item.region}
}

function scale() {
  return Math.min(width / 360, height / 174) * view.zoom
}

function viewport() {
  const factor = scale()
  return {
    west: view.longitude - width / (2 * factor),
    east: view.longitude + width / (2 * factor),
    south: view.latitude - height / (2 * factor),
    north: view.latitude + height / (2 * factor)
  }
}

function render() {
  if (!width || !height) return
  const factor = scale()
  const palette = getComputedStyle(canvas)
  const tone = name => palette.getPropertyValue(`--map-${name}`).trim()
  const area = viewport()
  context.setTransform(density, 0, 0, density, 0, 0)
  context.clearRect(0, 0, width, height)
  context.translate(width / 2 - view.longitude * factor, height / 2 + view.latitude * factor)
  context.scale(factor, factor)
  context.strokeStyle = tone('grid')
  context.lineWidth = .75 / factor
  const step = view.zoom < 3 ? 30 : view.zoom < 10 ? 10 : view.zoom < 28 ? 5 : 1
  context.beginPath()
  for (let x = Math.ceil(area.west / step) * step; x < area.east; x += step) {
    context.moveTo(x, -Math.min(area.north, 90))
    context.lineTo(x, -Math.max(area.south, -90))
  }
  for (let y = Math.ceil(Math.max(area.south, -90) / step) * step; y < Math.min(area.north, 90); y += step) {
    context.moveTo(area.west, -y)
    context.lineTo(area.east, -y)
  }
  context.stroke()

  hits = []
  function paintLayer(shapes, fill, stroke, linewidth, highlighted = false) {
    context.lineWidth = linewidth / factor
    for (const shape of shapes) {
      const [minX, minY, maxX, maxY] = shape.bounds
      if (minY > -area.south || maxY < -area.north) continue
      for (const shift of [-360, 0, 360]) {
        if (minX + shift > area.east || maxX + shift < area.west) continue
        context.save()
        context.translate(shift, 0)
        const active = highlighted || shape === selected ||
          (selected?.region && selected.region === shape.region)
        context.fillStyle = active ? tone('selected') : fill
        context.strokeStyle = active ? tone('selected-edge') : stroke
        context.fill(shape.path, 'evenodd')
        context.stroke(shape.path)
        context.restore()
        hits.push({shape, shift})
      }
    }
  }
  paintLayer(countries, tone('land'), tone('country-edge'), .65)
  paintLayer(linkedKeys.size ? details.filter(shape => !linkedKeys.has(shape.key)) : details,
    tone('detail'), tone('detail-edge'), .85)
  paintLayer(linkedShapes, tone('detail'), tone('detail-edge'), 1.45, true)
  if (linkedPlace?.coordinate && (!linkedShapes.length || linkedPlace.scope === 'shared')) {
    const {longitude, latitude} = linkedPlace.coordinate
    context.fillStyle = tone('selected-edge')
    context.strokeStyle = tone('land')
    context.lineWidth = 1.5 / factor
    for (const shift of [-360, 0, 360]) {
      context.beginPath()
      context.arc(longitude + shift, -latitude, 5 / factor, 0, Math.PI * 2)
      context.fill()
      context.stroke()
    }
  }
  get('map-coordinates').textContent =
    `${Math.abs(view.latitude).toFixed(1)}° ${view.latitude >= 0 ? 'N' : 'S'}   ${Math.abs(view.longitude).toFixed(1)}° ${view.longitude >= 0 ? 'E' : 'W'}`
}

function redraw() {
  cancelAnimationFrame(raf)
  raf = requestAnimationFrame(render)
}

function scheduleQuery() {
  clearTimeout(queryTimer)
  if (!worker || !ready || findingCity || !width || !height) return
  queryTimer = setTimeout(() => {
    worker.postMessage({
      type: 'query', requestId: ++lastRequest, viewport: viewport(),
      options: {
        limit: view.zoom < 2.5 ? 200 : 500,
        tolerance: .55 / scale()
      }
    })
  }, 100)
}

const maxZoom = () => linkedShapes.length ? 2048 : 64

function moveTo(longitude, latitude, zoom) {
  view.longitude = wrapLongitude(longitude)
  view.latitude = clamp(latitude, -82, 82)
  view.zoom = clamp(zoom, 1, maxZoom())
  redraw()
  scheduleQuery()
}

function zoomBy(multiplier, x = width / 2, y = height / 2) {
  const oldScale = scale()
  const zoom = clamp(view.zoom * multiplier, 1, maxZoom())
  const factor = oldScale * zoom / view.zoom
  moveTo(view.longitude + (x - width / 2) * (1 / oldScale - 1 / factor),
    view.latitude - (y - height / 2) * (1 / oldScale - 1 / factor), zoom)
}

function fitLinkedShapes() {
  if (!fitPending || !width || !height) return
  fitPending = false
  const reference = linkedPlace.coordinate?.longitude ?? linkedShapes[0].bounds[0]
  let west = Infinity, south = Infinity, east = -Infinity, north = -Infinity
  if (linkedPlace.scope === 'shared' && linkedPlace.coordinate) {
    west = east = reference
    south = north = linkedPlace.coordinate.latitude
  }
  for (const {bounds: [left, top, right, bottom]} of linkedShapes) {
    // Keep islands on opposite sides of the date line near the directory point.
    const center = (left + right) / 2
    const shift = reference + distanceFromLongitude(center, reference) - center
    west = Math.min(west, left + shift)
    east = Math.max(east, right + shift)
    south = Math.min(south, -bottom)
    north = Math.max(north, -top)
  }
  const pixelsPerDegree = Math.min(width * .76 / (east - west), height * .76 / (north - south))
  const zoom = pixelsPerDegree / Math.min(width / 360, height / 174)
  moveTo((west + east) / 2, (south + north) / 2, zoom)
}

function showSelection(message, directoryID) {
  selection.parentElement.hidden = !message
  selection.textContent = message
  cityLink.hidden = !directoryID
  if (directoryID) {
    const url = new URL('./downloads.html', import.meta.url)
    url.searchParams.set('match', 'all')
    url.searchParams.set('q', directoryID)
    url.hash = 'city-directory'
    cityLink.href = url
  }
}

function showLinkedSelection() {
  showSelection(linkedMessage || (linkedPlace?.coordinate ? `目录坐标 · ${linkedPlace.name}` : ''), linkedPlace?.directoryID)
}

function showProgress(progress) {
  const megabytes = (progress.total / 1024 ** 2).toFixed(1)
  if (progress.stage === 'download') {
    status.textContent = `正在下载分片 · ${progress.partIndex} / ${progress.partCount} · ${megabytes} MiB`
  } else {
    status.textContent = {
      'verify-archive': '正在核验合并文件的 MD5 与 SHA-256…',
      decompress: '正在解压 SQLite…',
      'verify-sqlite': '正在核验 SQLite 文件…'
    }[progress.stage]
  }
}

function resetDetail() {
  worker?.terminate()
  worker = null
  ready = false
  findingCity = false
  fitPending = false
  lastRequest++
  clearTimeout(queryTimer)
  details = []
  linkedShapes = []
  linkedKeys.clear()
  linkedMessage = ''
  selected = null
  view.zoom = Math.min(view.zoom, maxZoom())
  showLinkedSelection()
  redraw()
}

function updateLoadLabel() {
  const entry = manifest.databases.find(item => item.name === selector.value)
  loadButton.disabled = !entry
  loadButton.textContent = '加载区县边界'
  get('map-load-size').textContent = entry ? `下载 ${(entry.compressedBytes / 1024 ** 2).toFixed(1)} MiB` : ''
}

function loadDetail() {
  const entry = manifest.databases.find(item => item.name === selector.value)
  if (!entry) return
  if (worker) {
    const loaded = ready
    resetDetail()
    updateLoadLabel()
    status.textContent = countryError || (loaded ? '已切回国家和地区轮廓。' : '已停止加载区县边界。')
    return
  }
  const requestId = ++lastRequest
  const target = linkedPlace?.atlasID && linkedPlace.database === entry.name ? linkedPlace : null
  loadButton.textContent = '取消加载'
  status.textContent = '正在准备分片…'
  worker = new Worker(workerURL, {type: 'module'})
  worker.onmessage = ({data}) => {
    if (data.requestId !== lastRequest) return
    if (data.type === 'progress') showProgress(data.progress)
    if (data.type === 'error') fail(data.message)
    if (data.type === 'loaded') {
      ready = true
      loadButton.textContent = '卸载区县边界'
      get('map-load-size').textContent = 'MD5 与 SHA-256 校验通过'
      status.textContent = '已打开 SQLite，正在读取可视范围…'
      if (target) {
        findingCity = true
        status.textContent = '正在按城市目录 ID 查找行政区边界…'
        worker.postMessage({type: 'city', requestId: ++lastRequest, atlasID: target.atlasID, scope: target.scope})
      } else {
        const place = places[entry.name]
        if (place && view.zoom === 1) moveTo(place.longitude, place.latitude, place.zoom)
        else scheduleQuery()
      }
    }
    if (data.type === 'city-features') {
      findingCity = false
      linkedShapes = data.features.map(pathFeature)
      linkedKeys = new Set(linkedShapes.map(shape => shape.key))
      if (linkedShapes.length) {
        const label = target.scope === 'shared' ? `${target.name} · 所在行政区：${target.owner}`
          : target.scope === 'region' ? `${target.name} · 含下辖区县` : target.name
        linkedMessage = `${label} · 已关联 ${number.format(linkedShapes.length)} 个行政区边界面${data.truncated ? '（部分）' : ''}`
        fitPending = true
        fitLinkedShapes()
      } else {
        const message = data.truncated ? '未能显示对应的行政区边界' : '未找到对应的行政区边界'
        linkedMessage = `${target.name} · ${message}${target.coordinate ? '，保留目录坐标' : ''}`
        scheduleQuery()
        redraw()
      }
      showLinkedSelection()
    }
    if (data.type === 'features') {
      details = data.features.map(pathFeature)
      if (selected && !selected.region && !linkedKeys.has(selected.key)) {
        selected = null
        showLinkedSelection()
      }
      const keys = new Set(details.map(shape => shape.key))
      const {west, east, south, north} = viewport()
      for (const {bounds: [left, top, right, bottom], key} of linkedShapes) {
        if (top <= -south && bottom >= -north && [-360, 0, 360].some(shift => left + shift <= east && right + shift >= west)) {
          keys.add(key)
        }
      }
      status.textContent = keys.size
        ? `当前视野显示 ${number.format(keys.size)} 个边界面${data.truncated ? ' · 放大可查看更多细节' : ''}`
        : '当前视野没有此库中的区县边界。'
      redraw()
    }
  }
  worker.onerror = () => fail('SQLite 模块加载失败')
  worker.postMessage({type: 'load', requestId, manifestURL: manifestURL.href, entry, applicationId: manifest.applicationId})

  function fail(message) {
    resetDetail()
    updateLoadLabel()
    status.textContent = `区县边界加载失败 · ${message}`
  }
}

function selectAt(x, y) {
  const factor = scale()
  const longitude = view.longitude + (x - width / 2) / factor
  const latitude = view.latitude - (y - height / 2) / factor
  context.save()
  context.resetTransform()
  const hit = hits.findLast(({shape, shift}) => {
    const x = longitude - shift, y = -latitude
    const [left, top, right, bottom] = shape.bounds
    return x >= left && x <= right && y >= top && y <= bottom &&
      context.isPointInPath(shape.path, x, y, 'evenodd')
  })
  context.restore()
  selected = hit?.shape
  if (selected && !(linkedPlace?.scope === 'shared' && linkedKeys.has(selected.key))) {
    const name = selected.name === selected.id ? `区域 ${selected.id}` : selected.name
    showSelection(selected.region ? `${name} · ${selected.region}` : name, selected.atlasID)
  } else showLinkedSelection()
  redraw()
}

function resize() {
  const {width: clientWidth, height: clientHeight} = canvas.getBoundingClientRect()
  width = clientWidth
  height = clientHeight
  density = Math.min(devicePixelRatio || 1, 2)
  canvas.width = Math.round(width * density)
  canvas.height = Math.round(height * density)
  fitLinkedShapes()
  redraw()
  scheduleQuery()
}

if (context) {
  if (linkedPlace?.coordinate) {
    const {longitude, latitude} = linkedPlace.coordinate
    moveTo(longitude, latitude, 18)
    showLinkedSelection()
  }
  new ResizeObserver(resize).observe(canvas)
  darkMode.addEventListener('change', redraw)
  get('map-zoom-in').addEventListener('click', () => zoomBy(1.6))
  get('map-zoom-out').addEventListener('click', () => zoomBy(1 / 1.6))
  get('map-reset').addEventListener('click', () => moveTo(home.longitude, home.latitude, home.zoom))
  canvas.addEventListener('wheel', event => {
    if (document.activeElement !== canvas && !event.ctrlKey) return
    event.preventDefault()
    zoomBy(Math.exp(clamp(-event.deltaY * .004, -1, 1)), event.offsetX, event.offsetY)
  }, {passive: false})
  canvas.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0) return
    canvas.focus({preventScroll: true})
    canvas.setPointerCapture(event.pointerId)
    pointer = {x: event.clientX, y: event.clientY, longitude: view.longitude, latitude: view.latitude, moved: false}
  })
  canvas.addEventListener('pointermove', event => {
    if (!pointer || !event.isPrimary) return
    const x = event.clientX - pointer.x, y = event.clientY - pointer.y
    pointer.moved ||= Math.hypot(x, y) > 4
    if (pointer.moved) moveTo(pointer.longitude - x / scale(), pointer.latitude + y / scale(), view.zoom)
  })
  canvas.addEventListener('pointerup', event => {
    if (event.isPrimary && pointer && !pointer.moved) selectAt(event.offsetX, event.offsetY)
    pointer = undefined
  })
  canvas.addEventListener('lostpointercapture', () => { pointer = undefined })
  canvas.addEventListener('keydown', event => {
    const nudge = 40 / scale()
    if (event.key === '+' || event.key === '=') zoomBy(1.6)
    else if (event.key === '-') zoomBy(1 / 1.6)
    else if (event.key === 'Home') moveTo(home.longitude, home.latitude, home.zoom)
    else if (event.key === 'ArrowLeft') moveTo(view.longitude - nudge, view.latitude, view.zoom)
    else if (event.key === 'ArrowRight') moveTo(view.longitude + nudge, view.latitude, view.zoom)
    else if (event.key === 'ArrowUp') moveTo(view.longitude, view.latitude + nudge, view.zoom)
    else if (event.key === 'ArrowDown') moveTo(view.longitude, view.latitude - nudge, view.zoom)
    else return
    event.preventDefault()
  })

  selector.addEventListener('change', () => {
    linkedPlace = null
    resetDetail()
    updateLoadLabel()
    const place = places[selector.value]
    if (place) moveTo(place.longitude, place.latitude, place.zoom)
    status.textContent = countryError || '请选择加载区县边界。'
  })
  loadButton.addEventListener('click', loadDetail)
  document.addEventListener('boundary-manifest', ({detail}) => {
    manifest = detail
    selector.replaceChildren(...manifest.databases.map(entry => new Option(places[entry.name]?.name ?? entry.name, entry.name)))
    selector.disabled = false
    const linkedDatabase = linkedPlace?.atlasID && manifest.databases.some(entry => entry.name === linkedPlace.database)
    if (linkedDatabase) selector.value = linkedPlace.database
    updateLoadLabel()
    if (linkedDatabase) {
      if (!worker) loadDetail()
    } else if (linkedPlace?.atlasID) {
      linkedMessage = `${linkedPlace.name} · 对应的区县数据库不可用`
      showLinkedSelection()
    }
  })

  loadCountryOutlines().then(outlines => {
    countries = Array.from(outlines, ([region, rings]) => pathFeature({rings, name: displayNames.of(region), region}))
    if (!worker) status.textContent = '国家和地区轮廓已加载。请选择区县数据。'
    redraw()
  }).catch(error => {
    countryError = `国家和地区底图加载失败 · ${error.message}`
    if (!worker) status.textContent = countryError
  })
} else {
  status.textContent = '此浏览器无法显示地图。分片和清单仍可下载。'
}

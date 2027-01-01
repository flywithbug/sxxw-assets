import {showCityMap} from './city-map.js'

const get = id => document.getElementById(id)
const directory = get('city-directory')
const browser = get('city-browser')
const search = get('city-search')
const region = get('city-region')
const area = get('city-area')
const locality = get('city-locality')
const results = get('city-results')
const previous = get('city-previous')
const next = get('city-next')
const resultCount = get('city-result-count')
const profile = get('city-profile')
const resourceManifest = new URL('./timetrails/resources/manifest.json', import.meta.url)
const formatNumber = new Intl.NumberFormat('zh-CN')
const matchButtons = [...document.querySelectorAll('[data-city-match]')]
const boundaryDatabases = {
  'CityBoundaries.sqlite': 'main',
  'CityBoundaries-US.sqlite': 'us',
  'CityBoundaries-World.sqlite': 'world'
}
const matchLabels = {
  matched: ['城市与行政区', '每个条目均可查看对应边界。地级行政区的地图包含已收录的下辖区县。'],
  shared: ['地名归属', '按地图代表点查找所在行政区。地图会同时标出地名位置和所属区域的边界。'],
  unmatched: ['待核实', '未覆盖、边界冲突或地区代码不一致的条目仅按坐标定位。'],
  all: ['全部目录', '包含城市与行政区、归属其他行政区的地名和待核实条目。']
}
const levelNames = {
  CN: ['省 / 自治区 / 直辖市', '城市 / 地区'],
  US: ['州 / 特区', '郡 / 同级行政区'],
  GB: ['地区', '城市 / 郡'],
  CA: ['省 / 地区', '城市 / 郡'],
  AU: ['州 / 领地', '城市 / 行政区'],
  JP: ['都道府县', '市区町村'],
  KR: ['道 / 广域市', '市 / 郡 / 区'],
  IN: ['邦 / 中央直辖区', '城市 / 地区']
}
const problemLabels = {uncovered: '未覆盖', ambiguous: '边界冲突', region: '地区不符'}
const problemNotes = {
  uncovered: '边界库暂未覆盖这个位置',
  ambiguous: '边界存在冲突，无法确定唯一归属',
  region: '代表点所在行政区与图鉴的国家或地区代码不一致'
}
let worker
let ready = false
let requestId = 0
let page = 1
let pages = 1
let searchTimer
let returnToResults = false
let selectedCity
let profileRequest = 0
let previewSource
let artLibrary
let boundaryMatch = 'matched'
let hasCoverage
let hasSubdivisions
let areaOptionsFor
let localityOptionsFor

function addOptions(select, entries, placeholder, selected) {
  select.replaceChildren(new Option(placeholder, ''), ...entries)
  if (Array.from(select.options).some(option => option.value === selected)) select.value = selected
}

function renderRow(city) {
  const row = get('city-row').content.cloneNode(true)
  const button = row.querySelector('button')
  row.querySelector('strong').textContent = city.name
  row.querySelector('.city-row-english').textContent = city.englishName === city.name ? '' : city.englishName
  row.querySelector('.city-row-area').textContent = describeArea(city)
  const kind = row.querySelector('.city-row-kind')
  kind.textContent = problemLabels[city.problem] ?? city.kind
  kind.hidden = !kind.textContent
  button.dataset.cityId = city.id
  button.setAttribute('aria-pressed', city.id === selectedCity?.id)
  button.addEventListener('click', () => {
    showProfile(city)
    if (matchMedia('(max-width: 760px)').matches) profile.focus()
  })
  return row
}

function describeArea(city) {
  return [...new Set([city.region, city.area, city.parent].filter(Boolean))].join(' · ')
}

async function readArtLibrary() {
  const module = await import('./city-art.js')
  const manifestResponse = await fetch(resourceManifest)
  if (!manifestResponse.ok) throw new Error('地标清单加载失败')
  const {collections} = await manifestResponse.json()
  const item = collections.find(entry => entry.id === 'globe')?.items.find(entry => entry.name === 'GlobeLandmarks.plist')
  if (!item || !/^[a-f0-9]{64}$/.test(item.sha256)) throw new Error('地标清单无效')

  const name = `GlobeLandmarks-${item.sha256.slice(0, 24)}.plist`
  if (item.path !== `data/${name}` && item.path !== `files/${name}`) throw new Error('地标下载路径无效')
  const response = await fetch(new URL(item.path, resourceManifest), {redirect: 'error'})
  if (!response.ok) throw new Error('地标下载失败')
  const bytes = await response.arrayBuffer()
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  const checksum = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('')
  if (bytes.byteLength !== item.bytes || checksum !== item.sha256) throw new Error('地标文件校验失败')
  return {get: module.readCityLandmarks(bytes), render: module.renderCityLandmark}
}

async function showArtwork(city, sequence) {
  const image = get('city-profile-art')
  const status = get('city-art-status')
  image.replaceChildren()
  status.textContent = '正在读取地标图…'
  status.hidden = false

  try {
    artLibrary ??= readArtLibrary().catch(error => {
      artLibrary = undefined
      throw error
    })
    const {get: landmarks, render} = await artLibrary
    if (sequence !== profileRequest) return
    const illustration = landmarks.get(city.id)
    if (illustration?.length) {
      render(image, illustration, city.landmark || city.name)
      status.textContent = image.childElementCount ? '' : '此条目的地标图无法显示'
      status.hidden = !!image.childElementCount
    } else {
      status.textContent = '此条目暂无独立地标图'
    }
  } catch {
    if (sequence === profileRequest) status.textContent = '地标图加载失败'
  }
}

function showProfile(city) {
  if (selectedCity?.id === city.id && !profile.hidden) return
  selectedCity = city
  const sequence = ++profileRequest
  for (const button of results.querySelectorAll('[data-city-id]')) {
    button.setAttribute('aria-pressed', button.dataset.cityId === city.id)
  }
  profile.hidden = false
  get('city-profile-name').textContent = city.name
  const english = get('city-profile-english')
  english.textContent = city.englishName
  english.hidden = !city.englishName || city.englishName === city.name
  get('city-profile-area').textContent = describeArea(city) || '—'
  get('city-profile-id').textContent = city.id
  get('city-profile-coordinate').textContent =
    Number.isFinite(city.latitude) && Number.isFinite(city.longitude)
      ? `${city.latitude.toFixed(5)}, ${city.longitude.toFixed(5)}` : '—'
  get('city-profile-time').textContent = city.timeZone || '—'
  const landmark = get('city-profile-landmark')
  landmark.hidden = !city.landmark
  landmark.textContent = city.landmark ?? ''
  showBoundary(city)
  showCityMap(city, previewSource)
  showArtwork(city, sequence)
}

function showBoundary(city) {
  const {boundary} = city
  const status = get('city-boundary-status')
  const links = get('city-boundary-links')
  const database = boundaryDatabases[boundary?.database]
  const shared = boundary?.scope === 'shared'
  if (!database) status.textContent = problemNotes[city.problem] ?? '边界关联暂时无法读取'
  else if (shared) status.textContent = `所在行政区 · ${boundary.name}（${boundary.id}）`
  else if (boundary.scope === 'region') status.textContent = boundary.visitId
    ? '显示市域内已收录的行政边界，独立县市按各自范围点亮'
    : '按下辖区县合并展示，实际到访按区县分别点亮'
  else if (boundary.visitName) status.textContent = `已关联行政面 · 点亮归属：${boundary.visitName}`
  else status.textContent = '已按目录 ID 关联行政面'
  links.replaceChildren()
  const url = new URL('./boundaries.html', import.meta.url)
  const latitude = city.mapLatitude ?? city.latitude
  const longitude = city.mapLongitude ?? city.longitude
  if (Number.isFinite(latitude) && Number.isFinite(longitude)) {
    url.searchParams.set('lat', latitude)
    url.searchParams.set('lon', longitude)
  } else if (!database) return
  if (!database || shared) url.searchParams.set('place', city.id)
  if (database) {
    url.searchParams.set('db', database)
    url.searchParams.set('city', boundary.id)
    if (boundary.scope) url.searchParams.set('scope', boundary.scope)
    if (shared) url.searchParams.set('owner', boundary.name)
  }
  url.searchParams.set('name', city.name)
  url.hash = 'map-title'
  const link = document.createElement('a')
  link.href = url
  link.className = 'button button-secondary'
  link.textContent = !database ? '在地图上定位' : shared ? '查看所属行政区' : '查看行政边界'
  links.append(link)
  if (shared || boundary?.visitName) {
    const owner = document.createElement('a')
    const profileURL = new URL('./downloads.html', import.meta.url)
    profileURL.searchParams.set('q', boundary.visitId)
    profileURL.hash = 'city-directory'
    owner.href = profileURL
    owner.className = 'button button-secondary'
    owner.textContent = shared ? '查看所属区图鉴' : '查看点亮城市'
    links.append(owner)
  }
}

function requestPage(value = 1, paginate = false, initial = null) {
  if (!ready || !worker) return
  clearTimeout(searchTimer)
  returnToResults = paginate
  worker.postMessage({
    type: 'query', requestId: ++requestId, page: value, region: region.value,
    area: initial?.get('area') ?? area.value, locality: initial?.get('locality') ?? locality.value,
    search: search.value, match: boundaryMatch
  })
  resultCount.textContent = '正在查找…'
  previous.disabled = true
  next.disabled = true
}

function selectBoundaryMatch(value) {
  boundaryMatch = value
  requestPage()
}

function showFilters(data) {
  const [areaName, localityName] = levelNames[data.region] ?? ['省 / 州', '城市 / 郡']
  const entryOption = entry => new Option(`${entry.name} · ${formatNumber.format(entry.count)}`, entry.key)
  if (areaOptionsFor !== data.region) {
    get('city-area-label').textContent = areaName
    const label = data.region && !data.areas.length ? '无此层级' : '全部' + areaName.replaceAll(' / ', '、')
    addOptions(area, data.areas.map(entryOption), label, data.area)
    area.disabled = !data.areas.length
    areaOptionsFor = data.region
  }
  const key = [data.region, data.area].join(':')
  if (localityOptionsFor !== key) {
    const municipal = data.region === 'CN' && data.area.endsWith('市')
    const label = municipal ? '市辖区 / 地名' : localityName
    get('city-locality-label').textContent = label
    let options = data.localities.map(entryOption)
    if (data.region === 'US' && hasSubdivisions) {
      const counties = document.createElement('optgroup')
      const other = document.createElement('optgroup')
      counties.label = '郡及同级行政区'
      other.label = '未单列所属郡的城市和地名'
      for (const option of options) {
        const group = option.value.startsWith('us-county-') ? counties : other
        group.append(option)
      }
      options = [counties, other].filter(group => group.childElementCount)
    }
    addOptions(locality, options, '全部' + label.replaceAll(' / ', '、'), data.locality)
    locality.disabled = !options.length
    localityOptionsFor = key
  }
  area.value = data.area
  locality.value = data.locality
  boundaryMatch = data.match
  const [title, note] = matchLabels[data.match]
  get('city-list-title').textContent = title
  for (const button of matchButtons) {
    const type = button.dataset.cityMatch
    button.setAttribute('aria-pressed', type === data.match)
    button.querySelector('span').textContent = button.disabled ? '' : formatNumber.format(data.counts[type])
  }
  let explanation = note
  if (!hasCoverage) explanation = '边界关联索引暂时无法读取，仍可浏览全部目录。'
  else if (['US', 'CN'].includes(data.region) && !hasSubdivisions) explanation += ' 分级索引暂时无法读取，按单个条目浏览。'
  else if (data.region === 'US') explanation += ' 美国按代表点所在的郡分组，无法确定郡的条目单列。'
  get('city-match-status').textContent = explanation
  get('city-reset').hidden = !data.region && !search.value
  const url = new URL(location.href)
  const filters = {region: data.region, area: data.area, locality: data.locality,
    match: data.match === 'matched' ? '' : data.match, q: search.value}
  for (const [param, value] of Object.entries(filters)) {
    if (value) url.searchParams.set(param, value)
    else url.searchParams.delete(param)
  }
  if (Object.values(filters).some(Boolean)) url.hash = 'city-directory'
  if (url.href !== location.href) history.replaceState(history.state, '', url)
}

function showResults(data) {
  if (data.requestId !== requestId) return
  showFilters(data)
  page = data.page
  pages = data.pages
  resultCount.textContent = `${formatNumber.format(data.total)} 项`
  get('city-empty').hidden = data.total !== 0
  get('city-show-all').hidden = !data.counts.all
  get('city-show-all').textContent = `在全部目录中查看 ${formatNumber.format(data.counts.all)} 项`
  get('city-pagination').hidden = data.pages <= 1
  get('city-page').textContent = `第 ${formatNumber.format(page)} / ${formatNumber.format(pages)} 页`
  previous.disabled = page <= 1
  next.disabled = page >= pages
  results.replaceChildren(...data.rows.map(renderRow))
  const city = data.rows[0]
  if (city) showProfile(city)
  else {
    selectedCity = undefined
    ++profileRequest
    showCityMap(null)
    profile.hidden = true
  }
  if (returnToResults) resultCount.scrollIntoView({block: 'start'})
  results.scrollTop = 0
}

function loadCityDirectory() {
  if (worker) return
  get('city-failure').hidden = true
  get('city-loading').hidden = false
  try {
    worker = new Worker(new URL('./city-directory-worker.js?v=city-map', import.meta.url), {type: 'module'})
    worker.onmessage = ({data}) => {
      if (data.type === 'error') {
        if (data.requestId == null || data.requestId === requestId) showFailure(data.message)
      }
      if (data.type === 'ready') {
        ready = true
        const initial = new URLSearchParams(location.search)
        previewSource = data.previewSource
        hasCoverage = data.hasCoverage
        hasSubdivisions = data.hasSubdivisions
        areaOptionsFor = localityOptionsFor = undefined
        for (const button of matchButtons) button.disabled = !hasCoverage && button.dataset.cityMatch !== 'all'
        const match = initial.get('match')
        boundaryMatch = Object.hasOwn(matchLabels, match) ? match : 'matched'
        search.value = initial.get('q') ?? ''
        addOptions(region, data.regions.map(entry =>
          new Option(`${entry.name} (${entry.code}) · ${formatNumber.format(entry.count)}`, entry.code)
        ), '全部国家和地区', initial.get('region')?.toUpperCase())
        get('city-total').textContent = `${formatNumber.format(data.total)} 项`
        get('city-total').hidden = false
        get('city-loading').hidden = true
        browser.hidden = false
        requestPage(1, false, initial)
      }
      if (data.type === 'results') showResults(data)
    }
    worker.onerror = () => showFailure('无法启动城市目录读取模块')
    worker.postMessage({type: 'load'})
  } catch (error) {
    showFailure(error.message)
  }
}

function showFailure(message) {
  worker?.terminate()
  worker = undefined
  ready = false
  selectedCity = undefined
  profile.hidden = true
  showCityMap(null)
  ++profileRequest
  browser.hidden = true
  get('city-loading').hidden = true
  get('city-failure').hidden = false
  get('city-error').textContent = `城市目录加载失败 · ${message}`
}

function openLinkedDirectory() {
  if (location.hash === '#city-directory') {
    get('downloads-nav').removeAttribute('aria-current')
    get('city-nav').setAttribute('aria-current', 'location')
    directory.open = true
    loadCityDirectory()
  } else {
    get('city-nav').removeAttribute('aria-current')
    get('downloads-nav').setAttribute('aria-current', 'page')
  }
}

directory.addEventListener('toggle', () => {
  if (directory.open) loadCityDirectory()
})
document.addEventListener('click', event => {
  const link = event.target.closest('a[href="#city-directory"], a[href="./downloads.html#city-directory"]')
  if (link) directory.open = true
})
window.addEventListener('hashchange', openLinkedDirectory)
get('city-retry').addEventListener('click', loadCityDirectory)
for (const button of matchButtons) {
  button.addEventListener('click', () => {
    selectBoundaryMatch(button.dataset.cityMatch)
  })
}
search.addEventListener('input', () => {
  ++requestId
  clearTimeout(searchTimer)
  searchTimer = setTimeout(requestPage, 160)
})
function clearLocality() {
  locality.value = ''
  locality.disabled = true
  localityOptionsFor = undefined
}
region.addEventListener('change', () => {
  area.value = ''
  area.disabled = true
  areaOptionsFor = undefined
  clearLocality()
  requestPage()
})
area.addEventListener('change', () => {
  clearLocality()
  requestPage()
})
locality.addEventListener('change', () => requestPage())
get('city-show-all').addEventListener('click', () => selectBoundaryMatch('all'))
previous.addEventListener('click', () => requestPage(page - 1, true))
next.addEventListener('click', () => requestPage(page + 1, true))
get('city-reset').addEventListener('click', () => {
  search.value = ''
  region.value = ''
  area.value = ''
  locality.value = ''
  requestPage()
  search.focus()
})
openLinkedDirectory()

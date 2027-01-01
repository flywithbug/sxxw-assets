import {loadCountryOutlines} from './country-outlines.js'
import {loadCityShape} from './city-map-data.js'
import {prepareMap} from './city-map-geometry.js'
import {paintMap} from './city-map-render.js'

const get = id => document.getElementById('city-map-' + id)
const main = get('main')
const inset = get('inset')
const swap = get('switch')
const district = document.getElementById('city-district')
const caption = get('caption')
const status = get('status')
const retry = get('retry')
let countries, current, hitTest
let national = false
let request = 0

function render() {
  if (!current) return
  const {city, shape, pin} = current
  const selected = district.value
  const selection = shape?.districts.get(selected)
  const area = shape?.name ?? city.name
  const title = selection ? `${area} · ${selection}` : area
  const label = national ? city.region : title
  const point = !shape || pin
  const detail = !shape ? '仅显示位置' : pin ? '所在行政区' : shape.download ? '城市分区' : '行政边界'
  caption.textContent = !shape ? `${city.region} · ${detail}` : `${area} · ${detail}`
  caption.toggleAttribute('data-point', !shape)
  if (!current.country) caption.textContent += '（底图暂不可用）'
  main.setAttribute('aria-label', `${label}地图，${detail}${national ? ' · ' + title : ''}${point ? '，标记' + city.name : ''}`)
  main.toggleAttribute('data-interactive', !national && !district.hidden)
  swap.hidden = !shape || !current.country
  if (!swap.hidden) {
    const target = national ? title : city.region
    swap.title = national ? '返回' + title + '地图' : '查看' + city.region + '全图'
    swap.setAttribute('aria-label', swap.title)
    get('inset-name').textContent = target
    paintMap(inset, current, {national: !national, selected, small: true})
  }
  hitTest = paintMap(main, current, {national, selected,
    insetWidth: swap.hidden ? 0 : swap.offsetWidth + 9, insetHeight: swap.hidden ? 0 : swap.offsetHeight + 9})
}

export async function showCityMap(city, source) {
  const sequence = ++request
  current = null
  if (!city) return
  swap.hidden = district.hidden = retry.hidden = get('credit').hidden = true
  get('credit').open = false
  caption.textContent = ''
  status.hidden = false
  status.textContent = '正在绘制地图…'
  main.removeAttribute('aria-label')
  countries ??= loadCountryOutlines().catch(() => {
    countries = undefined
    return null
  })
  const [world, shape] = await Promise.all([countries, loadCityShape(city, source).catch(() => null)])
  if (sequence !== request) return
  const rings = world?.get(city.cc)
  retry.hidden = !!rings && (!city.boundary || !!shape)
  retry.onclick = () => showCityMap(city, source)
  if (!rings && !shape) {
    status.textContent = '地图暂时无法加载'
    return
  }
  current = prepareMap(city, rings, shape)
  if (shape?.download) {
    get('credit').hidden = false
    get('source').textContent = shape.credit + '\nTimeTrails 分区数据，WGS84 经纬度精度 0.000001°。按城市拆分，保留原始多边形。'
    get('download').href = shape.download
  }
  district.replaceChildren()
  if (shape && (shape.districts.size > 1 || shape.district)) {
    const options = Array.from(shape.districts, ([code, name]) => new Option(name, code))
    district.replaceChildren(new Option(`全部分区（${options.length}）`, ''), ...options)
    district.value = shape.district
    district.hidden = false
  }
  status.hidden = true
  national = !shape
  render()
}

swap.addEventListener('click', () => {
  national = !national
  render()
})
district.addEventListener('change', () => {
  national = false
  render()
})
main.addEventListener('click', event => {
  if (!current || national || district.hidden) return
  const code = hitTest(event.offsetX, event.offsetY)
  if (!code) return
  district.value = code === district.value ? '' : code
  render()
})
new ResizeObserver(render).observe(main)
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', render)

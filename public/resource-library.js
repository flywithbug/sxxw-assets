'use strict'

const get = id => document.getElementById(id)
const manifestURL = new URL(get('resource-manifest').href)
const collectionId = document.body.dataset.collection
const isAnnual = collectionId === 'annual'
const formatNumber = new Intl.NumberFormat('zh-CN', {maximumFractionDigits: 2})
const groupForFile = new Map([
  ['GlobeAtlas.json', '城市检索与地标'],
  ['GlobeLandmarks.plist', '城市检索与地标'],
  ['GlobeSeasonTiles.plist', '地形与季节'],
  ['GlobeSeasons.plist', '地形与季节'],
  ['GlobeRelief.bin', '地形与季节'],
  ['GlobeOcean.bin', '地形与季节'],
  ['GlobeTerrain.bin', '地形与季节'],
  ['GlobeCoasts.bin', '地形与季节'],
  ['CityLightBasemap.bin', '夜景与点亮地图'],
  ['CityLightCountries.bin', '夜景与点亮地图'],
  ['AnnualCover.png', '封面与分享插图'],
  ['AnnualCoast.png', '封面与分享插图'],
  ['AnnualOrbit.png', '封面与分享插图'],
  ['AnnualAurora.svg', '锁屏壁纸'],
  ['AnnualBalloon.svg', '锁屏壁纸'],
  ['AnnualCoastLock.svg', '锁屏壁纸'],
  ['AnnualOrbitLock.svg', '锁屏壁纸'],
  ['AnnualSummitLock.svg', '锁屏壁纸']
])

function formatSize(bytes) {
  return bytes < 1024 ** 2
    ? `${formatNumber.format(bytes / 1024)} KiB`
    : `${formatNumber.format(bytes / 1024 ** 2)} MiB`
}

function renderResource(item) {
  const archive = item.encoding === 'gzip'
  const fileURL = new URL(item.path, manifestURL)
  const directory = isAnnual ? 'images' : archive ? 'archives' : 'data'
  if (!fileURL.href.startsWith(new URL(`./${directory}/`, manifestURL).href) &&
      !fileURL.href.startsWith(new URL('./files/', manifestURL).href)) {
    throw new Error('Invalid resource path')
  }

  const node = get('resource-item').content.cloneNode(true)
  const download = node.querySelector('.resource-download')
  const filename = archive ? `${item.name}.gz` : item.name
  node.querySelector('h3').textContent = item.label
  node.querySelector('.resource-filename').textContent = filename
  download.href = fileURL.href
  download.download = filename
  download.setAttribute('aria-label', `下载 ${filename}`)
  download.title = `下载 · ${formatSize(item.bytes)}`

  if (isAnnual) {
    const preview = node.querySelector('.illustration-image')
    preview.href = fileURL.href
    preview.setAttribute('aria-label', `查看原图 ${item.label}`)
    const image = preview.querySelector('img')
    image.addEventListener('error', () => {
      image.hidden = true
      preview.querySelector('.image-unavailable').hidden = false
    })
    image.src = fileURL.href
  } else {
    node.querySelector('.resource-size').textContent = formatSize(item.bytes)
    const cityLink = node.querySelector('.city-jump')
    if (cityLink) cityLink.hidden = item.name !== 'GlobeAtlas.json'
  }
  return node
}

function renderGroups(items) {
  const groups = new Map()
  for (const item of items) {
    const title = groupForFile.get(item.name) ?? '其他资源'
    if (!groups.has(title)) {
      const section = document.createElement('section')
      section.className = 'resource-group'
      const heading = document.createElement('h3')
      heading.textContent = title
      const list = document.createElement('ul')
      list.className = isAnnual ? 'asset-list' : 'resource-files'
      section.append(heading, list)
      groups.set(title, {section, list})
    }
    groups.get(title).list.append(renderResource(item))
  }
  get('resource-items').replaceChildren(...[...groups.values()].map(group => group.section))
}

async function loadResources() {
  get('resource-loading').hidden = false
  get('resource-failure').hidden = true
  try {
    const response = await fetch(manifestURL)
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const manifest = await response.json()
    if (manifest.schemaVersion !== 1 || !Array.isArray(manifest.collections)) {
      throw new Error('Invalid resource manifest')
    }

    const items = manifest.collections.find(collection => collection.id === collectionId)?.items
    if (!items?.length) throw new Error('Missing resource collection')
    renderGroups(items)
    get('resource-count').textContent = `${items.length} 项`
    get('resource-collection').hidden = false
  } catch (error) {
    console.error('Unable to load the resource manifest', error)
    get('resource-failure').hidden = false
  } finally {
    get('resource-loading').hidden = true
  }
}

get('resource-retry').addEventListener('click', loadResources)
loadResources()

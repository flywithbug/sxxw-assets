'use strict'

const catalogURL = new URL('./timetrails/yearbook/manifest.json', document.baseURI)
const regions = new Map([
  ['CN', '中国大陆'], ['TW', '中国台湾'], ['JP', '日本'], ['KR', '韩国'],
  ['US', '美国'], ['AU', '澳大利亚'], ['GB', '英国'], ['FR', '法国'],
  ['DE', '德国'], ['RU', '俄罗斯']
])
const themeNames = {all: '全部封面', main: '年鉴主封面', moon: '探月主题'}
const regionOrder = [...regions.keys()]
const number = new Intl.NumberFormat('zh-CN')
const size = new Intl.NumberFormat('zh-CN', {maximumFractionDigits: 1})
const get = id => document.getElementById(id)
const normalize = value => value.normalize('NFKC').toLowerCase()
const regionTerms = new Map(regionOrder.map(code => [normalize(code), code]))
const imageURL = item => new URL(encodeURIComponent(item.image), catalogURL).href
const regionName = code => regions.get(code) ?? code
const compareRegions = (left, right) =>
  regionOrder.indexOf(left.code) - regionOrder.indexOf(right.code) ||
  left.code.localeCompare(right.code)
const compareNewest = (left, right) =>
  right.year - left.year || compareRegions(left, right) || Number(left.altTheme) - Number(right.altTheme)

const assetList = get('assets')
const cardTemplate = get('card-template')
const search = get('search')
const region = get('region')
const year = get('year')
const sort = get('sort')
const preview = get('preview')
const previewImage = get('preview-image')
const previous = get('previous')
const next = get('next')
const overlay = get('overlay')
const overlayOption = get('show-overlay')
const copyFeedback = get('copy-feedback')
const copyFallback = get('copy-fallback')

let items = []
let catalogReady = false
let visibleItems = []
let theme = 'all'
let activeIndex = -1

function renderCollection(years, regionCodes, moonCount) {
  get('asset-total').textContent = number.format(items.length)
  get('region-total').textContent = number.format(regionCodes.length)
  get('year-range').textContent = years.length === 1 ? years[0] : `${years.at(-1)}–${years[0]}`
  get('all-count').textContent = number.format(items.length)
  get('main-count').textContent = number.format(items.length - moonCount)
  get('moon-count').textContent = number.format(moonCount)
  get('collection-stats').hidden = false

  const featuredKeys = ['JP-2023', 'CN-2025', 'US-2026-moon', 'TW-2026']
  const featureItems = featuredKeys.map(key => items.find(item => item.key === key)).filter(Boolean)
  const heroImages = featureItems.map(item => {
    const image = new Image()
    image.alt = ''
    image.decoding = 'async'
    image.width = 780
    image.height = 1688
    image.src = imageURL(item)
    image.addEventListener('error', () => { image.hidden = true })
    return image
  })
  get('hero-art').replaceChildren(...heroImages)
}

function createCard(item, index) {
  const card = cardTemplate.content.cloneNode(true)
  const button = card.querySelector('button')
  const image = card.querySelector('img')
  const title = card.querySelector('.asset-title')
  title.textContent = item.title
  title.lang = item.locale
  card.querySelector('.asset-region').textContent = regionName(item.code)
  card.querySelector('.asset-year').textContent = item.year
  card.querySelector('.asset-file').textContent = `JPG · ${size.format(item.bytes / 1024)} KiB`
  card.querySelector('.asset-kind').hidden = !item.altTheme
  button.dataset.index = index
  image.addEventListener('error', () => {
    image.hidden = true
    button.querySelector('.image-unavailable').hidden = false
  })
  image.src = imageURL(item)
  return card
}

function renderResults() {
  if (!catalogReady) return

  const terms = normalize(search.value.trim()).split(/\s+/).filter(Boolean)
  visibleItems = items.filter(item =>
    (theme === 'all' || item.altTheme === (theme === 'moon')) &&
    (!region.value || item.code === region.value) &&
    (!year.value || item.year === Number(year.value)) &&
    terms.every(term => regionTerms.has(term) ? item.code === regionTerms.get(term) : item.searchText.includes(term))
  )

  if (sort.value === 'oldest') {
    visibleItems.sort((left, right) => left.year - right.year || compareNewest(left, right))
  } else if (sort.value === 'region') {
    visibleItems.sort((left, right) => compareRegions(left, right) || compareNewest(left, right))
  }

  const cards = document.createDocumentFragment()
  visibleItems.forEach((item, index) => cards.append(createCard(item, index)))
  assetList.replaceChildren(cards)
  get('results-count').textContent = `${number.format(visibleItems.length)} 项`
  get('empty').hidden = visibleItems.length > 0
}

function renderPreview(index) {
  const item = visibleItems[index]
  if (!item) return

  activeIndex = index
  previous.disabled = index === 0
  next.disabled = index === visibleItems.length - 1
  get('preview-position').textContent = `${index + 1} / ${visibleItems.length}`
  get('preview-category').textContent = `${regionName(item.code)} · ${item.altTheme ? themeNames.moon : themeNames.main}`
  for (const [id, field] of [
    ['preview-title', 'title'], ['preview-caption', 'caption'],
    ['preview-place', 'place'], ['overlay-slogan', 'slogan']
  ]) {
    get(id).textContent = item[field]
    get(id).lang = item.locale
  }
  get('preview-date').textContent = item.date
  get('preview-date').dateTime = item.date
  get('preview-format').textContent = `JPEG · 780 × 1688 · ${size.format(item.bytes / 1024)} KiB`
  get('preview-filename').textContent = item.image
  get('overlay-year').textContent = item.year
  get('preview-error').hidden = true
  previewImage.hidden = false
  previewImage.alt = item.title
  previewImage.lang = item.locale
  previewImage.src = imageURL(item)
  get('preview-download').href = imageURL(item)
  overlay.hidden = !overlayOption.checked
  copyFeedback.hidden = true
  copyFallback.hidden = true
}

async function loadCatalog() {
  get('loading').hidden = false
  get('failure').hidden = true
  try {
    const response = await fetch(catalogURL)
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const manifest = await response.json()
    if (manifest.schemaVersion !== 1 || !Array.isArray(manifest.items) || !manifest.items.length) {
      throw new Error('Invalid yearbook manifest')
    }

    items = manifest.items.map(item => ({
      ...item,
      key: `${item.code}-${item.year}${item.altTheme ? '-moon' : ''}`,
      searchText: normalize([
        item.title, item.place, item.caption, item.code, regionName(item.code),
        item.year, item.image, item.altTheme ? themeNames.moon : themeNames.main
      ].join(' '))
    })).sort(compareNewest)

    const years = [...new Set(items.map(item => item.year))]
    const regionCodes = [...new Set(items.map(item => item.code))]
      .sort((left, right) => compareRegions({code: left}, {code: right}))
    for (const code of regionCodes) region.add(new Option(regionName(code), code))
    for (const value of years) year.add(new Option(String(value), String(value)))

    renderCollection(years, regionCodes, items.filter(item => item.altTheme).length)
    catalogReady = true
    renderResults()
    get('toolbar').hidden = false
  } catch (error) {
    console.error('Unable to load the resource catalog', error)
    get('failure').hidden = false
  } finally {
    get('loading').hidden = true
  }
}

const themeButtons = [...document.querySelectorAll('.nav-item[data-theme]')]
for (const button of themeButtons) {
  button.addEventListener('click', () => {
    theme = button.dataset.theme
    get('section-title').textContent = themeNames[theme]
    for (const control of themeButtons) control.setAttribute('aria-pressed', control === button)
    renderResults()
  })
}

const viewButtons = [...document.querySelectorAll('.view-options button')]
for (const button of viewButtons) {
  button.addEventListener('click', () => {
    assetList.dataset.view = button.dataset.view
    for (const control of viewButtons) control.setAttribute('aria-pressed', control === button)
  })
}

search.addEventListener('input', renderResults)
for (const select of [region, year, sort]) select.addEventListener('change', renderResults)
get('reset').addEventListener('click', () => {
  search.value = ''
  region.value = ''
  year.value = ''
  renderResults()
  search.focus()
})
get('retry').addEventListener('click', loadCatalog)

assetList.addEventListener('click', event => {
  const button = event.target.closest('.asset-card')
  if (!button) return
  renderPreview(Number(button.dataset.index))
  preview.showModal()
})
previous.addEventListener('click', () => renderPreview(activeIndex - 1))
next.addEventListener('click', () => renderPreview(activeIndex + 1))
preview.addEventListener('click', event => {
  if (event.target === preview) preview.close()
})
preview.addEventListener('keydown', event => {
  if (event.target === copyFallback) return
  if (event.key === 'ArrowLeft') previous.click()
  if (event.key === 'ArrowRight') next.click()
})
previewImage.addEventListener('error', () => {
  previewImage.hidden = true
  overlay.hidden = true
  get('preview-error').hidden = false
})
overlayOption.addEventListener('change', () => {
  overlay.hidden = !overlayOption.checked || previewImage.hidden
})

get('copy-link').addEventListener('click', async () => {
  const item = visibleItems[activeIndex]
  if (!item) return
  const url = imageURL(item)
  let copied = false
  try {
    await navigator.clipboard.writeText(url)
    copied = true
  } catch {
    // Let the browser handle manual selection when the Clipboard API is unavailable.
  }

  if (!preview.open || visibleItems[activeIndex] !== item) return
  copyFeedback.textContent = copied ? '已复制原图链接' : '请复制下方的原图链接'
  copyFeedback.hidden = false
  copyFallback.hidden = copied
  if (!copied) {
    copyFallback.value = url
    copyFallback.select()
  }
})

document.addEventListener('keydown', event => {
  if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey &&
      catalogReady && !preview.open && !event.target.closest('input, select, textarea, [contenteditable]')) {
    event.preventDefault()
    search.focus()
  }
})

loadCatalog()

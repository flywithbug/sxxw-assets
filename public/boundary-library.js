import './boundary-map.js?v=city-scope'

const get = id => document.getElementById(id)
const manifestURL = new URL(get('boundary-manifest').href)
const names = new Map([
  ['CityBoundaries.sqlite', '主库'],
  ['CityBoundaries-US.sqlite', '美国'],
  ['CityBoundaries-World.sqlite', '境外补充']
])
const formatSize = new Intl.NumberFormat('zh-CN', {maximumFractionDigits: 2})
const mib = bytes => `${formatSize.format(bytes / 1024 ** 2)} MiB`
const partRoots = ['archives', 'parts'].map(folder => new URL(`./${folder}/`, manifestURL).href)

function assembleDatabase(database, applicationId, button) {
  const status = get('boundary-download-status')
  const worker = new Worker(new URL('./boundary-worker.js?v=city-scope', import.meta.url), {type: 'module'})
  const buttons = [...document.querySelectorAll('.boundary-merge')]
  buttons.forEach(control => { control.disabled = true })
  status.hidden = false
  status.textContent = `正在合并 ${database.name}…`
  worker.onmessage = ({data}) => {
    if (data.type === 'error') finish(`合并失败 · ${data.message}`)
    if (data.type === 'progress' && data.progress.stage === 'download') {
      status.textContent = `正在下载 ${database.name} · ${data.progress.partIndex} / ${data.progress.partCount}`
    }
    if (data.type === 'assembled') {
      const url = URL.createObjectURL(new Blob([data.bytes], {type: 'application/octet-stream'}))
      const link = document.createElement('a')
      link.href = url
      link.download = database.name
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 30000)
      finish(`${database.name} 已合并 · MD5 与 SHA-256 校验通过`)
    }
  }
  worker.onerror = () => finish('合并失败 · 无法启动文件合并模块')
  worker.postMessage({
    type: 'assemble', requestId: 1, entry: database, applicationId,
    manifestURL: manifestURL.href
  })

  function finish(message) {
    status.textContent = message
    buttons.forEach(control => { control.disabled = false })
    worker.terminate()
    if (document.activeElement === document.body) button.focus({preventScroll: true})
  }
}

function renderDatabase(database, applicationId) {
  const card = get('boundary-database').content.cloneNode(true)
  card.querySelector('h3').textContent = names.get(database.name) ?? database.name
  card.querySelector('.boundary-filename').textContent = database.name
  card.querySelector('.boundary-original-size').textContent = mib(database.bytes)
  card.querySelector('.boundary-compressed-size').textContent = mib(database.compressedBytes)
  const parts = card.querySelector('.boundary-parts')
  database.parts.forEach((part, index) => {
    const path = new URL(part.path, manifestURL)
    if (!partRoots.some(root => path.href.startsWith(root))) throw new Error('Invalid boundary archive path')
    const row = get('boundary-part').content.cloneNode(true)
    const label = `分片 ${String(index + 1).padStart(2, '0')}`
    const link = row.querySelector('a')
    link.href = path.href
    link.setAttribute('aria-label', `下载 ${database.name} ${label}`)
    row.querySelector('.boundary-part-label').textContent = label
    row.querySelector('.boundary-part-size').textContent = mib(part.bytes)
    parts.append(row)
  })
  const button = card.querySelector('.boundary-merge')
  button.addEventListener('click', () => assembleDatabase(database, applicationId, button))
  return card
}

async function loadBoundaries() {
  get('boundary-loading').hidden = false
  get('boundary-failure').hidden = true
  try {
    const response = await fetch(manifestURL)
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const manifest = await response.json()
    if (manifest.schemaVersion !== 1 || manifest.compression !== 'gzip' ||
        !Array.isArray(manifest.databases) || !manifest.databases.length) {
      throw new Error('Invalid boundary manifest')
    }

    get('boundary-databases').replaceChildren(...manifest.databases.map(database => renderDatabase(database, manifest.applicationId)))
    get('database-count').textContent = manifest.databases.length
    get('part-count').textContent = manifest.databases.reduce((count, database) => count + database.parts.length, 0)
    get('part-limit').textContent = mib(manifest.maxPartBytes)
    get('boundary-stats').hidden = false
    document.dispatchEvent(new CustomEvent('boundary-manifest', {detail: manifest}))
  } catch (error) {
    console.error('Unable to load the boundary manifest', error)
    get('boundary-failure').hidden = false
  } finally {
    get('boundary-loading').hidden = true
  }
}

get('boundary-retry').addEventListener('click', loadBoundaries)
loadBoundaries()

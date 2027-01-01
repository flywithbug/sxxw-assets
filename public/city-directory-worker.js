import {guideURL, shaPattern, readExact, checkHash, fetchIndex} from './city-guide-files.js'
import {buildCatalog} from './city-catalog.js'

const manifestURL = new URL('./timetrails/resources/manifest.json', import.meta.url)
const boundaryURL = new URL('./timetrails/boundaries/manifest.json', import.meta.url)

let directoryPromise

async function loadAtlas() {
  const manifestResponse = await fetch(manifestURL, {redirect: 'error'})
  if (manifestResponse.status !== 200) throw new Error(`无法读取城市目录清单（HTTP ${manifestResponse.status}）`)
  const manifest = await manifestResponse.json()
  if (manifest.schemaVersion !== 1 || !Array.isArray(manifest.collections)) {
    throw new Error('城市目录清单不兼容')
  }
  const collection = manifest.collections.find(item => item?.id === 'globe')
  const entry = Array.isArray(collection?.items) && collection.items.find(item => item?.name === 'GlobeAtlas.json')
  if (!entry || entry.encoding !== 'gzip' || !Number.isSafeInteger(entry.bytes) || entry.bytes <= 0 ||
      !Number.isSafeInteger(entry.originalBytes) || entry.originalBytes <= 0 ||
      !shaPattern.test(entry.sha256) || !shaPattern.test(entry.originalSha256)) {
    throw new Error('清单缺少有效的全球城市目录')
  }

  const filename = `GlobeAtlas-${entry.sha256.slice(0, 24)}.json.gz`
  if (entry.path !== `archives/${filename}` && entry.path !== `files/${filename}`) {
    throw new Error('城市目录归档路径无效')
  }
  const indexes = loadIndexes(entry.originalSha256)
  const url = new URL(entry.path, manifestURL)
  const response = await fetch(url, {redirect: 'error'})
  if (response.status !== 200 || !response.body) throw new Error(`无法下载城市目录（HTTP ${response.status}）`)
  const compressed = await readExact(response.body, entry.bytes, '城市目录归档')
  await checkHash(compressed, entry.sha256, '城市目录归档')

  const gzip = new ReadableStream({
    start(controller) {
      controller.enqueue(compressed)
      controller.close()
    }
  })
  const decoded = gzip.pipeThrough(new DecompressionStream('gzip'))
  const original = await readExact(decoded, entry.originalBytes, '解压后的城市目录')
  await checkHash(original, entry.originalSha256, '解压后的城市目录')
  const atlas = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(original))
  if (!Array.isArray(atlas) || !atlas.length) throw new Error('城市目录没有可读取的条目')
  const sources = await indexes
  return {
    ...buildCatalog(atlas, sources),
    previewSource: {previews: sources.previews, atlasSha256: entry.originalSha256}
  }
}

async function fetchManifest(url) {
  const response = await fetch(url, {redirect: 'error', signal: AbortSignal.timeout(15000)})
  if (response.status !== 200) throw new Error(`关联清单加载失败（HTTP ${response.status}）`)
  return response.json()
}

async function loadIndexes(atlasSha256) {
  // A stale or unavailable optional index must never turn places into false misses.
  try {
    const [guide, boundary] = await Promise.all([fetchManifest(guideURL), fetchManifest(boundaryURL)])
    if (guide.schemaVersion !== 1 || guide.atlasSha256 !== atlasSha256 ||
        guide.boundaryApplicationId !== boundary.applicationId ||
        !Array.isArray(guide.databases) || guide.databases.length !== boundary.databases.length ||
        !guide.databases.every((entry, index) => entry.name === boundary.databases[index].name &&
          entry.sha256 === boundary.databases[index].sha256)) return {}
    const [links, subdivisions, coverage] = await Promise.all([
      fetchIndex(guide.index, 'boundary-links').catch(() => null),
      fetchIndex(guide.subdivisions, 'subdivisions').catch(() => null),
      fetchIndex(guide.coverage, 'coverage').catch(() => null)
    ])
    return {databases: guide.databases, links, subdivisions, coverage: links && coverage, previews: guide.previews}
  } catch {
    return {}
  }
}

self.addEventListener('message', async ({data: request}) => {
  if (!['load', 'query'].includes(request?.type)) return
  try {
    directoryPromise ??= loadAtlas()
    const catalog = await directoryPromise
    if (request.type === 'load') {
      const {regions, total, hasCoverage, hasSubdivisions, previewSource} = catalog
      self.postMessage({type: 'ready', regions, total, hasCoverage, hasSubdivisions, previewSource})
    } else {
      self.postMessage(catalog.query(request))
    }
  } catch (error) {
    self.postMessage({type: 'error', requestId: request.requestId, message: error.message})
  }
})

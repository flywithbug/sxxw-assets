import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import fs from 'node:fs'
import {parseArgs} from 'node:util'

const {positionals: [site], values: {all, boundaries, resources, 'map-data': mapData}} = parseArgs({
  options: {
    all: {type: 'boolean', default: false},
    boundaries: {type: 'boolean', default: false},
    resources: {type: 'boolean', default: false},
    'map-data': {type: 'boolean', default: false}
  },
  allowPositionals: true
})
assert(site, '请提供部署站点根地址')
const base = new URL(site)
assert(base.protocol === 'https:' || (base.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(base.hostname)))
assert(!base.search && !base.hash && !base.username && !base.password)
if (!base.pathname.endsWith('/')) base.pathname += '/'
const yearbook = 'timetrails/yearbook/'
const guide = 'timetrails/city-guide/'
const directory = new URL('../public/', import.meta.url)
const verified = new Map()

async function match(name, mime, timeout = 20000) {
  const local = fs.readFileSync(new URL(name, directory))
  const response = await fetch(new URL(name, base), {
    signal: AbortSignal.timeout(timeout), redirect: 'error'
  })
  assert.equal(response.status, 200, name + ' HTTP ' + response.status)
  assert.equal(response.headers.get('content-type')?.split(';')[0].trim(), mime, name + ' MIME')
  const remote = Buffer.from(await response.arrayBuffer())
  assert(remote.equals(local), '已部署内容与发布目录不同 ' + name)
  if (mapData && /^timetrails\/(boundaries|resources|map-data)\//.test(name)) {
    verified.set(name, {mime, bytes: remote.length, sha256: createHash('sha256').update(remote).digest('hex')})
  }
  return local
}

async function checkAll(entries, check) {
  const queue = [...entries]
  async function worker() {
    while (queue.length) await check(queue.shift())
  }
  await Promise.all(Array.from({length: 4}, worker))
}

async function guideFile({path, sha256, bytes}, name, extension = 'json') {
  assert.match(sha256, /^[a-f0-9]{64}$/)
  assert.equal(path, `data/${name}-${sha256.slice(0, 24)}.${extension}`)
  const data = await match(guide + path, extension === 'bin' ? 'application/octet-stream' : 'application/json')
  assert.equal(data.length, bytes, path + ' 字节数')
  assert.equal(createHash('sha256').update(data).digest('hex'), sha256, path + ' SHA-256')
  return data
}

async function checkPacks({packs, byId}, name) {
  assert(Array.isArray(packs) && packs.length, name + ' 缺少预览分包')
  const used = new Set(Object.values(byId).map(value => name === 'districts' ? value[0] : value))
  assert(used.size === packs.length && packs.every((_, index) => used.has(index)), name + ' 分包索引不完整')
  await checkAll(packs, entry => guideFile(entry, name, 'bin'))
}

const {items} = JSON.parse(await match(yearbook + 'manifest.json', 'application/json'))
const selected = all ? items : [items.find(i => i.code === 'JP'), items.find(i => i.code === 'US' && i.altTheme)]
await checkAll(selected, item => match(yearbook + item.image, 'image/jpeg'))
console.log('已验证', base.href, '清单及', selected.length, '张插画')

if (boundaries) {
  const prefix = 'timetrails/boundaries/'
  const {databases} = JSON.parse(await match(prefix + 'manifest.json', 'application/json'))
  const parts = databases.flatMap(database => database.parts)
  for (const {path} of parts) await match(prefix + path, 'application/octet-stream', 120000)
  console.log('已验证', base.href, '边界清单及', parts.length, '个分片')
}

if (resources) {
  const prefix = 'timetrails/resources/'
  const {collections} = JSON.parse(await match(prefix + 'manifest.json', 'application/json'))
  const files = collections.flatMap(collection => collection.items)
  for (const {path, mediaType} of files) await match(prefix + path, mediaType)
  console.log('已验证', base.href, '素材清单及', files.length, '份资源')

  const manifest = JSON.parse(await match(guide + 'manifest.json', 'application/json'))
  const districts = JSON.parse(await match(guide + 'districts.json', 'application/json'))
  assert.equal(manifest.schemaVersion, 1)
  assert.equal(districts.schemaVersion, 1)
  assert.equal(manifest.atlasSha256, files.find(item => item.name === 'GlobeAtlas.json').originalSha256)
  assert.equal(districts.atlasSha256, manifest.atlasSha256, '城市分区与图鉴版本不一致')
  await guideFile(manifest.index, 'boundary-links')
  await guideFile(manifest.subdivisions, 'subdivisions')
  await guideFile(manifest.coverage, 'coverage')
  const previews = JSON.parse(await guideFile(manifest.previews, 'previews'))
  await checkPacks(previews, 'outlines')
  await checkPacks(districts, 'districts')
  console.log('已验证', base.href, '城市图鉴索引及', previews.packs.length, '个边界包、', districts.packs.length, '个分区包')
}

if (mapData) {
  const manifest = JSON.parse(await match('timetrails/map-data/manifest.json', 'application/json'))
  assert.equal(manifest.schemaVersion, 1)
  assert(Number.isSafeInteger(manifest.revision) && manifest.revision > 0)
  assert.equal(manifest.files.length, 19)
  const parts = manifest.files.flatMap(file => file.parts)
  for (const {path, bytes, sha256} of parts) {
    assert.match(path, /^(?:boundaries\/archives\/[a-f0-9]{24}|resources\/(?:archives|data)|map-data\/archives)\/[A-Za-z0-9][A-Za-z0-9_.-]*$/)
    const name = 'timetrails/' + path
    const mime = path.endsWith('.gz') ? 'application/gzip' :
      path.endsWith('.plist') ? 'application/x-plist' : 'application/octet-stream'
    if (!verified.has(name)) await match(name, mime, 120000)
    assert.deepEqual(verified.get(name), {mime, bytes, sha256}, path)
  }
  console.log('已验证', base.href, 'App 地图与图鉴第', manifest.revision, '版及', parts.length, '个下载项')
}

if (mapData) {
  const catalog = JSON.parse(await match('timetrails/map-data/manifest-v2.json', 'application/json'))
  const part = catalog.files.find(item => item.name === 'GlobeLandmarks.plist').packed
  await match('timetrails/' + part.path, 'application/octet-stream')
  const art = JSON.parse(await match('timetrails/map-data/annual-art.json', 'application/json'))
  for (const item of art.items) await match(yearbook + 'art/' + item.image, 'application/octet-stream')
  const current = JSON.parse(await match('timetrails/map-data/manifest-v3.json', 'application/json'))
  assert(current.revision > catalog.revision)
  const main = data => data.files.find(item => item.name === 'CityBoundaries.sqlite')
  const {baseBytes, baseSha256, rows, part: delta} = main(current).visitIndex
  assert.equal(baseBytes, main(catalog).bytes)
  assert.equal(baseSha256, main(catalog).sha256)
  assert.deepEqual(main(current).parts, main(catalog).parts)
  assert.match(delta.sha256, /^[a-f0-9]{64}$/)
  assert.equal(delta.path, `map-data/archives/CityBoundaries-${delta.sha256.slice(0, 24)}.visits.gz`)
  const name = 'timetrails/' + delta.path
  await match(name, 'application/gzip', 120000)
  assert.deepEqual(verified.get(name), {mime: 'application/gzip', bytes: delta.bytes, sha256: delta.sha256})
  console.log('已验证 v2 与 v3 地图清单、', rows, '个到访城市的增量、地标及', art.items.length, '份年鉴图案')
}

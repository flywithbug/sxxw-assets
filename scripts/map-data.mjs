import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {Readable} from 'node:stream'
import {pipeline} from 'node:stream/promises'
import {fileURLToPath} from 'node:url'
import {parseArgs} from 'node:util'
import {createGunzip, gzipSync, gunzipSync} from 'node:zlib'

const {values: {source, revision, check, require: requirements = []}} = parseArgs({options: {
  source: {type: 'string'},
  revision: {type: 'string'},
  require: {type: 'string', multiple: true},
  check: {type: 'boolean', default: false}
}})
const validRevision = value => Number.isInteger(value) && value > 0 && value <= 0x7fffffff
assert(check ? source === undefined && revision === undefined && requirements.length === 0 :
  source && /^[1-9][0-9]*$/.test(revision) && validRevision(Number(revision)),
  '请指定 --source <SupportFiles 目录> --revision <正整数> [--require 功能=最低版本] 或 --check')

const root = fileURLToPath(new URL('../public/timetrails/', import.meta.url))
const folder = path.join(root, 'map-data')
const destination = path.join(folder, 'manifest.json')
const partLimit = 24 * 1024 ** 2
const fileLimit = 256 * 1024 ** 2
const databaseNames = ['CityBoundaries.sqlite', 'CityBoundaries-US.sqlite', 'CityBoundaries-World.sqlite']
const globeNames = [
  'GlobeAtlas.json', 'GlobeSeasonTiles.plist', 'GlobeLandmarks.plist', 'CityLightBasemap.bin',
  'GlobeSeasons.plist', 'CityLightCountries.bin', 'GlobeRelief.bin', 'GlobeOcean.bin',
  'GlobeTerrain.bin', 'GlobeCoasts.bin'
]
const supplements = [
  'CityPuzzleDistricts.sqlite', 'CityVisitNames.json', 'GeographicNames.json',
  'OSMCityNames.tsv', 'OSMLocalNames.tsv', 'WorldCities.sqlite'
]
const digest = data => createHash('sha256').update(data).digest('hex')
const measure = data => ({bytes: data.length, sha256: digest(data)})
const staged = new Map()

function readManifest(directory) {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, directory, 'manifest.json')))
  assert.equal(manifest.schemaVersion, 1, directory)
  return manifest
}

function requiredRevisions(previous, target) {
  const features = ['lightMap', 'globe', 'puzzle', 'atlas']
  const inherited = previous?.requiredRevisions
  if (inherited !== undefined) {
    assert(inherited && typeof inherited === 'object' && !Array.isArray(inherited), 'requiredRevisions 必须是对象')
    for (const [feature, minimum] of Object.entries(inherited)) {
      assert(features.includes(feature), '未知的资源功能 ' + feature)
      assert(validRevision(minimum) && minimum <= previous.revision, '资源最低版本无效 ' + feature)
    }
  }
  if (!requirements.length) return inherited
  const changes = new Map()
  for (const value of requirements) {
    const match = /^([A-Za-z]+)=([1-9][0-9]*)$/.exec(value)
    assert(match && features.includes(match[1]), '无效的 --require ' + value)
    const feature = match[1]
    const minimum = Number(match[2])
    assert(!changes.has(feature), '重复指定资源最低版本 ' + feature)
    assert(validRevision(minimum) && minimum <= target, '资源最低版本不能超过发布版本 ' + feature)
    changes.set(feature, minimum)
  }
  return {...inherited, ...Object.fromEntries(changes)}
}

function filePath(prefix, name, sha256, suffix = '') {
  assert.match(sha256, /^[a-f0-9]{64}$/)
  const {name: stem, ext} = path.parse(name)
  return `${prefix}/${stem}-${sha256.slice(0, 24)}${ext}${suffix}`
}

function readPart(filename) {
  const file = path.join(root, filename)
  const size = fs.statSync(file).size
  assert(size > 0 && size <= partLimit, filename)
  return fs.readFileSync(file)
}

function readSource(name) {
  const file = path.join(source, name)
  assert(fs.statSync(file).size <= fileLimit, name)
  if (name.endsWith('.sqlite')) {
    for (const suffix of ['-wal', '-journal']) {
      assert(!fs.statSync(file + suffix, {throwIfNoEntry: false})?.size, '请先关闭 SQLite 写入 ' + name)
    }
  }
  return fs.readFileSync(file)
}

function verifySQLite(header, schema, id) {
  assert.equal(header.toString('ascii', 0, 16), 'SQLite format 3\0')
  assert.equal(header.readUInt32BE(60), schema)
  if (id !== undefined) assert.equal(header.readUInt32BE(68), id)
}

// All parts of one database form a single gzip stream. Recheck both sides
// without keeping a complete compressed and uncompressed database in memory.
async function boundaryFile(database, applicationId) {
  const {name, bytes, sha256, parts} = database
  assert(Number.isInteger(bytes) && bytes > 0 && bytes <= fileLimit, name)
  assert(parts.length > 0 && parts.length <= 16, name)
  const prefix = /^archives\/[0-9a-f]{24}\//.exec(parts[0].path)?.[0]
  assert(prefix, name)
  const references = []
  function* readParts() {
    for (const [index, part] of parts.entries()) {
      const expected = `${prefix}${name}.gz.part-${String(index + 1).padStart(2, '0')}`
      assert.equal(part.path, expected)
      const filename = 'boundaries/' + expected
      const data = readPart(filename)
      assert.deepEqual(part, {path: expected, ...measure(data)}, filename)
      references.push({...part, path: filename})
      yield data
    }
  }
  const hash = createHash('sha256')
  const header = Buffer.alloc(100)
  let total = 0
  await pipeline(Readable.from(readParts()), createGunzip(), async chunks => {
    for await (const chunk of chunks) {
      if (total < header.length) chunk.copy(header, total)
      total += chunk.length
      assert(total <= bytes, name)
      hash.update(chunk)
    }
  })
  assert.equal(total, bytes, name)
  assert.equal(hash.digest('hex'), sha256, name)
  verifySQLite(header, 2, applicationId)
  return {name, bytes, sha256, encoding: 'gzip', parts: references}
}

function globeFile(item) {
  const {name, bytes, sha256} = item
  const zipped = name === 'GlobeAtlas.json'
  const expected = filePath(zipped ? 'archives' : 'data', name, sha256, zipped ? '.gz' : '')
  assert.equal(item.path, expected)
  const part = {path: 'resources/' + expected, bytes, sha256}
  const data = readPart(part.path)
  assert.deepEqual(measure(data), {bytes, sha256}, name)
  if (!zipped) return {name, bytes, sha256, encoding: 'raw', parts: [part]}
  assert.equal(item.encoding, 'gzip')
  assert(Number.isInteger(item.originalBytes) && item.originalBytes > 0 && item.originalBytes <= fileLimit, name)
  const original = gunzipSync(data, {maxOutputLength: item.originalBytes})
  assert.deepEqual(measure(original), {bytes: item.originalBytes, sha256: item.originalSha256}, name)
  return {name, bytes: item.originalBytes, sha256: item.originalSha256, encoding: 'gzip', parts: [part]}
}

function supplementalFile(name, previous) {
  const original = check ? null : readSource(name)
  if (check) assert(previous && Number.isInteger(previous.bytes) && previous.bytes > 0 && previous.bytes <= fileLimit, name)
  // Verify published bytes as-is. Different zlib releases can produce different valid archives.
  const archive = check ? readPart(filePath('map-data/archives', name, previous.parts[0].sha256, '.gz')) :
    gzipSync(original, {level: 6})
  assert(archive.length <= partLimit, name)
  const data = gunzipSync(archive, {maxOutputLength: original?.length ?? previous.bytes})
  assert(data.length > 0 && (!original || original.equals(data)), name)
  if (name.endsWith('.sqlite')) verifySQLite(data, name === 'CityPuzzleDistricts.sqlite' ? 1 : 0)
  if (name.endsWith('.json')) JSON.parse(data)
  if (name.endsWith('.tsv')) assert(data.toString('utf8', 0, 4) === 'key\t', name)
  const sha256 = digest(archive)
  const filename = filePath('map-data/archives', name, sha256, '.gz')
  if (!check) staged.set(filename, archive)
  return {name, ...measure(data), encoding: 'gzip', parts: [{path: filename, bytes: archive.length, sha256}]}
}

function publish(manifest) {
  fs.mkdirSync(path.join(folder, 'archives'), {recursive: true})
  const stage = fs.mkdtempSync(path.join(folder, '.stage-'))
  try {
    for (const [filename, data] of staged) {
      const target = path.join(root, filename)
      const temporary = path.join(stage, path.basename(filename))
      fs.writeFileSync(temporary, data, {flag: 'wx'})
      try {
        fs.linkSync(temporary, target)
      } catch (error) {
        if (error.code !== 'EEXIST') throw error
        assert(fs.readFileSync(target).equals(data), '已发布的归档内容不符 ' + filename)
      }
    }
    const temporary = path.join(stage, 'manifest.json')
    fs.writeFileSync(temporary, JSON.stringify(manifest, null, 2) + '\n')
    fs.renameSync(temporary, destination)
  } finally {
    fs.rmSync(stage, {recursive: true, force: true})
  }
}

const previous = check || fs.existsSync(destination) ? readManifest('map-data') : null
if (previous) {
  assert(validRevision(previous.revision), 'App 资源版本号无效')
  if (!check) assert(Number(revision) >= previous.revision, 'App 资源版本号不能回退')
}
const targetRevision = check ? previous.revision : Number(revision)
const minimums = requiredRevisions(previous, targetRevision)
const boundaries = readManifest('boundaries')
const globe = readManifest('resources').collections.find(group => group.id === 'globe')
const guide = readManifest('city-guide')
assert(Number.isInteger(boundaries.applicationId) && boundaries.applicationId > 0 && boundaries.applicationId <= 0x7fffffff)
assert.equal(boundaries.applicationId, guide.boundaryApplicationId)
assert.deepEqual(boundaries.databases.map(db => db.name), databaseNames)
assert.deepEqual(boundaries.databases.map(({name, sha256}) => ({name, sha256})), guide.databases)
assert.deepEqual(globe.items.map(item => item.name), globeNames)
assert.equal(globe.items[0].originalSha256, guide.atlasSha256)

const files = []
for (const database of boundaries.databases) files.push(await boundaryFile(database, boundaries.applicationId))
files.push(...globe.items.map(globeFile))
if (!check) {
  for (const {name, bytes, sha256} of files) {
    assert.deepEqual(measure(readSource(name)), {bytes, sha256}, '请先用同批随包文件更新已有资源 ' + name)
  }
}
for (const name of supplements) files.push(supplementalFile(name, previous?.files.find(file => file.name === name)))
const manifest = {schemaVersion: 1, revision: targetRevision, boundaryApplicationId: boundaries.applicationId, files}
if (minimums !== undefined) manifest.requiredRevisions = minimums
const parts = files.flatMap(file => file.parts)
const total = entries => entries.reduce((sum, entry) => sum + entry.bytes, 0)
// Keep publication within the size limits accepted by MapResourceManifest on iOS.
assert(total(files) <= 512 * 1024 ** 2 && total(parts) <= 384 * 1024 ** 2, '资源包超过 App 可安装的大小')
assert(new Set(parts.map(part => part.path)).size === parts.length, '下载地址重复')
assert((check ? fs.statSync(destination).size : Buffer.byteLength(JSON.stringify(manifest, null, 2)) + 1) <= 128 * 1024,
  '清单超过 App 可读取的大小')
if (check || manifest.revision === previous?.revision) {
  assert.deepEqual(previous, manifest, check ? 'App 清单与发布资源不一致' : '同一版本不能修改内容，请递增 --revision')
}
if (!check) publish(manifest)
console.log(`App 地图与图鉴第 ${manifest.revision} 版，${files.length} 个文件，${parts.length} 个下载项，下载 ${total(parts)} 字节，安装 ${total(files)} 字节`)

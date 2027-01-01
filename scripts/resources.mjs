import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {parseArgs} from 'node:util'
import {gzipSync, gunzipSync} from 'node:zlib'

const {values: {source, check}} = parseArgs({options: {
  source: {type: 'string'},
  check: {type: 'boolean', default: false}
}})
assert(check !== Boolean(source), '请指定 --source <SupportFiles 目录> 或 --check')

const root = fileURLToPath(new URL('../', import.meta.url))
const site = path.join(root, 'public/timetrails/resources')
const manifestFile = path.join(site, 'manifest.json')
const maxBytes = 24 * 1024 ** 2
const atlasName = 'GlobeAtlas.json'
const globe = {
  'GlobeAtlas.json': '全球城市目录',
  'GlobeSeasonTiles.plist': '季节色彩分块',
  'GlobeLandmarks.plist': '城市地标',
  'CityLightBasemap.bin': '点亮地图底图',
  'GlobeSeasons.plist': '季节植被与积雪',
  'CityLightCountries.bin': '点亮地图国家和地区轮廓',
  'GlobeRelief.bin': '近景地形与山体阴影',
  'GlobeOcean.bin': '海陆蒙版',
  'GlobeTerrain.bin': '球面地形高程',
  'GlobeCoasts.bin': '海岸线'
}
const annual = {
  AnnualCover: '通用年鉴封面',
  AnnualCoast: '海岸分享插画',
  AnnualOrbit: '轨道分享插画',
  AnnualAurora: '极光壁纸',
  AnnualBalloon: '热气球壁纸',
  AnnualCoastLock: '海岸壁纸',
  AnnualOrbitLock: '轨道壁纸',
  AnnualSummitLock: '山峰壁纸'
}
const mediaTypes = {
  '.bin': 'application/octet-stream',
  '.plist': 'application/x-plist',
  '.json': 'application/gzip',
  '.png': 'image/png',
  '.svg': 'image/svg+xml'
}
const collections = {globe: '足迹星球数据', annual: '年鉴配图'}
const storageDirectories = ['archives', 'data', 'images']
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const shaPattern = /^[a-f0-9]{64}$/
const imageName = /^[a-zA-Z0-9][a-zA-Z0-9._-]*\.(png|svg)$/

function resourcePath(name, digest) {
  const {name: stem, ext} = path.parse(name)
  const filename = `${stem}-${digest.slice(0, 24)}${ext}`
  if (name === atlasName) return `archives/${filename}.gz`
  return `${imageName.test(name) ? 'images' : 'data'}/${filename}`
}

function describe(name, label, bytes, original) {
  const sha256 = sha(bytes)
  const item = {name, label, path: resourcePath(name, sha256), bytes: bytes.length, sha256,
    mediaType: mediaTypes[path.extname(name)]}
  if (original) {
    return {...item, encoding: 'gzip', originalBytes: original.length, originalSha256: sha(original)}
  }
  return item
}

function annualOriginal(imageset) {
  const folder = path.join(source, 'Assets.xcassets', imageset + '.imageset')
  const {images} = JSON.parse(fs.readFileSync(path.join(folder, 'Contents.json')))
  const names = [...new Set(images.map(image => image.filename).filter(Boolean))]
  assert(names.length === 1 && imageName.test(names[0]), '图片集应有一个 PNG 或 SVG 原件：' + imageset)
  return {name: names[0], file: path.join(folder, names[0])}
}

function verify(manifest, folder) {
  assert.equal(manifest.schemaVersion, 1)
  assert.deepEqual(manifest.collections.map(({id, title}) => [id, title]), Object.entries(collections))
  const [globeCollection, annualCollection] = manifest.collections
  assert.deepEqual(globeCollection.items.map(({name, label}) => [name, label]), Object.entries(globe))
  assert.deepEqual(annualCollection.items.map(({label}) => label), Object.values(annual))
  assert(annualCollection.items.every(({name}) => imageName.test(name)), '年鉴配图格式不受支持')
  const items = manifest.collections.flatMap(collection => collection.items)
  assert.equal(new Set(items.map(item => item.name)).size, items.length, '存在同名资源')

  for (const item of items) {
    assert(shaPattern.test(item.sha256) && item.path === resourcePath(item.name, item.sha256), item.name)
    const file = path.join(folder, item.path)
    assert(Number.isSafeInteger(item.bytes) && item.bytes > 0 && item.bytes <= maxBytes, item.name)
    assert.equal(fs.statSync(file).size, item.bytes, item.name)
    const contents = fs.readFileSync(file)
    let original
    if (item.name === atlasName) {
      assert(Number.isSafeInteger(item.originalBytes) && item.originalBytes > 0, item.name)
      original = gunzipSync(contents, {maxOutputLength: item.originalBytes})
    }
    assert.deepEqual(item, describe(item.name, item.label, contents, original), item.name)
  }
}

function publish() {
  const stage = fs.mkdtempSync(path.join(root, '.resources-'))
  try {
    for (const directory of storageDirectories) fs.mkdirSync(path.join(stage, directory))
    function stageItem({name, file}, label) {
      const contents = fs.readFileSync(file)
      const compressed = name === atlasName ? gzipSync(contents, {level: 6}) : null
      const bytes = compressed ?? contents
      const item = describe(name, label, bytes, compressed && contents)
      assert(bytes.length > 0 && bytes.length <= maxBytes, '资源大小不在发布范围内：' + name)
      fs.writeFileSync(path.join(stage, item.path), bytes, {flag: 'wx'})
      return item
    }
    const manifest = {schemaVersion: 1, collections: [
      {id: 'globe', title: collections.globe, items: Object.entries(globe).map(([name, label]) =>
        stageItem({name, file: path.join(source, name)}, label))},
      {id: 'annual', title: collections.annual, items: Object.entries(annual).map(([imageset, label]) =>
        stageItem(annualOriginal(imageset), label))}
    ]}
    verify(manifest, stage)
    for (const directory of storageDirectories) fs.mkdirSync(path.join(site, directory), {recursive: true})
    for (const {items} of manifest.collections) {
      for (const item of items) {
        const staged = path.join(stage, item.path)
        const published = path.join(site, item.path)
        try {
          fs.linkSync(staged, published)
        } catch (error) {
          if (error.code !== 'EEXIST') throw error
          assert(fs.readFileSync(published).equals(fs.readFileSync(staged)), '已发布地址的内容不符：' + item.path)
        }
      }
    }
    const stagedManifest = path.join(stage, 'manifest.json')
    fs.writeFileSync(stagedManifest, JSON.stringify(manifest, null, 2) + '\n')
    fs.renameSync(stagedManifest, manifestFile)
    return manifest
  } finally {
    fs.rmSync(stage, {recursive: true, force: true})
  }
}

const manifest = check ? JSON.parse(fs.readFileSync(manifestFile)) : publish()
if (check) verify(manifest, site)
for (const {title, items} of manifest.collections) {
  console.log(title, items.length, '项，', items.reduce((sum, item) => sum + item.bytes, 0), '字节')
}

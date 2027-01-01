import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {parseArgs} from 'node:util'

const {values: {check, ios}} = parseArgs({options: {
  check: {type: 'boolean', default: false},
  ios: {type: 'string'}
}})
const root = fileURLToPath(new URL('../', import.meta.url))
const source = path.join(root, 'source/yearbook')
const site = path.join(root, 'public/timetrails/yearbook')
const app = ios && path.resolve(ios, 'TimeTrails/TimeTrails/SupportFiles/AnnualCovers')
if (app) assert(fs.existsSync(path.join(ios, 'TimeTrails/TimeTrails.xcodeproj/project.pbxproj')), '请提供 TimeTrails 仓库根目录')
const catalog = JSON.parse(fs.readFileSync(path.join(source, 'catalog.json')))
assert.equal(catalog.schemaVersion, 1)
const regions = new Set(['CN', 'TW', 'JP', 'KR', 'US', 'AU', 'GB', 'FR', 'DE', 'RU'])
const fields = ['title','slogan','caption','place','date','locale']
const files = new Map()
const identifiers = new Set()
const sha = bytes => createHash('sha256').update(bytes).digest('hex')

const items = catalog.items.map(record => {
  const {code, year, altTheme} = record
  assert(regions.has(code) && Number.isInteger(year) && year >= 2020 && year < 2100 && typeof altTheme === 'boolean')
  const key = code + '-' + year + (altTheme ? '-moon' : '')
  assert(!identifiers.has(key), '重复条目 ' + key)
  identifiers.add(key)
  const item = {code, year, altTheme}
  for (const field of fields) {
    assert(typeof record[field] === 'string' && record[field].trim(), '缺少字段 ' + key + ' ' + field)
    item[field] = record[field]
  }
  assert(item.date.startsWith(year + '-') && new Date(item.date).toISOString().slice(0, 10) === item.date)
  const bytes = fs.readFileSync(path.join(source, key + '.jpg'))
  assert(bytes.length > 1000 && bytes.length <= 1000000 && bytes.readUInt16BE(0) === 0xffd8 && bytes.readUInt16BE(bytes.length - 2) === 0xffd9, '无效的 JPEG ' + key)
  item.sha256 = sha(bytes)
  item.image = 'TT-' + key + '-' + item.sha256.slice(0,12) + '.jpg'
  item.bytes = bytes.length
  files.set(item.image, bytes)
  return item
})
for (const item of items) assert(identifiers.has(item.code + '-' + item.year), '没有对应的主封面 ' + item.image)
for (const code of regions) {
  for (let year = 2020; year <= 2026; year++) assert(identifiers.has(code + '-' + year), '不能缺少已发布的主封面 ' + code + '-' + year)
}
const manifest = Buffer.from(JSON.stringify({schemaVersion: 1, items}) + '\n')
const domestic = items.filter(i => i.code === 'CN')
const hashedName = /^TT-([A-Z]{2})-\d{4}(?:-moon)?-([a-f0-9]{12})\.jpg$/

function writeOrCheck(dir, name, expected) {
  const target = path.join(dir, name)
  if (!check) {
    fs.mkdirSync(dir, {recursive: true})
    if (!fs.existsSync(target) || !fs.readFileSync(target).equals(expected)) fs.writeFileSync(target, expected)
  }
  assert(fs.readFileSync(target).equals(expected), '内容与源文件不符 ' + target)
}

function publish(dir, name, selected, bundled) {
  const wanted = new Set(selected.map(i => i.image))
  for (const image of wanted) writeOrCheck(dir, image, files.get(image))
  writeOrCheck(dir, name, manifest)
  for (const file of fs.readdirSync(dir)) {
    if (file === name || wanted.has(file) || file === '.DS_Store') continue
    if (!bundled && file === "art" && fs.statSync(path.join(dir, file)).isDirectory()) continue
    if (bundled && ["AnnualArt.json", "AnnualPreviews.plist"].includes(file)) continue
    const match = file.match(hashedName)
    assert(match, '发现未管理的文件 ' + file)
    const filename = path.join(dir, file)
    assert(sha(fs.readFileSync(filename)).startsWith(match[2]), '散列名与文件不匹配 ' + file)
    // Keep previously published immutable URLs online for clients with an older catalog.
    if (bundled) {
      assert(!check && match[1] === 'CN', '内置目录不应包含 ' + file)
      fs.unlinkSync(filename)
    }
  }
  console.log(name, selected.length, '张图片', selected.reduce((n, i) => n + i.bytes, 0), '字节，清单', manifest.length, '字节')
}
publish(site, 'manifest.json', items, false)
if (app) publish(app, 'AnnualCovers.json', domestic, true)

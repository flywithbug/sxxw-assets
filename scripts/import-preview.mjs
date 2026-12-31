import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import assert from 'node:assert/strict'

const source = fileURLToPath(new URL('../source/yearbook/', import.meta.url))
const input = process.argv[2]
assert(input, '需要提供原始预览所在目录')
const catalog = fs.readFileSync(path.join(input, '封面内容.json'))
const {items} = JSON.parse(catalog)
const html = fs.readFileSync(path.join(input, '便携预览.html'), 'utf8')
const token = 'const previews='
const start = html.indexOf(token)
const end = html.indexOf(';for(const o of data)', start)
assert(start >= 0 && end > start, '找不到内嵌预览图')
const previews = JSON.parse(html.slice(start + token.length, end))
const files = new Map([['catalog.json', catalog]])
for (const {code, year, altTheme, art} of items) {
  assert(/^[A-Z]{2}$/.test(code) && Number.isInteger(year) && typeof altTheme === 'boolean')
  const name = code + '-' + year + (altTheme ? '-moon' : '') + '.jpg'
  assert(!files.has(name) && previews[art], '重复或没有无字插画 ' + name)
  const bytes = Buffer.from(previews[art], 'base64')
  assert(bytes.readUInt16BE(0) === 0xffd8 && bytes.readUInt16BE(bytes.length-2) === 0xffd9)
  files.set(name, bytes)
}
fs.mkdirSync(source, {recursive: true})
for (const [name, bytes] of files) {
  const target = path.join(source, name)
  if (fs.existsSync(target)) {
    assert(fs.readFileSync(target).equals(bytes), '不覆盖已有资料 ' + name)
  } else {
    fs.writeFileSync(target, bytes, {flag: 'wx'})
  }
}
console.log('提取无字 JPEG', items.length)

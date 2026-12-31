import assert from 'node:assert/strict'
import fs from 'node:fs'
import {parseArgs} from 'node:util'

const {positionals: [site], values: {all}} = parseArgs({
  options: {all: {type: 'boolean', default: false}}, allowPositionals: true
})
assert(site, '请提供部署站点根地址')
const base = new URL(site)
assert(base.protocol === 'https:' || (base.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(base.hostname)))
assert(!base.search && !base.hash && !base.username && !base.password)
if (!base.pathname.endsWith('/')) base.pathname += '/'
const prefix = 'timetrails/yearbook/'
const directory = new URL('../public/' + prefix, import.meta.url)

async function match(name, mime) {
  const local = fs.readFileSync(new URL(name, directory))
  const response = await fetch(new URL(prefix + name, base), {
    signal: AbortSignal.timeout(20000), redirect: 'error'
  })
  assert.equal(response.status, 200, name + ' HTTP ' + response.status)
  assert.equal(response.headers.get('content-type')?.split(';')[0].trim(), mime, name + ' MIME')
  const remote = Buffer.from(await response.arrayBuffer())
  assert(remote.equals(local), '已部署内容与发布目录不同 ' + name)
  return local
}
const {items} = JSON.parse(await match('manifest.json', 'application/json'))
const selected = all ? items : [items.find(i => i.code === 'JP'), items.find(i => i.code === 'US' && i.altTheme)]
const queue = [...selected]
async function worker() {
  while (queue.length) await match(queue.shift().image, 'image/jpeg')
}
await Promise.all(Array.from({length: 4}, worker))
console.log('已验证', base.href, '清单及', selected.length, '张插画')

import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'
import {deflateRawSync, gunzipSync, inflateRawSync} from 'node:zlib'
import {loadCountryOutlines} from '../public/country-outlines.js'

const manifestURL = new URL('../public/timetrails/resources/manifest.json', import.meta.url)
const manifest = JSON.parse(readFileSync(manifestURL))
const items = manifest.collections.find(group => group.id === 'globe').items
const entry = items.find(item => item.name === 'CityLightCountries.bin')
const binary = readFileSync(new URL(entry.path, manifestURL))

// Exercise the same fetch and decompression pipeline as the browser, entirely offline.
function serve(t, item = entry, bytes = binary) {
  const fixture = structuredClone(manifest)
  Object.assign(fixture.collections.find(group => group.id === 'globe').items.find(row => row.name === entry.name), item)
  return t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.redirect, 'error')
    if (url.href === manifestURL.href) return Response.json(fixture)
    assert.equal(url.href, new URL(item.path, manifestURL).href)
    return new Response(bytes)
  })
}

test('published country rings cover the atlas, including islands and date-line parts', async t => {
  serve(t)
  const outlines = await loadCountryOutlines()
  const atlasEntry = items.find(item => item.name === 'GlobeAtlas.json')
  const atlas = JSON.parse(gunzipSync(readFileSync(new URL(atlasEntry.path, manifestURL))))
  for (const cc of new Set(atlas.map(row => row.cc))) assert.ok(outlines.has(cc), cc)
  let decodedSize = 4
  for (const [cc, rings] of outlines) {
    assert.match(cc, /^[A-Z]{2}$/)
    assert.ok(rings.length > 0)
    for (const ring of rings) {
      assert.ok(ring.length >= 3)
      decodedSize += 4 + 8 * ring.length
      for (const [lon, lat] of ring) assert.ok(Math.abs(lon) <= 180 && Math.abs(lat) <= 90, cc)
    }
  }
  assert.equal(decodedSize, inflateRawSync(binary).length)
  for (const cc of ['HK', 'MO']) {
    assert.ok(outlines.get(cc).length > 1)
    assert.ok(outlines.get(cc).flat().every(([lon, lat]) => lon > 113 && lon < 115 && lat > 22 && lat < 23))
  }
  const fiji = outlines.get('FJ').flat()
  assert.ok(fiji.some(([lon]) => lon < -175) && fiji.some(([lon]) => lon > 175))
})

test('reject unexpected paths before requesting the asset', async t => {
  const fetch = serve(t, {...entry, path: '../' + entry.path})
  await assert.rejects(loadCountryOutlines(), /路径/)
  assert.equal(fetch.mock.callCount(), 1)
})

test('reject a truncated asset', async t => {
  serve(t, entry, binary.subarray(0, -1))
  await assert.rejects(loadCountryOutlines(), /大小/)
})

test('verify SHA-256 before decoding an asset of the right size', async t => {
  const bytes = Buffer.from(binary)
  bytes[0] ^= 1
  serve(t, entry, bytes)
  await assert.rejects(loadCountryOutlines(), /SHA-256/)
})

test('reject out-of-range E6 coordinates even with a valid checksum', async t => {
  const raw = inflateRawSync(binary)
  raw.writeInt32LE(180_000_001, 8)
  const bytes = deflateRawSync(raw)
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const path = `data/CityLightCountries-${sha256.slice(0, 24)}.bin`
  serve(t, {path, bytes: bytes.length, sha256}, bytes)
  await assert.rejects(loadCountryOutlines(), /坐标/)
})

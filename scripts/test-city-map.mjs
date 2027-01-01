import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'
import {gunzipSync} from 'node:zlib'
import {buildCatalog} from '../public/city-catalog.js'
import {guideURL, fetchGuideFile} from '../public/city-guide-files.js'
import {cityShape, loadCityShape, readOutlinePack} from '../public/city-map-data.js'
import {fitMap, outline, prepareMap} from '../public/city-map-geometry.js'
import {loadCountryOutlines} from '../public/country-outlines.js'

const read = path => readFileSync(new URL(path, guideURL))
const json = path => JSON.parse(read(path))
const guide = json('manifest.json')
const previews = json(guide.previews.path)
const districts = json('districts.json')

function directoryRows() {
  const globe = json('../resources/manifest.json').collections.find(group => group.id === 'globe')
  const entry = globe.items.find(item => item.name === 'GlobeAtlas.json')
  assert.equal(entry.originalSha256, guide.atlasSha256)
  const atlas = JSON.parse(gunzipSync(read('../resources/' + entry.path)))
  const {query} = buildCatalog(atlas, {
    databases: guide.databases, links: json(guide.index.path),
    subdivisions: json(guide.subdivisions.path), coverage: json(guide.coverage.path)
  })
  const rows = new Map()
  const {pages} = query({})
  for (let page = 1; page <= pages; page++) {
    for (const row of query({page}).rows) rows.set(row.id, row)
  }
  assert.equal(rows.size, atlas.length)
  return rows
}
const rows = directoryRows()

// Use fresh module instances for failure scenarios to isolate the in-memory pack cache.
const loader = async label => (await import('../public/city-map-data.js?' + label)).loadCityShape
function offline(t, intercept = () => undefined) {
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.redirect, 'error')
    assert.ok(url.href.startsWith(new URL('../', guideURL).href))
    return intercept(url.pathname) ?? new Response(readFileSync(url))
  })
}

// Record the number of closed rings without retaining millions of projected points.
globalThis.Path2D = class {
  rings = 0
  moveTo() {}
  lineTo() {}
  closePath() { this.rings++ }
  addPath(path) { this.rings += path.rings }
}

test('every catalog boundary resolves to one pack and each district remains selectable', async t => {
  offline(t)
  const pending = new Set()
  for (const row of rows.values()) {
    if (row.boundary) pending.add(row.boundary.id)
    else assert.ok(row.problem, row.id)
  }
  assert.equal(Object.keys(previews.byId).length, pending.size)
  const codes = new Set()
  for (const [number, entry] of previews.packs.entries()) {
    const data = await fetchGuideFile(entry, 'outlines', 'bin', 4 * 1024 ** 2)
    const groups = readOutlinePack(data)
    assert.ok(groups.size)
    for (const [id, group] of groups) {
      assert.ok(pending.delete(id), id)
      assert.equal(previews.byId[id], number, id)
      assert.equal(groups.get(group.id), group)
      const shape = cityShape(group, id)
      assert.equal(shape.polygons.length, group.records.length)
      if (group.id !== id) {
        assert.ok(shape.districts.has(shape.district), id)
        assert.ok(group.records.some(record => record.id === id && record.code === shape.district), id)
        continue
      }
      assert.equal(shape.district, '', id)
      const map = prepareMap(rows.get(id), null, shape)
      assert.ok(map.bounds.every(Number.isFinite), id)
      const drawn = new Set()
      for (const [i, area] of map.areas.entries()) {
        assert.equal(area.path.rings, shape.polygons[i].rings.length)
        if (area.code) drawn.add(area.code)
      }
      assert.deepEqual(new Set(shape.districts.keys()), drawn, id)
      for (const [code, name] of shape.districts) {
        assert.match(code, /^\d{6}$/)
        assert.ok(name && !codes.has(code), code)
        codes.add(code)
      }
    }
  }
  assert.equal(pending.size, 0)
  t.diagnostic(`${Object.keys(previews.byId).length} 个边界目标，${codes.size} 个区县，${previews.packs.length} 个预览包`)
})

test('municipalities show full districts even where no separate atlas entry exists', async t => {
  offline(t)
  for (const [id, code, name] of [
    ['1816670', '110108', '海淀区'], ['1792947', '120101', '和平区'],
    ['1796236', '310101', '黄浦区'], ['1814906', '500103', '渝中区'],
    ['1808926', '330106', '西湖区'], ['cn-152200', '152201', '乌兰浩特市']
  ]) {
    const shape = await loadCityShape(rows.get(id), guide)
    assert.equal(shape.district, '')
    assert.equal(shape.districts.get(code), name)
    assert.ok(shape.polygons.some(polygon => polygon.code === code))
  }
  const wanzhou = await loadCityShape(rows.get('12358576'), guide)
  assert.equal(wanzhou.district, '500101')
  assert.equal(wanzhou.districts.get(wanzhou.district), '万州区')
  assert.equal(wanzhou.districts.get('500103'), '渝中区')
})

test('shared names retain the point and the owner geometry, unresolved places fetch nothing', async t => {
  let requests = 0
  offline(t, () => { requests++ })
  for (const row of rows.values()) if (row.problem) assert.equal(await loadCityShape(row, guide), null)
  assert.equal(requests, 0)
  for (const [id, owner, district] of [['5323525', 'us-county-06037', ''], ['1798425', 'cn-330726', '330726']]) {
    const row = rows.get(id)
    const shape = await loadCityShape(row, guide)
    assert.deepEqual(shape.polygons, (await loadCityShape(rows.get(owner), guide)).polygons)
    assert.equal(shape.district, district)
    const map = prepareMap(row, null, shape)
    assert.equal(map.pin, true)
    assert.ok(containsOrigin(map.bounds))
  }
})

test('supplemental cities expose all districts and preselect only reviewed children', async t => {
  offline(t)
  const expected = {
    5128581: 5, 2643743: 33, 1850147: 23, 1853909: 24, 1835848: 25,
    1609350: 50, 2988507: 20, 2950159: 12, 2761369: 23
  }
  const parents = new Set()
  for (const [id, [pack, code, name]] of Object.entries(districts.byId)) {
    const row = rows.get(id)
    const shape = await loadCityShape(row, guide)
    assert.equal(shape.name, name)
    assert.equal(shape.download, new URL(districts.packs[pack].path, guideURL).href)
    assert.equal(shape.credit, districts.credits[pack])
    assert.equal(shape.district, code)
    assert.equal(prepareMap(row, null, shape).pin, false)
    if (code) {
      assert.ok(shape.districts.get(code))
    } else {
      assert.equal(shape.districts.size, expected[id], name)
      assert.deepEqual(new Set(shape.polygons.map(item => item.code)), new Set(shape.districts.keys()))
      parents.add(id)
    }
  }
  assert.deepEqual(parents, new Set(Object.keys(expected)))
})

const containsOrigin = ([left, top, right, bottom]) => left <= 0 && top <= 0 && right >= 0 && bottom >= 0
function checkFit(bounds, latitude, width, height, insetWidth, insetHeight, small) {
  const {sx, sy, tx, ty} = fitMap(bounds, latitude, width, height, insetWidth, insetHeight, small)
  const [left, top, right, bottom] = bounds
  assert.ok(sx > 0 && sy > 0)
  assert.ok(left * sx + tx >= 0 && right * sx + tx <= width)
  assert.ok(top * sy + ty >= 0 && bottom * sy + ty <= height)
  assert.ok(right * sx + tx < width - insetWidth || top * sy + ty > insetHeight)
}

test('tiny countries, islands and date-line rings fit outside the inset', async t => {
  offline(t)
  const world = await loadCountryOutlines()
  const seam = outline([[[179, 12], [-179, 11], [-179, 12]]], 180, 12)
  assert.deepEqual(seam.bounds, [-1, 0, 1, 1])
  for (const id of ['1819729', '1821274', '6691831', '2198148', '5856195', '292878']) {
    const row = rows.get(id)
    const rings = world.get(row.cc)
    const map = prepareMap(row, rings, await loadCityShape(row, guide))
    assert.equal(map.country.path.rings, rings.length)
    assert.ok(containsOrigin(map.country.bounds))
    assert.ok(map.country.bounds[2] - map.country.bounds[0] < 180)
    for (const box of [map.country.bounds, map.bounds].filter(Boolean)) {
      checkFit(box, map.lat, 280, 205, 92, 78, false)
      checkFit(box, map.lat, 480, 260, 110, 88, false)
      checkFit(box, map.lat, 86, 58, 0, 0, true)
    }
  }
})

test('reject malformed pack lengths, invalid rings and nonexistent districts', () => {
  const bytes = read(districts.packs[districts.byId['5128581'][0]].path)
  assert.throws(() => readOutlinePack(bytes.subarray(0, -1)), /记录不完整/)
  assert.throws(() => readOutlinePack(Buffer.concat([bytes, Buffer.alloc(1)])), /长度不符/)
  const group = readOutlinePack(bytes).get('5128581')
  assert.throws(() => cityShape(group, group.id, 'US-NYC-99'), /分区编号不匹配/)
  group.records[0].data = new Uint8Array([0])
  assert.throws(() => cityShape(group, group.id), /无效的区域轮廓/)
})

for (const fault of ['wrong pack', 'duplicate owner']) {
  test(`a valid but unrelated district pack falls back to the city outline (${fault})`, async t => {
    const load = await loader(fault)
    const wrong = structuredClone(districts)
    const paris = districts.byId['2988507'][0]
    if (fault === 'wrong pack') wrong.packs[wrong.byId['5128581'][0]] = districts.packs[paris]
    else wrong.byId['5128581'][0] = paris
    offline(t, path => path.endsWith('/districts.json') ? Response.json(wrong) : undefined)
    const shape = await load(rows.get('5128581'), guide)
    assert.equal(shape.name, '纽约')
    assert.equal(shape.download, undefined)
    assert.equal(shape.districts.size, 0)
    assert.ok(shape.polygons.length)
  })
}

test('a stale district index and a damaged optional pack fall back and can be retried', async t => {
  const load = await loader('district-retry')
  const row = rows.get('5125771')
  const pack = districts.packs[districts.byId[row.id][0]]
  let stale = true, damaged = true
  offline(t, path => {
    if (stale && path.endsWith('/districts.json')) {
      stale = false
      return Response.json({...districts, atlasSha256: '0'.repeat(64)})
    }
    if (damaged && path.endsWith(pack.path)) {
      damaged = false
      return new Response(new Uint8Array(pack.bytes))
    }
  })
  for (let attempt = 0; attempt < 2; attempt++) {
    const fallback = await load(row, guide)
    assert.equal(fallback.download, undefined)
    assert.equal(prepareMap(row, null, fallback).pin, true)
  }
  assert.equal((await load(row, guide)).district, 'US-NYC-1')
})

test('an unverified primary pack cannot be shown and does not poison the cache', async t => {
  const load = await loader('outline-retry')
  const row = rows.get('1816670')
  const pack = previews.packs[previews.byId[row.id]]
  let damaged = true
  offline(t, path => {
    if (damaged && path.endsWith(pack.path)) {
      damaged = false
      return new Response(new Uint8Array(pack.bytes))
    }
  })
  await assert.rejects(load(row, guide), /SHA-256/)
  assert.equal((await load(row, guide)).districts.get('110108'), '海淀区')
})

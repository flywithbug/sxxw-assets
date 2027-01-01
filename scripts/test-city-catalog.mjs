import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'
import {gunzipSync} from 'node:zlib'
import {buildCatalog} from '../public/city-catalog.js'

const root = new URL('../public/timetrails/', import.meta.url)
const read = path => readFileSync(new URL(path, root))
const resources = JSON.parse(read('resources/manifest.json'))
const entry = resources.collections.find(group => group.id === 'globe').items.find(item => item.name === 'GlobeAtlas.json')
const atlas = JSON.parse(gunzipSync(read('resources/' + entry.path)))
const guide = JSON.parse(read('city-guide/manifest.json'))
const index = entry => JSON.parse(read('city-guide/' + entry.path))
const databases = guide.databases
const links = index(guide.index)
const subdivisions = index(guide.subdivisions)
const coverage = index(guide.coverage)
const catalog = buildCatalog(atlas, {databases, links, subdivisions, coverage})
const {query} = catalog
const byId = new Map(atlas.map(row => [row.key, row]))
const sum = entries => entries.reduce((total, entry) => total + entry.count, 0)

test('all pages partition the atlas into direct, shared and unresolved boundaries', () => {
  assert.equal(catalog.total, byId.size)
  assert.equal(sum(catalog.regions), atlas.length)
  assert.ok(catalog.hasCoverage && catalog.hasSubdivisions)
  const expected = {
    all: atlas.length,
    matched: Object.keys(links).length + coverage.parents.length,
    shared: Object.keys(coverage.targets).length,
    unmatched: Object.keys(coverage.problems).length
  }
  const remaining = new Set(byId.keys())
  const unclassified = new Set(byId.keys())
  const parents = new Set(coverage.parents)
  for (const match of Object.keys(expected)) {
    const first = query({match})
    assert.equal(first.match, match)
    assert.equal(first.total, expected[match])
    assert.deepEqual(first.counts, expected)
    assert.equal(first.pages, Math.max(1, Math.ceil(first.total / 30)))
    for (let page = 1; page <= first.pages; page++) {
      const result = query({match, page})
      assert.equal(result.page, page)
      assert.equal(result.rows.length, Math.min(30, first.total - (page - 1) * 30))
      for (const {id, cc, boundary, problem} of result.rows) {
        if (match === 'all') {
          assert.ok(remaining.delete(id), id)
          continue
        }
        assert.ok(unclassified.delete(id), id)
        if (match === 'unmatched') {
          assert.equal(boundary, undefined, id)
          assert.ok(['uncovered', 'ambiguous', 'region'].includes(problem), id)
          assert.equal(problem, coverage.problems[id], id)
          continue
        }
        assert.equal(problem, undefined, id)
        const target = match === 'shared' ? coverage.targets[id] : id
        assert.equal(boundary.id, target, id)
        assert.equal(byId.get(target).cc, cc, id)
        assert.equal(boundary.name, byId.get(target).name, id)
        if (parents.has(id)) {
          assert.equal(boundary.scope, 'region', id)
          assert.equal(boundary.database, 'CityBoundaries.sqlite', id)
        } else {
          assert.equal(boundary.database, databases[links[target][0][0]].name, id)
          assert.equal(boundary.scope === 'shared', match === 'shared', id)
        }
      }
    }
  }
  assert.equal(remaining.size, 0)
  assert.equal(unclassified.size, 0)
})

test('Chinese prefectures, county-level cities and merged districts keep distinct map scopes', () => {
  const place = {region: 'CN', area: '浙江省', locality: '1805528'}
  const jinhua = query(place)
  assert.equal(jinhua.rows[0].id, place.locality)
  assert.equal(jinhua.rows[0].boundary.scope, 'region')
  assert.equal(jinhua.localities.find(item => item.key === place.locality).count, jinhua.total)
  const yiwu = query({...place, search: '金华市 义乌'}).rows[0]
  assert.equal(yiwu.boundary.id, '1814870')
  assert.equal(yiwu.boundary.scope, '')
  const aksu = query({region: 'CN', area: '新疆维吾尔自治区', locality: 'cn-652900'})
  assert.equal(aksu.rows[0].boundary.id, 'cn-652900')
  assert.equal(aksu.rows[0].boundary.scope, 'region')
  assert.ok(aksu.rows.some(row => row.id === '1529660' && row.parent === '阿克苏地区'))
  const pudong = query({region: 'CN', area: '上海市', locality: '1798524'}).rows[0]
  assert.equal(pudong.boundary.id, '1798524')
  assert.equal(pudong.boundary.visitName, '上海')
})

test('US county browsing preserves city boundaries and directs shared place names to the owner', () => {
  const county = {region: 'US', area: 'California', locality: 'us-county-06037'}
  const california = query({region: county.region, area: county.area})
  assert.equal(sum(california.localities), california.total)
  assert.equal(query({...county, page: 0}).rows[0].id, county.locality)
  assert.equal(query({...county, search: '5368361', match: 'matched'}).rows[0].boundary.id, '5368361')
  const altadena = query({...county, search: '加利福尼亚州 Altadena', match: 'shared'})
  assert.equal(altadena.rows[0].boundary.id, county.locality)
  assert.equal(altadena.rows[0].boundary.scope, 'shared')
  assert.equal(query({...county, area: 'Texas'}).locality, '')
  const empty = query({...county, search: 'Altadena', match: 'matched', page: 5})
  assert.equal(empty.total, 0)
  assert.equal(empty.page, 1)
  assert.equal(empty.counts.shared, altadena.total)
})

test('Japanese prefecture spellings merge and countries without an area level remain navigable', () => {
  const hiroshima = query({region: 'JP', area: '广岛县'})
  const variants = atlas.filter(row => row.cc === 'JP' && ['廣島縣', '広島県', '广岛县'].includes(row.province))
  assert.equal(hiroshima.total, variants.length)
  assert.equal(sum(hiroshima.localities), variants.length)
  assert.equal(query({region: 'JP', area: '广岛县', locality: '1862415'}).rows[0].id, '1862415')
  const singapore = query({region: 'SG', area: 'California', locality: '1880252'})
  assert.deepEqual(singapore.areas, [])
  assert.equal(singapore.area, '')
  assert.equal(singapore.locality, '1880252')
  assert.equal(singapore.rows[0].name, '新加坡')
})

test('missing indexes never classify unchecked places as unresolved', () => {
  const sample = ['5368361', '5323525', 'us-county-06037'].map(id => byId.get(id))
  for (const indexes of [{}, {databases, links, subdivisions, coverage: null}]) {
    const degraded = buildCatalog(sample, indexes)
    assert.equal(degraded.hasCoverage, false)
    const result = degraded.query({region: 'US', match: 'unmatched'})
    assert.equal(result.match, 'all')
    assert.equal(result.total, sample.length)
    assert.equal(result.counts.unmatched, 0)
    assert.ok(result.rows.every(row => !row.problem))
    assert.equal(result.rows.find(row => row.id === '5323525').boundary, undefined)
  }
})

test('an exact catalog ID cannot select another record with the same substring', () => {
  const result = query({search: '70225', match: 'all'})
  assert.deepEqual(result.rows.map(row => row.id), ['70225'])
  assert.equal(query({search: '70225', match: 'matched'}).total, 0)
})

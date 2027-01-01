const chinese = /\p{Script=Han}/u
const compareNames = new Intl.Collator('zh-Hans', {numeric: true}).compare
const byName = (left, right) => compareNames(left.name, right.name)
const text = value => typeof value === 'string' ? value : ''
const coordinate = (value, limit) => Number.isFinite(value) && Math.abs(value) <= limit ? value : null
const normalize = value => value.normalize('NFKD').toLowerCase()
  .replace(/(\p{Script=Latin})\p{Mark}+/gu, '$1').normalize('NFC')
const unknownArea = '__unknown'
const pageSize = 30

// The atlas combines place names and boundary records from different languages.
const areaAliases = {
  GB: {'Alba / Scotland': 'Scotland', 'Cymru / Wales': 'Wales', 'Northern Ireland / Tuaisceart Éireann': 'Northern Ireland'},
  CA: {'Québec': 'Quebec', 'New Brunswick / Nouveau-Brunswick': 'New Brunswick'},
  KR: {'강원특별자치도': 'Gangwon-do', '경상북도': 'Gyeongsangbuk-do', '충청남도': 'Chungcheongnam-do'}
}
const jpCharacters = {
  縣: '县', 県: '县', 広: '广', 廣: '广', 徳: '德', 愛: '爱', 東: '东', 靜: '静', 縄: '绳', 繩: '绳',
  児: '儿', 兒: '儿', 葉: '叶', 岡: '冈', 島: '岛', 賀: '贺', 長: '长', 馬: '马', 庫: '库'
}

function getArea(group, source) {
  const province = text(source.province)
  const original = text(source.areaEN) || province
  const key = group.code === 'JP' && province
    ? province.replace(/[縣県広廣徳愛東靜縄繩児兒葉岡島賀長馬庫]/gu, ch => jpCharacters[ch])
    : areaAliases[group.code]?.[original] ?? (original || unknownArea)
  let area = group.areaMap.get(key)
  if (!area) {
    area = {key, name: key === unknownArea ? '未标注行政区' : key, records: [], names: new Map(), preferredCount: 0}
    group.areaMap.set(key, area)
  }
  if (group.code !== 'JP' && province !== key && chinese.test(province)) {
    const count = (area.names.get(province) ?? 0) + 1
    area.names.set(province, count)
    if (count > area.preferredCount) {
      area.name = province
      area.preferredCount = count
    }
  }
  return area
}

function placeKind(source) {
  if (source.role || source.roleEN) return source.role || source.roleEN
  if (source.key.startsWith('us-county-')) return '郡或同级区'
  if (source.key.startsWith('us-place-')) return '市镇'
  if (source.cc === 'CN') {
    if (source.countyCode) return '区县'
    if (/^\d{4}(?!00)\d{2}$/.test(source.adminCode)) return '县级市'
    if (!source.adminCode) return '地名'
  }
  return source.boundaryUnit ? '行政区' : '城市'
}

function buildRecords(atlas) {
  const records = []
  const groups = new Map()
  const byId = new Map()
  for (const [index, source] of atlas.entries()) {
    if (!text(source?.key) || !text(source.name) || !text(source.cc) || byId.has(source.key)) {
      throw new Error(`城市目录第 ${index + 1} 条缺少有效的城市编号、名称或地区代码`)
    }
    const cc = source.cc
    let group = groups.get(cc)
    if (!group) {
      group = {code: cc, name: text(source.country) || text(source.regionEN) || cc, records: [], areaMap: new Map()}
      groups.set(cc, group)
    }
    const area = getArea(group, source)
    const aliases = source.aliases && typeof source.aliases === 'object' ? Object.values(source.aliases) : []
    const searchText = normalize([
      source.key, source.name, source.en, source.fullName, source.original, source.formerName,
      source.localIDs, source.countyCode, source.adminCode, source.areaCode, source.province, source.areaEN,
      source.country, source.regionEN, cc, source.role, source.roleEN, source.landmark, source.landmarkEN,
      source.tz, ...aliases
    ].join('\n'))
    const row = {
      id: source.key, name: source.name, englishName: text(source.en), region: group.name, cc,
      kind: placeKind(source), landmark: text(source.landmark) || text(source.landmarkEN),
      latitude: coordinate(source.lat, 90), longitude: coordinate(source.lon, 180),
      mapLatitude: coordinate(source.mapLat, 90), mapLongitude: coordinate(source.mapLon, 180),
      timeZone: text(source.tz)
    }
    const record = {row, area, searchText, adminCode: text(source.adminCode), fullName: text(source.fullName), locality: row.id}
    records.push(record)
    byId.set(row.id, record)
    group.records.push(record)
    area.records.push(record)
  }
  for (const group of groups.values()) {
    group.areas = group.areaMap.size === 1 && group.areaMap.has(unknownArea) ? [] :
      Array.from(group.areaMap.values(), ({key, name, records}) => ({key, name, count: records.length})).sort(byName)
  }
  const regions = Array.from(groups.values(), ({code, name, records}) =>
    ({code, name, count: records.length})).sort(byName)
  return {records, groups, byId, regions}
}

function assignBoundaries({records, byId}, {links, databases, coverage, subdivisions}) {
  const parents = new Set(coverage?.parents)
  for (const record of records) {
    const {row, area} = record
    const {id, cc} = row
    row.area = area.key === unknownArea ? '' : area.name
    const owner = byId.get(coverage?.targets[id])
    const direct = links?.[id]?.[0]
    const regional = cc === 'CN' && (parents.has(id) || (direct && /^\d{4}00$/.test(record.adminCode)))
    const target = owner?.row ?? row
    const link = links?.[target.id]?.[0]
    if (regional || link) {
      record.match = owner ? 'shared' : 'matched'
      row.boundary = {
        database: regional ? 'CityBoundaries.sqlite' : databases[link[0]].name,
        id: target.id, name: target.name,
        scope: regional ? 'region' : owner ? 'shared' : '',
        visitId: link?.[1] ?? '',
        visitName: direct && direct[1] !== id ? byId.get(direct[1])?.row.name : ''
      }
      if (owner) row.kind = '地名'
      else if (row.boundary.visitName) row.kind = '市辖区'
      else if (parents.has(id)) row.kind = '地级行政区'
    } else if (coverage?.problems[id]) {
      record.match = 'unmatched'
      row.problem = coverage.problems[id]
    }
    // Browsing by county and assigning a map boundary answer different questions.
    // In the US a city can have its own boundary while its point lies in a county.
    const parent = byId.get(subdivisions?.[id]) ??
      (cc === 'CN' ? byId.get(subdivisions?.[owner?.row.id]) : cc === 'US' ? undefined : owner)
    if (parent && parent.area === area) {
      row.parent = parent.fullName || parent.row.name
      if (row.parent !== row.area) record.locality = parent.row.id
    }
    record.searchText += '\n' + normalize([row.area, row.parent, parent?.row.name, parent?.row.englishName,
      owner?.row.name, owner?.row.englishName].join('\n'))
  }
}

function localities(records, byId) {
  const counts = new Map()
  for (const {locality} of records) counts.set(locality, (counts.get(locality) ?? 0) + 1)
  const entries = Array.from(counts, ([key, count]) => {
    const {row, fullName} = byId.get(key)
    return {key, name: fullName || row.name, count}
  }).sort(byName)
  const seen = new Set()
  const duplicates = new Set()
  for (const {name} of entries) {
    if (seen.has(name)) duplicates.add(name)
    seen.add(name)
  }
  for (const entry of entries) {
    if (duplicates.has(entry.name)) entry.name += ` (${entry.key})`
  }
  return entries
}

export function buildCatalog(atlas, indexes) {
  const data = buildRecords(atlas)
  assignBoundaries(data, indexes)
  const hasCoverage = !!indexes.links && !!indexes.coverage
  let previous
  function query(request) {
    const group = data.groups.get(request.region)
    const area = group?.areaMap.get(request.area)
    const level = area ?? (group && !group.areas.length ? group : null)
    if (level && !level.localities) level.localities = localities(level.records, data.byId)
    const locality = level?.localities.some(entry => entry.key === request.locality) ? request.locality : ''
    const search = normalize(text(request.search)).trim()
    const match = hasCoverage && ['matched', 'shared', 'unmatched'].includes(request.match) ? request.match : 'all'
    if (!previous || previous.group !== group || previous.area !== area ||
        previous.locality !== locality || previous.search !== search || previous.match !== match) {
      const exactId = data.byId.has(search)
      const terms = search ? search.split(/\s+/) : []
      const counts = {all: 0, matched: 0, shared: 0, unmatched: 0}
      const matches = []
      for (const record of (area ?? group ?? data).records) {
        if (locality && record.locality !== locality) continue
        if (exactId ? record.row.id !== search : !terms.every(term => record.searchText.includes(term))) continue
        counts.all++
        if (record.match) counts[record.match]++
        if (match === 'all' || match === record.match) {
          if (locality === record.row.id) matches.unshift(record.row)
          else matches.push(record.row)
        }
      }
      previous = {group, area, locality, search, match, counts, matches}
    }
    const {matches, counts} = previous
    const pages = Math.max(1, Math.ceil(matches.length / pageSize))
    const page = Number.isSafeInteger(request.page) ? Math.min(pages, Math.max(1, request.page)) : 1
    const offset = (page - 1) * pageSize
    return {
      type: 'results', requestId: request.requestId, total: matches.length, counts, page, pages, match,
      region: group?.code ?? '', area: area?.key ?? '', locality,
      areas: group?.areas ?? [], localities: level?.localities ?? [],
      rows: matches.slice(offset, offset + pageSize)
    }
  }
  return {regions: data.regions, total: data.records.length, hasCoverage, hasSubdivisions: !!indexes.subdivisions, query}
}

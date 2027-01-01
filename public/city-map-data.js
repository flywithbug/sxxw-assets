import {decodeBoundaryRings} from './boundary-geometry.js'
import {guideURL, fetchGuideFile, fetchIndex} from './city-guide-files.js'

// Index by both the parent and each child, retaining the compressed rings until
// the user opens that city. A county's islands can span many separate records.
export function readOutlinePack(bytes) {
  if (bytes.length < 6) throw new Error('无效的分区数据')
  const size = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, true)
  let offset = 4 + size
  if (offset >= bytes.length) throw new Error('无效的分区索引')
  const records = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes.subarray(4, offset)))
  const groups = new Map()
  for (const [id, code, name, parent, length] of records) {
    if (!id || ![id, code, name, parent].every(value => typeof value === 'string') ||
        !Number.isSafeInteger(length) || length < 1 || offset + length > bytes.length) {
      throw new Error('分区记录不完整')
    }
    const key = parent || id
    const group = groups.get(key) ?? {id: key, records: []}
    if (groups.has(id) && groups.get(id) !== group) throw new Error('分区归属冲突')
    groups.set(key, group)
    groups.set(id, group)
    group.records.push({id, code, name, data: bytes.subarray(offset, offset + length)})
    offset += length
  }
  if (offset !== bytes.length) throw new Error('分区数据长度不符')
  return groups
}

export function cityShape(group, id, district = '') {
  if (!group) throw new Error('缺少城市区域')
  const districts = new Map()
  const polygons = group.records.map(record => {
    const {code, name} = record
    if (code && name) districts.set(code, name)
    if (id !== group.id && record.id === id) district = code
    const rings = decodeBoundaryRings(record.data)
    if (!rings) throw new Error('无效的区域轮廓')
    return {code, rings}
  })
  if (district && !districts.has(district)) throw new Error('分区编号不匹配')
  return {polygons, districts, district}
}

const packs = new Map()
function pack(entry, type) {
  const path = entry?.path
  let promise = packs.get(path)
  if (promise) packs.delete(path)
  else {
    promise = fetchGuideFile(entry, type, 'bin', 4 * 1024 * 1024).then(readOutlinePack)
    promise.catch(() => {
      if (packs.get(path) === promise) packs.delete(path)
    })
  }
  packs.set(path, promise)
  if (packs.size > 4) packs.delete(packs.keys().next().value)
  return promise
}

async function districtIndex(atlasSha256) {
  const response = await fetch(new URL('districts.json', guideURL), {redirect: 'error', signal: AbortSignal.timeout(8000)})
  if (!response.ok) throw new Error('分区目录暂时不可用')
  const data = await response.json()
  if (data.schemaVersion !== 1 || data.atlasSha256 !== atlasSha256) throw new Error('分区目录版本不匹配')
  return data
}

// The optional city puzzle dataset has explicitly identified districts.
// Do not infer an identity from a pin falling somewhere in a city.
async function puzzleShape(index, id) {
  const relation = index.byId[id]
  if (!relation) return null
  const [number, code, name] = relation
  const entry = index.packs[number]
  const groups = await pack(entry, 'districts')
  const parents = Object.entries(index.byId).filter(([, [packIndex, district]]) => packIndex === number && !district)
  if (parents.length !== 1 || groups.size !== 1 || parents[0][1][2] !== name) return null
  const group = groups.get(parents[0][0])
  if (!group) return null
  return {
    ...cityShape(group, group.id, code), name,
    credit: index.credits[number], download: new URL(entry.path, guideURL).href
  }
}

let previews, subdivisions
export async function loadCityShape(city, source) {
  const {boundary} = city
  if (!boundary) return null
  if (city.cc !== 'CN') {
    subdivisions ??= districtIndex(source.atlasSha256).catch(() => {
      subdivisions = undefined
      return null
    })
    const index = await subdivisions
    const shape = index && await puzzleShape(index, city.id).catch(() => null)
    if (shape) return shape
  }
  previews ??= fetchIndex(source.previews, 'previews').catch(error => {
    previews = undefined
    throw error
  })
  const index = await previews
  const id = boundary.id
  const groups = await pack(index.packs[index.byId[id]], 'outlines')
  const group = groups.get(id)
  const name = group?.id === id ? boundary.name : city.parent || boundary.visitName || '所属行政区'
  return {...cityShape(group, id), name}
}

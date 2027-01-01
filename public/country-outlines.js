const manifestURL = new URL('./timetrails/resources/manifest.json', import.meta.url)
const maxFileBytes = 25 * 1024 * 1024

async function readBytes(stream, limit) {
  let size = 0
  const checked = stream.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      size += chunk.byteLength
      if (size > limit) throw new Error('地图数据超过大小限制')
      controller.enqueue(chunk)
    }
  }))
  return new Response(checked).arrayBuffer()
}

// CLM2 stores one delta-encoded E6 ring per record. Keep all rings, including
// islands and holes, in source order so callers can apply an even-odd fill.
function decodeOutlines(bytes) {
  const data = new DataView(bytes)
  if (bytes.byteLength < 32 || bytes.byteLength % 4 !== 0 || data.getUint32(0) !== 0x434c4d32) {
    throw new Error('地图数据格式无效')
  }
  const countries = new Map()
  for (let offset = 4; offset < bytes.byteLength;) {
    const code = String.fromCharCode(data.getUint8(offset), data.getUint8(offset + 1))
    const count = data.getUint16(offset + 2, true)
    offset += 4
    if (!/^[A-Z]{2}$/.test(code) || count < 3 || offset + 8 * count > bytes.byteLength) {
      throw new Error('地图轮廓记录无效')
    }
    let longitude = 0, latitude = 0
    const ring = []
    for (let index = 0; index < count; index++) {
      longitude += data.getInt32(offset, true)
      latitude += data.getInt32(offset + 4, true)
      offset += 8
      if (Math.abs(longitude) > 180e6 || Math.abs(latitude) > 90e6) throw new Error('地图坐标无效')
      ring.push([longitude / 1e6, latitude / 1e6])
    }
    if (!countries.has(code)) countries.set(code, [])
    countries.get(code).push(ring)
  }
  return countries
}

export async function loadCountryOutlines() {
  const response = await fetch(manifestURL, {redirect: 'error'})
  if (response.status !== 200) throw new Error('无法获取地图资源清单')
  const manifest = await response.json()
  const globe = manifest?.schemaVersion === 1 && Array.isArray(manifest.collections) &&
    manifest.collections.find(entry => entry?.id === 'globe')
  const item = Array.isArray(globe?.items) && globe.items.find(entry => entry?.name === 'CityLightCountries.bin')
  if (!item || !Number.isSafeInteger(item.bytes) || item.bytes <= 0 || item.bytes > maxFileBytes ||
      typeof item.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(item.sha256)) {
    throw new Error('地图资源清单无效')
  }
  const filename = `CityLightCountries-${item.sha256.slice(0, 24)}.bin`
  if (item.path !== `data/${filename}` && item.path !== `files/${filename}`) {
    throw new Error('地图资源路径无效')
  }
  const asset = await fetch(new URL(item.path, manifestURL), {redirect: 'error'})
  if (asset.status !== 200 || !asset.body) throw new Error('无法下载国家和地区数据')
  const compressed = await readBytes(asset.body, item.bytes)
  if (compressed.byteLength !== item.bytes) throw new Error('地图数据与清单大小不一致')
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', compressed))
  const hash = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('')
  if (hash !== item.sha256) throw new Error('地图数据的 SHA-256 校验不一致')
  const decoded = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
  return decodeOutlines(await readBytes(decoded, maxFileBytes))
}

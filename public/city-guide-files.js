export const guideURL = new URL('./timetrails/city-guide/manifest.json', import.meta.url)
export const shaPattern = /^[a-f0-9]{64}$/

export async function readExact(stream, size, label) {
  const bytes = new Uint8Array(size)
  const reader = stream.getReader()
  let offset = 0
  let finished = false
  try {
    while (true) {
      const {value, done} = await reader.read()
      if (done) {
        finished = true
        break
      }
      if (offset + value.byteLength > size) throw new Error(`${label}超过清单大小`)
      bytes.set(value, offset)
      offset += value.byteLength
    }
  } finally {
    if (!finished) await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  if (offset !== size) throw new Error(`${label}与清单大小不一致`)
  return bytes
}

export async function checkHash(bytes, expected, label) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  const hex = Array.from(hash, value => value.toString(16).padStart(2, '0')).join('')
  if (hex !== expected) throw new Error(`${label}的 SHA-256 校验不一致`)
}

export async function fetchGuideFile(entry, name, extension, limit) {
  if (!shaPattern.test(entry?.sha256) || !Number.isSafeInteger(entry.bytes) || entry.bytes < 1 ||
      entry.bytes > limit || entry.path !== `data/${name}-${entry.sha256.slice(0, 24)}.${extension}`) {
    throw new Error('图鉴文件信息无效')
  }
  const response = await fetch(new URL(entry.path, guideURL), {redirect: 'error', signal: AbortSignal.timeout(30000)})
  if (response.status !== 200 || !response.body) throw new Error(`图鉴文件加载失败（HTTP ${response.status}）`)
  const bytes = await readExact(response.body, entry.bytes, '图鉴文件')
  await checkHash(bytes, entry.sha256, '图鉴文件')
  return bytes
}

export async function fetchIndex(index, name) {
  const bytes = await fetchGuideFile(index, name, 'json', 25 * 1024 * 1024)
  return JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes))
}

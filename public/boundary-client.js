import {md5} from './vendor/noble-md5.js'

const partLimit = 24 * 1024 * 1024
const sqliteSchemaVersion = 2
const databases = new Set(['CityBoundaries.sqlite', 'CityBoundaries-US.sqlite', 'CityBoundaries-World.sqlite'])
const sqliteHeader = new TextEncoder().encode('SQLite format 3\0')
const shaPattern = /^[a-f0-9]{64}$/
const md5Pattern = /^[a-f0-9]{32}$/
const hex = bytes => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
const sha256 = async bytes => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))

function validateArchive(manifestURL, entry, applicationId) {
  const manifest = new URL(manifestURL, import.meta.url)
  if (manifest.origin !== new URL(import.meta.url).origin ||
      !['http:', 'https:'].includes(manifest.protocol) || manifest.username || manifest.password) {
    throw new Error('边界清单需从本站加载')
  }
  if (!Number.isInteger(applicationId) || applicationId <= 0 || applicationId > 0x7fffffff ||
      !databases.has(entry?.name) || !Number.isSafeInteger(entry.bytes) || entry.bytes < 100 ||
      !Number.isSafeInteger(entry.compressedBytes) || entry.compressedBytes <= 0 ||
      !shaPattern.test(entry.sha256) || !shaPattern.test(entry.compressedSha256) ||
      !md5Pattern.test(entry.md5) || !md5Pattern.test(entry.compressedMd5) ||
      !Array.isArray(entry.parts) || entry.parts.length !== Math.ceil(entry.compressedBytes / partLimit)) {
    throw new Error('边界归档清单无效')
  }

  const archivePath = /^(?:archives|parts)\/[a-f0-9]{24}\//.exec(entry.parts[0]?.path)?.[0]
  if (!archivePath) throw new Error('无法识别边界归档路径')
  return entry.parts.map((part, index) => {
    const filename = `${entry.name}.gz.part-${String(index + 1).padStart(2, '0')}`
    const expectedPath = archivePath + filename
    const expectedBytes = Math.min(partLimit, entry.compressedBytes - index * partLimit)
    if (part?.path !== expectedPath || part.bytes !== expectedBytes || !shaPattern.test(part.sha256)) {
      throw new Error(`清单分片无效 ${filename}`)
    }
    return {filename, bytes: part.bytes, sha256: part.sha256, url: new URL(expectedPath, manifest)}
  })
}

async function readExact(stream, output, signal, name) {
  const reader = stream.getReader()
  let offset = 0
  let finished = false
  try {
    while (true) {
      signal?.throwIfAborted()
      const {done, value} = await reader.read()
      if (done) {
        finished = true
        break
      }
      if (offset + value.byteLength > output.byteLength) throw new Error(`资源超过清单大小 ${name}`)
      output.set(value, offset)
      offset += value.byteLength
    }
  } finally {
    if (!finished) await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  if (offset !== output.byteLength) throw new Error(`资源大小与清单不符 ${name}`)
}

function byteStream(bytes, signal) {
  let offset = 0
  return new ReadableStream({
    pull(controller) {
      signal?.throwIfAborted()
      if (offset === bytes.byteLength) {
        controller.close()
        return
      }
      const end = Math.min(bytes.byteLength, offset + 64 * 1024)
      controller.enqueue(bytes.subarray(offset, end))
      offset = end
    }
  })
}

async function checkDigest(bytes, expectedMd5, expectedSha, name) {
  if (hex(md5(bytes)) !== expectedMd5) throw new Error(`MD5 校验不一致 ${name}`)
  if (await sha256(bytes) !== expectedSha) throw new Error(`SHA-256 校验不一致 ${name}`)
}

export async function loadBoundaryDatabase(manifestURL, entry, expectedApplicationId, {signal, onProgress} = {}) {
  signal?.throwIfAborted()
  const parts = validateArchive(manifestURL, entry, expectedApplicationId)
  const compressed = new Uint8Array(entry.compressedBytes)
  let loaded = 0
  let partIndex = 0
  const report = stage => onProgress?.({
    stage, loaded, total: compressed.byteLength, partIndex, partCount: parts.length
  })

  report('download')
  for (const part of parts) {
    const response = await fetch(part.url, {signal, redirect: 'error'})
    if (response.status !== 200 || !response.body) throw new Error(`无法下载 ${part.filename}（HTTP ${response.status}）`)
    const target = compressed.subarray(loaded, loaded + part.bytes)
    await readExact(response.body, target, signal, part.filename)
    if (await sha256(target) !== part.sha256) throw new Error(`分片校验不一致 ${part.filename}`)
    signal?.throwIfAborted()
    loaded += part.bytes
    partIndex++
    report('download')
  }

  report('verify-archive')
  await checkDigest(compressed, entry.compressedMd5, entry.compressedSha256, entry.name + '.gz')
  signal?.throwIfAborted()

  report('decompress')
  const sqlite = new Uint8Array(entry.bytes)
  const decoded = byteStream(compressed, signal).pipeThrough(new DecompressionStream('gzip'))
  await readExact(decoded, sqlite, signal, entry.name)

  report('verify-sqlite')
  const header = new DataView(sqlite.buffer)
  if (!sqliteHeader.every((byte, index) => sqlite[index] === byte) ||
      header.getUint32(60) !== sqliteSchemaVersion || header.getInt32(68) !== expectedApplicationId) {
    throw new Error(`SQLite 格式或数据版本不符 ${entry.name}`)
  }
  await checkDigest(sqlite, entry.md5, entry.sha256, entry.name)
  signal?.throwIfAborted()
  return sqlite
}

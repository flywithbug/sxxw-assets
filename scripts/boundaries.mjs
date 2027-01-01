import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {createReadStream, createWriteStream} from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import {Readable, Writable} from 'node:stream'
import {pipeline} from 'node:stream/promises'
import {fileURLToPath} from 'node:url'
import {parseArgs} from 'node:util'
import {createGzip, createGunzip} from 'node:zlib'

const {values: {check, source, restore}} = parseArgs({options: {
  check: {type: 'boolean', default: false},
  source: {type: 'string'},
  restore: {type: 'string'}
}})
assert.equal([check, source, restore].filter(Boolean).length, 1,
  '请指定 --source <SQLite 目录>、--check 或 --restore <新目录>')

const root = fileURLToPath(new URL('../', import.meta.url))
const site = path.join(root, 'public/timetrails/boundaries')
const archiveDirectory = 'archives'
const maxPartBytes = 24 * 1024 * 1024
const sqliteSchemaVersion = 2
const names = ['CityBoundaries.sqlite', 'CityBoundaries-US.sqlite', 'CityBoundaries-World.sqlite']
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const shaPattern = /^[a-f0-9]{64}$/
const md5Pattern = /^[a-f0-9]{32}$/
const manifestPath = path.join(site, 'manifest.json')
const partName = (name, index) => `${name}.gz.part-${String(index + 1).padStart(2, '0')}`

function measure({sqlite = false, limit = Infinity} = {}) {
  const sha256 = createHash('sha256')
  const md5 = createHash('md5')
  const header = sqlite ? Buffer.alloc(100) : null
  let bytes = 0
  return {
    add(chunk) {
      assert(bytes + chunk.length <= limit, '内容超过清单记录的大小')
      if (header && bytes < header.length) chunk.copy(header, bytes)
      bytes += chunk.length
      sha256.update(chunk)
      md5.update(chunk)
    },
    finish() {
      const result = {bytes, sha256: sha256.digest('hex'), md5: md5.digest('hex')}
      if (!header) return result
      assert(bytes >= header.length && header.subarray(0, 16).equals(Buffer.from('SQLite format 3\0')),
        '无效的 SQLite 文件头')
      assert.equal(header.readUInt32BE(60), sqliteSchemaVersion, '不兼容的 SQLite user_version')
      const applicationId = header.readInt32BE(68)
      assert(applicationId > 0, '无效的 SQLite application_id')
      return {...result, applicationId}
    }
  }
}

function releaseId(databases) {
  const identity = databases.map(({name, compressedSha256}) => [name, compressedSha256])
  return sha(JSON.stringify([maxPartBytes, identity])).slice(0, 24)
}

async function checkSidecars(file) {
  for (const suffix of ['-wal', '-journal']) {
    const stats = await fs.stat(file + suffix).catch(error => {
      if (error.code !== 'ENOENT') throw error
    })
    assert(!stats?.size, '请先完成 SQLite 写入并关闭连接：' + file + suffix)
  }
}

async function pack(file, name, folder) {
  await checkSidecars(file)
  const original = measure({sqlite: true})
  const compressed = measure()
  const parts = []
  const buffer = Buffer.allocUnsafe(maxPartBytes)
  let used = 0

  async function savePart() {
    const contents = buffer.subarray(0, used)
    const nameOnDisk = partName(name, parts.length)
    await fs.writeFile(path.join(folder, nameOnDisk), contents, {flag: 'wx'})
    parts.push({path: nameOnDisk, bytes: used, sha256: sha(contents)})
    used = 0
  }

  await pipeline(createReadStream(file), async function* (input) {
    for await (const chunk of input) {
      original.add(chunk)
      yield chunk
    }
  }, createGzip({level: 6}), async function (input) {
    for await (const chunk of input) {
      compressed.add(chunk)
      let offset = 0
      while (offset < chunk.length) {
        const length = Math.min(maxPartBytes - used, chunk.length - offset)
        chunk.copy(buffer, used, offset, offset + length)
        used += length
        offset += length
        if (used === maxPartBytes) await savePart()
      }
    }
    if (used > 0) await savePart()
  })
  await checkSidecars(file)

  const {bytes, sha256, md5, applicationId} = original.finish()
  const archive = compressed.finish()
  return {applicationId, database: {
    name, bytes, sha256, md5,
    compressedBytes: archive.bytes, compressedSha256: archive.sha256, compressedMd5: archive.md5, parts
  }}
}

async function verify(manifest, locatePart, outputDir) {
  assert.equal(manifest.schemaVersion, 1)
  assert.equal(manifest.sqliteSchemaVersion, sqliteSchemaVersion)
  assert.equal(manifest.compression, 'gzip')
  assert.equal(manifest.maxPartBytes, maxPartBytes)
  assert(Number.isInteger(manifest.applicationId) && manifest.applicationId > 0)
  assert.deepEqual(manifest.databases.map(database => database.name), names)
  const id = releaseId(manifest.databases)

  for (const database of manifest.databases) {
    const {name, bytes, sha256, md5, compressedBytes, compressedSha256, compressedMd5, parts} = database
    assert(Number.isSafeInteger(bytes) && bytes > 0 && shaPattern.test(sha256), name)
    assert(Number.isSafeInteger(compressedBytes) && compressedBytes > 0 && shaPattern.test(compressedSha256), name)
    assert(md5Pattern.test(md5) && md5Pattern.test(compressedMd5), name + ' 缺少有效的 MD5')
    assert.equal(parts.length, Math.ceil(compressedBytes / maxPartBytes), name)

    const compressed = measure({limit: compressedBytes})
    const original = measure({sqlite: true, limit: bytes})
    async function* readParts() {
      for (const [index, part] of parts.entries()) {
        const expectedPath = `${archiveDirectory}/${id}/${partName(name, index)}`
        const expectedBytes = Math.min(maxPartBytes, compressedBytes - index * maxPartBytes)
        assert.equal(part.path, expectedPath)
        assert.equal(part.bytes, expectedBytes, expectedPath)
        const file = locatePart(expectedPath)
        assert.equal((await fs.stat(file)).size, expectedBytes, expectedPath)
        const contents = await fs.readFile(file)
        assert.equal(contents.length, expectedBytes, expectedPath)
        assert.equal(sha(contents), part.sha256, expectedPath)
        compressed.add(contents)
        yield contents
      }
    }

    const output = outputDir
      ? createWriteStream(path.join(outputDir, name), {flags: 'wx'})
      : new Writable({write(_chunk, _encoding, done) { done() }})
    await pipeline(Readable.from(readParts()), createGunzip(), async function* (input) {
      for await (const chunk of input) {
        original.add(chunk)
        yield chunk
      }
    }, output)

    const {md5: actualCompressedMd5, ...archive} = compressed.finish()
    const {md5: actualMd5, ...sqlite} = original.finish()
    assert.equal(actualCompressedMd5, compressedMd5, name + ' 合并分片的 MD5 不一致')
    assert.equal(actualMd5, md5, name + ' 解压后 SQLite 的 MD5 不一致')
    assert.deepEqual(archive, {bytes: compressedBytes, sha256: compressedSha256}, name)
    assert.deepEqual(sqlite, {bytes, sha256, applicationId: manifest.applicationId}, name)
  }
}

async function requireNewDirectory(directory) {
  const existing = await fs.lstat(directory).catch(error => {
    if (error.code !== 'ENOENT') throw error
  })
  assert(!existing, '还原目录已存在：' + directory)
}

async function restoreDatabases(manifest, directory) {
  const output = path.resolve(directory)
  await requireNewDirectory(output)
  const stage = await fs.mkdtemp(path.join(path.dirname(output), '.boundaries-restore-'))
  try {
    await verify(manifest, part => path.join(site, part), stage)
    await requireNewDirectory(output)
    await fs.rename(stage, output)
  } finally {
    await fs.rm(stage, {recursive: true, force: true})
  }
  console.log('已还原并校验', output)
}

async function publish() {
  const stage = await fs.mkdtemp(path.join(root, '.boundaries-'))
  try {
    const stagedParts = path.join(stage, 'parts')
    await fs.mkdir(stagedParts)
    const databases = []
    let applicationId
    for (const name of names) {
      const packed = await pack(path.join(source, name), name, stagedParts)
      applicationId ??= packed.applicationId
      assert.equal(packed.applicationId, applicationId, '三个 SQLite 文件必须来自同一批次')
      databases.push(packed.database)
    }

    const id = releaseId(databases)
    for (const database of databases) {
      for (const part of database.parts) part.path = `${archiveDirectory}/${id}/${part.path}`
    }
    const manifest = {schemaVersion: 1, applicationId, sqliteSchemaVersion, compression: 'gzip', maxPartBytes, databases}
    await verify(manifest, part => path.join(stagedParts, path.basename(part)))

    const publishedParts = path.join(site, archiveDirectory)
    await fs.mkdir(publishedParts, {recursive: true})
    try {
      await fs.rename(stagedParts, path.join(publishedParts, id))
    } catch (error) {
      if (!['EEXIST', 'ENOTEMPTY'].includes(error.code)) throw error
      // Release paths are immutable. A repeat build can only reuse identical files.
      await verify(manifest, part => path.join(site, part))
    }

    const stagedManifest = path.join(stage, 'manifest.json')
    await fs.writeFile(stagedManifest, JSON.stringify(manifest, null, 2) + '\n')
    await fs.rename(stagedManifest, manifestPath)
    return manifest
  } finally {
    await fs.rm(stage, {recursive: true, force: true})
  }
}

const manifest = source ? await publish() : JSON.parse(await fs.readFile(manifestPath, 'utf8'))
if (check) await verify(manifest, part => path.join(site, part))
if (restore) await restoreDatabases(manifest, restore)
for (const database of manifest.databases) {
  console.log(database.name, database.bytes, '字节，gzip', database.compressedBytes, '字节，', database.parts.length, '片，MD5', database.md5)
}

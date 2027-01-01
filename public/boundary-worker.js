import initializeSQLite from './vendor/sqlite-wasm/sqlite3.mjs'
import {loadBoundaryDatabase} from './boundary-client.js'
import {queryBoundaryCity, queryBoundaryFeatures} from './boundary-geometry.js?v=city-scope'

let database
let sqlite

function visibleFeatures(viewport, options) {
  const {west, south, east, north} = viewport
  if (east - west < 30 || options.limit < 6) return queryBoundaryFeatures(database, viewport, options)

  const features = new Map()
  let truncated = false
  const columns = 3, rows = 2
  const limit = Math.floor(options.limit / (columns * rows))
  const width = (east - west) / columns, height = (north - south) / rows
  for (let column = 0; column < columns; column++) {
    for (let row = 0; row < rows; row++) {
      const x = west + column * width, y = south + row * height
      const result = queryBoundaryFeatures(database, {
        west: x, east: x + width, south: y, north: y + height
      }, {...options, limit, pointBudget: 23000})
      truncated ||= result.truncated
      for (const feature of result.features) features.set(feature.key, feature)
    }
  }
  const area = ({bbox: [x, y, right, top]}) => (right - x) * (top - y)
  return {features: [...features.values()].sort((left, right) => area(right) - area(left)), truncated}
}

self.onmessage = async ({data}) => {
  const {type, requestId} = data
  try {
    if (type === 'query' || type === 'city') {
      if (!database) throw new Error('请先加载边界库')
      const result = type === 'city'
        ? queryBoundaryCity(database, data.atlasID, {scope: data.scope})
        : visibleFeatures(data.viewport, data.options)
      self.postMessage({type: type === 'city' ? 'city-features' : 'features', requestId, ...result})
      return
    }

    if (type !== 'load' && type !== 'assemble') return
    const bytes = await loadBoundaryDatabase(data.manifestURL, data.entry, data.applicationId, {
      onProgress(progress) {
        self.postMessage({type: 'progress', requestId, progress})
      }
    })

    if (type === 'assemble') {
      self.postMessage({type: 'assembled', requestId, bytes}, [bytes.buffer])
      return
    }

    sqlite ??= await initializeSQLite()
    database?.close()
    database = new sqlite.oo1.DB()
    const {capi, wasm} = sqlite
    const address = wasm.allocFromTypedArray(bytes)
    database.checkRc(capi.sqlite3_deserialize(
      database.pointer, 'main', address, bytes.byteLength, bytes.byteLength,
      capi.SQLITE_DESERIALIZE_READONLY | capi.SQLITE_DESERIALIZE_FREEONCLOSE
    ))
    self.postMessage({type: 'loaded', requestId})
  } catch (error) {
    self.postMessage({type: 'error', requestId, message: error.message})
  }
}

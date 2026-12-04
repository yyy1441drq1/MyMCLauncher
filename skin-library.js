const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash, generateKeyPairSync, randomInt, randomUUID, sign } = require('node:crypto')
const { createServer } = require('node:http')
const { atomicWrite, checked, httpsUrl, json } = require('./files')

const littleSkin = 'https://littleskin.cn'
const sourcePageSize = 20
const galleryPageSize = 48
const randomWindow = galleryPageSize * 2
const littleSkinQueries = new Map()
// Starting point for the public catalogue only. The API always confirms the actual last page.
let browseCountHint = 13982
const elySkin = 'https://skinsystem.ely.by'
const maxBytes = 1024 * 1024
const pngHeader = Buffer.from('89504e470d0a1a0a', 'hex')
const toData = (bytes) => 'data:image/png;base64,' + bytes.toString('base64')
const skinModel = (value) => value === 'slim' ? 'slim' : 'classic'

function mojangSkinUrl(value) {
  if (typeof value !== 'string') return ''
  const text = value.trim().replace(/^http:/i, 'https:')
  return /^https:\/\/textures\.minecraft\.net\/texture\/[a-z0-9]+$/i.test(text) ? text : ''
}

function pngDimensions(bytes) {
  if (bytes.length <= 33 || bytes.length > maxBytes || !bytes.subarray(0, 8).equals(pngHeader) ||
      bytes.readUInt32BE(8) !== 13 || bytes.toString('ascii', 12, 16) !== 'IHDR') {
    throw Error('请选择不超过 1 MB 的 64×64 或 64×32 PNG 皮肤')
  }
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
}

function skinSize(bytes) {
  const { width, height } = pngDimensions(bytes)
  if (width !== 64 || (height !== 64 && height !== 32)) throw Error('皮肤尺寸应为 64×64 或 64×32')
  return height
}

async function boundedPng(response) {
  const reader = response.body?.getReader()
  if (!reader) throw Error('皮肤站没有返回图片')
  const chunks = []
  let length = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      length += value.length
      if (length > maxBytes) throw Error('皮肤文件不能超过 1 MB')
      chunks.push(value)
    }
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  return Buffer.concat(chunks, length)
}

function littleSkinQuery(keyword) {
  const term = String(keyword ?? '').trim().slice(0, 80)
  const now = Date.now()
  let query = littleSkinQueries.get(term)
  if (!query || (!query.pending && query.expires <= now)) {
    query = { term, total: null, pending: null, pages: new Map(), random: new Map() }
  }
  query.expires = now + 5 * 60 * 1000
  littleSkinQueries.delete(term)
  littleSkinQueries.set(term, query)
  if (littleSkinQueries.size > 8) littleSkinQueries.delete(littleSkinQueries.keys().next().value)
  return query
}

function littleSkinPage(query, page, sort = 'time') {
  const key = sort + ':' + page
  if (!query.pages.has(key)) {
    const params = new URLSearchParams({ filter: 'skin', keyword: query.term, sort, page: String(page) })
    const loading = json(littleSkin + '/skinlib/list?' + params, {
      timeout: 12000, headers: { Accept: 'application/json' },
    }).then((result) => {
      if (!Array.isArray(result?.data) || result.data.length > sourcePageSize ||
          (result.per_page !== undefined && Number(result.per_page) !== sourcePageSize)) {
        throw Error('LittleSkin 返回了无法识别的分页数据')
      }
      if (!result.next_page_url && (result.data.length || page === 1)) {
        query.total = (page - 1) * sourcePageSize + result.data.length
        if (!query.term && query.total) browseCountHint = page
      }
      return result
    }).catch((error) => {
      if (query.pages.get(key) === loading) query.pages.delete(key)
      throw error
    })
    query.pages.set(key, loading)
    if (query.pages.size > 96) query.pages.delete(query.pages.keys().next().value)
  }
  return query.pages.get(key)
}

async function discoverLittleSkinTotal(query) {
  const first = await littleSkinPage(query, 1)
  if (!first.next_page_url) return
  let lower = 1
  const guess = query.term ? 32 : browseCountHint
  let upper = guess
  let step = query.term ? 96 : 4
  while (query.total === null) {
    const result = await littleSkinPage(query, upper)
    if (!result.data.length) break
    lower = upper
    upper += step
    step *= 4
    if (!Number.isSafeInteger(upper * sourcePageSize)) throw Error('LittleSkin 页码超出范围')
  }
  if (!query.term && lower === 1 && query.total === null) {
    for (let distance = 4; upper > 1 && query.total === null; distance *= 4) {
      const probe = Math.max(1, guess - distance)
      const result = await littleSkinPage(query, probe)
      if (result.data.length) { lower = probe; break }
      upper = probe
    }
  }
  // Empty pages bound the search. A non-empty page without a next link gives the exact total.
  while (query.total === null && upper - lower > 1) {
    const span = upper - lower
    const probes = Array.from({ length: Math.min(3, span - 1) }, (_, index) =>
      lower + Math.floor(span * (index + 1) / Math.min(4, span)))
    const results = await Promise.all(probes.map((page) => littleSkinPage(query, page)))
    for (let index = 0; index < probes.length; index++) {
      if (results[index].data.length) lower = probes[index]
      else { upper = probes[index]; break }
    }
  }
  if (query.total === null) throw Error('LittleSkin 的结果已变化，请重新查询总页数')
}

function littleSkinTotalPages(query) {
  return query.total === null ? null : Math.ceil(query.total / galleryPageSize)
}

async function countLittleSkinPages(query) {
  if (query.total === null) {
    query.pending ??= discoverLittleSkinTotal(query).finally(() => { query.pending = null })
    await query.pending
  }
  return littleSkinTotalPages(query)
}

const littleSkinPageCount = (keyword) => countLittleSkinPages(littleSkinQuery(keyword))

async function littleSkinRows(query, start, count, sort) {
  const first = Math.floor(start / sourcePageSize) + 1
  const last = Math.ceil((start + count) / sourcePageSize)
  const pages = await Promise.all(Array.from({ length: last - first + 1 }, (_, index) =>
    littleSkinPage(query, first + index, sort)))
  const offset = start % sourcePageSize
  const rows = pages.flatMap(({ data }) => data)
  return {
    rows: rows.slice(offset, offset + count),
    next: pages.at(-1).next_page_url != null || rows.length > offset + count,
  }
}

async function littleSkinSearch(keyword, page, order = 'latest') {
  const requested = Number(page)
  if (!['latest', 'favorites', 'random'].includes(order)) throw Error('未知的皮肤排序方式')
  const query = littleSkinQuery(keyword)
  let current = Number.isSafeInteger(requested * randomWindow) ? Math.max(1, Math.trunc(requested)) : 1
  if (query.total !== null) current = Math.min(current, Math.max(1, littleSkinTotalPages(query)))
  const start = (current - 1) * galleryPageSize
  let result
  if (order === 'random') {
    const windowStart = Math.floor(start / randomWindow) * randomWindow
    if (!query.random.has(windowStart)) {
      const loading = littleSkinRows(query, windowStart, randomWindow, 'time').then((result) => {
        for (let index = result.rows.length - 1; index > 0; index--) {
          const other = randomInt(index + 1)
          const row = result.rows[index]
          result.rows[index] = result.rows[other]
          result.rows[other] = row
        }
        return result
      }).catch((error) => {
        if (query.random.get(windowStart) === loading) query.random.delete(windowStart)
        throw error
      })
      query.random.set(windowStart, loading)
      if (query.random.size > 16) query.random.delete(query.random.keys().next().value)
    }
    const { rows, next } = await query.random.get(windowStart)
    const offset = start - windowStart
    result = { rows: rows.slice(offset, offset + galleryPageSize), next: next || rows.length > offset + galleryPageSize }
  } else {
    result = await littleSkinRows(query, start, galleryPageSize, order === 'favorites' ? 'likes' : 'time')
  }
  if (!result.rows.length && current > 1) {
    const last = Math.max(1, await countLittleSkinPages(query))
    if (last < current) return littleSkinSearch(keyword, last, order)
    throw Error('LittleSkin 的结果已变化，请重新搜索')
  }
  const items = result.rows.flatMap(({ tid, public: visible, type, hd, name, nickname }) => {
    if (!Number.isSafeInteger(tid) || tid < 1 || !visible || !/^(steve|alex|skin)$/i.test(type)) return []
    return [{
      id: String(tid), source: 'little', name: String(name || 'LittleSkin 皮肤'), creator: String(nickname || ''),
      model: type.toLowerCase() === 'alex' ? 'slim' : 'classic', thumb: littleSkin + '/preview/' + tid, hd: !!hd,
    }]
  })
  return { items, next: result.next, page: current, totalPages: littleSkinTotalPages(query) }
}

function makeSkinLibrary(root, nativeImage) {
  const folder = path.join(root, 'skins')
  const cache = new Map()
  const pngPath = (id) => {
    if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) throw Error('皮肤编号无效')
    return path.join(folder, id + '.png')
  }
  function compositeFaceThumb(image) {
    const base = image.crop({ x: 8, y: 8, width: 8, height: 8 })
    if (typeof base.toBitmap !== 'function' || typeof nativeImage.createFromBitmap !== 'function') {
      return base.toDataURL()
    }
    const hat = image.crop({ x: 40, y: 8, width: 8, height: 8 })
    const dst = Buffer.from(base.toBitmap())
    const src = hat.toBitmap()
    if (dst.length !== 256 || src.length !== 256) return base.toDataURL()
    // Composite outer hat layer (40,8) onto base face (8,8) in Electron premultiplied BGRA format
    for (let i = 0; i < 256; i += 4) {
      const sa = src[i + 3]
      if (sa === 0) continue
      if (sa === 255) {
        dst[i] = src[i]
        dst[i + 1] = src[i + 1]
        dst[i + 2] = src[i + 2]
        dst[i + 3] = 255
      } else {
        const inv = 255 - sa
        dst[i] = Math.min(255, src[i] + Math.round((dst[i] * inv) / 255))
        dst[i + 1] = Math.min(255, src[i + 1] + Math.round((dst[i + 1] * inv) / 255))
        dst[i + 2] = Math.min(255, src[i + 2] + Math.round((dst[i + 2] * inv) / 255))
        dst[i + 3] = Math.min(255, sa + Math.round((dst[i + 3] * inv) / 255))
      }
    }
    return nativeImage.createFromBitmap(dst, { width: 8, height: 8 }).toDataURL()
  }
  function read(bytes) {
    const height = skinSize(bytes)
    const image = nativeImage.createFromBuffer(bytes)
    if (image.isEmpty()) throw Error('无法读取 PNG 皮肤')
    return { bytes, height, png: toData(bytes), thumb: compositeFaceThumb(image) }
  }
  async function readFile(file) {
    if (typeof file !== 'string' || !path.isAbsolute(file) || path.extname(file).toLowerCase() !== '.png') {
      throw Error('请选择本地 PNG 皮肤文件')
    }
    const handle = await fs.open(file, 'r')
    try {
      if (!(await handle.stat()).isFile()) throw Error('请选择 PNG 文件')
      const buffer = Buffer.alloc(maxBytes + 1)
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
      return read(buffer.subarray(0, bytesRead))
    } finally {
      await handle.close()
    }
  }
  async function remote(input) {
    const source = input.source
    const key = source === 'link' || source === 'microsoft' ? input.url : input.id
    const cacheKey = JSON.stringify([source, key])
    if (cache.has(cacheKey)) return cache.get(cacheKey)
    const loading = (async () => {
      let url
      let name
      let model
      if (source === 'little' && /^[1-9]\d{0,11}$/.test(key)) {
        url = littleSkin + '/raw/' + key
        name = input.name || 'LittleSkin #' + key
        model = input.model
      } else if (source === 'ely' && /^[a-z0-9_-]{1,32}$/i.test(key)) {
        const response = await checked(elySkin + '/textures/' + encodeURIComponent(key), { timeout: 12000 })
        const data = response.status === 204 ? null : await response.json()
        if (!data?.SKIN?.url) throw Error('Ely.by 没找到这个玩家的皮肤')
        const texture = new URL(data.SKIN.url)
        if (!['ely.by', 'skinsystem.ely.by', 'textures.minecraft.net'].includes(texture.hostname)) {
          throw Error('Ely.by 返回了未知的图片来源')
        }
        texture.protocol = 'https:'
        url = texture.href
        name = key
        model = data.SKIN.metadata?.model
      } else if (source === 'microsoft') {
        const target = mojangSkinUrl(key)
        if (!target) throw Error('正版皮肤地址无效')
        url = target
        name = input.name || '正版皮肤'
        model = input.model
      } else if (source === 'link' && typeof key === 'string' && key.length <= 2048) {
        const target = httpsUrl(key)
        url = target.href
        name = path.posix.basename(target.pathname).replace(/\.png$/i, '') || '链接导入'
      } else throw Error('请选择有效的皮肤或输入玩家名')
      const response = await checked(url, { timeout: 12000, redirect: source === 'link' ? 'follow' : 'error' })
      let bytes = await boundedPng(response)
      if (source === 'little') {
        const { width, height } = pngDimensions(bytes)
        if (width > 64 && width <= 2048 && width % 64 === 0 && (height === width || height === width / 2)) {
          const image = nativeImage.createFromBuffer(bytes)
          if (image.isEmpty()) throw Error('无法读取 PNG 皮肤')
          bytes = image.resize({ width: 64 }).toPNG()
        }
      }
      const texture = read(bytes)
      return { ...texture, name, model: texture.height === 32 ? 'classic' : skinModel(model) }
    })()
    cache.set(cacheKey, loading)
    if (cache.size > 24) cache.delete(cache.keys().next().value)
    try { return await loading } catch (error) {
      if (cache.get(cacheKey) === loading) cache.delete(cacheKey)
      if (error.status === 404) throw Error('没有找到该皮肤，请核对玩家名或图片地址')
      throw error
    }
  }
  async function save(texture, details) {
    const { bytes, thumb, height } = texture
    const id = createHash('sha256').update(bytes).digest('hex')
    await atomicWrite(pngPath(id), bytes)
    const name = String(details.name || texture.name || '导入的皮肤').trim().slice(0, 100) || '导入的皮肤'
    return { id, name, thumb, thumbVersion: 2, height, source: details.source,
      model: height === 32 ? 'classic' : skinModel(details.model || texture.model) }
  }
  return { readFile, readBytes: read, remote, save, readLocal: async (id) => read(await fs.readFile(pngPath(id))) }
}

async function serveOfflineSkin(profile, texture, model) {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const id = profile.id.replaceAll('-', '').toLowerCase()
  const prefix = '/' + randomUUID()
  const texturePath = '/textures/' + createHash('sha256').update(texture.bytes).digest('hex')
  let origin
  const jsonResponse = (res, body) => {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify(body))
  }
  const service = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    const route = url.pathname.slice(prefix.length)
    if ((url.pathname === prefix || url.pathname.startsWith(prefix + '/')) && req.method === 'GET') {
      if (route === '' || route === '/') {
        return jsonResponse(res, { meta: { serverName: 'MC Launcher', implementationName: 'MC Launcher' },
          skinDomains: ['127.0.0.1'], signaturePublickey: publicKey.export({ format: 'pem', type: 'spki' }) })
      }
      if (route === '/sessionserver/session/minecraft/profile/' + id) {
        const skin = { url: origin + texturePath, ...(model === 'slim' && { metadata: { model } }) }
        const value = Buffer.from(JSON.stringify({
          timestamp: Date.now(), profileId: id, profileName: profile.name, textures: { SKIN: skin },
        })).toString('base64')
        return jsonResponse(res, { id, name: profile.name,
          properties: [{ name: 'textures', value, signature: sign('RSA-SHA1', Buffer.from(value), privateKey).toString('base64') }] })
      }
      if (route === texturePath) {
        res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': texture.bytes.length })
        return res.end(texture.bytes)
      }
    }
    res.writeHead(404).end()
  })
  await new Promise((resolve, reject) => {
    service.once('error', reject)
    service.listen(0, '127.0.0.1', resolve)
  })
  origin = 'http://127.0.0.1:' + service.address().port + prefix
  return { server: origin, close: () => service.close() }
}

module.exports = { makeSkinLibrary, littleSkinSearch, littleSkinPageCount, serveOfflineSkin, skinSize, skinModel, mojangSkinUrl }

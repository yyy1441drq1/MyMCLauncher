const fs = require('node:fs/promises')
const { createHash } = require('node:crypto')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const yauzl = require('yauzl')
const { atomicWrite, httpsUrl, request } = require('./files')
const { forgeCdn, modrinthFileSources } = require('./resource-api')

const iconLimit = 512 * 1024
const coverLimit = 5 * 1024 * 1024
const remoteIconLimit = 4 * 1024 * 1024
const iconFreshness = 7 * 24 * 60 * 60 * 1000
const metadataLimit = 128 * 1024
const pclCover = 'PCL/Logo.png'
const coverNames = ['icon.png', pclCover, 'pack.png', 'cover.png', 'instance.png']
const modManifests = ['fabric.mod.json', 'quilt.mod.json', 'META-INF/neoforge.mods.toml',
  'META-INF/mods.toml', 'mcmod.info']
const modrinthGallery = /^https:\/\/cdn\.modrinth\.com\/data\/[^/]+\/images\//

function rasterUrl(buffer) {
  if (!buffer) return ''
  const header = buffer.toString('hex', 0, 8)
  const type = header === '89504e470d0a1a0a' ? 'png'
    : header.startsWith('ffd8ff') ? 'jpeg'
    : ['GIF87a', 'GIF89a'].includes(buffer.toString('ascii', 0, 6)) ? 'gif'
    : buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP' ? 'webp' : ''
  return type ? `data:image/${type};base64,${buffer.toString('base64')}` : ''
}

function iconSources(url) {
  if (url.startsWith('https://launchercontent.mojang.com/v2/images/')) return [url]
  if (/^https:\/\/cdn\.modrinth\.com\/data\//.test(url)) return modrinthFileSources(url, false)
  if (forgeCdn.test(url)) {
    const { hostname, pathname, search } = httpsUrl(url)
    const suffix = pathname + search
    const fallback = hostname === 'mediafilez.forgecdn.net' ? 'media.forgecdn.net' : 'mediafilez.forgecdn.net'
    return [url, ...(pathname.startsWith('/avatars/') ? ['https://' + fallback + suffix] : []),
      'https://mod.mcimirror.top' + suffix]
  }
  return []
}

async function fetchIcon(value, signal, limit) {
  for (let redirects = 0; redirects <= 3; redirects++) {
    const url = httpsUrl(value)
    if (!iconSources(url.href).length && url.hostname !== 'mod.mcimirror.top') throw Error('图标来源无效')
    const options = { signal, timeout: 6500, redirect: 'manual' }
    let response
    for (let attempt = 0; ; attempt++) {
      try {
        response = await request(url, options)
        break
      } catch (error) {
        if (attempt >= 2 || !modrinthGallery.test(url.href) || error.code !== 'DOWNLOAD_CONNECTION') throw error
        await delay(200 * (attempt + 1), undefined, { signal })
      }
    }
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel()
      const location = response.headers.get('location')
      if (!location) break
      value = new URL(location, url)
      continue
    }
    if (!response.ok || Number(response.headers.get('content-length')) > limit) {
      await response.body?.cancel()
      break
    }
    const chunks = []
    let bytes = 0
    for await (const chunk of response.body) {
      bytes += chunk.byteLength
      if (bytes > limit) throw Error('图标过大')
      chunks.push(chunk)
    }
    const buffer = Buffer.concat(chunks)
    const image = rasterUrl(buffer)
    if (image) return { buffer, image }
    break
  }
  throw Error('无法读取图标')
}

function projectIconCache(folder) {
  const pending = new Map()
  let saved = 0
  const cacheFile = (key) => path.join(folder, createHash('sha256').update(key).digest('hex'))

  async function readCached(file, limit) {
    const stat = await fs.stat(file).catch(() => null)
    if (!stat?.isFile() || stat.size > limit) return
    const buffer = await fs.readFile(file).catch(() => null)
    const image = rasterUrl(buffer)
    if (image) return { buffer, image, fresh: Date.now() - stat.mtimeMs < iconFreshness }
  }
  async function trim() {
    const files = await fs.readdir(folder, { withFileTypes: true })
    if (files.length <= 1000) return
    const candidates = files.filter((entry) => entry.isFile() && /^[0-9a-f]{64}$/.test(entry.name))
    const icons = await Promise.all(candidates.map(async ({ name }) => {
      const file = path.join(folder, name)
      return { file, time: (await fs.stat(file).catch(() => null))?.mtimeMs || 0 }
    }))
    icons.sort((a, b) => b.time - a.time)
    await Promise.all(icons.slice(900).map(({ file }) => fs.rm(file, { force: true })))
  }
  function refresh(file, findSources, limit) {
    let work = pending.get(file)
    if (work) return work
    const controller = new AbortController()
    work = Promise.resolve().then(findSources).then((urls) => {
      // Installed Mods supply one promise per platform so an available icon can start immediately.
      const incremental = urls.some((url) => typeof url !== 'string')
      const groups = incremental ? urls : [urls]
      return Promise.any(groups.map(async (group) => {
        const sources = [...new Set(await group)]
        controller.signal.throwIfAborted()
        if (incremental) {
          for (const url of sources) {
            if (!iconSources(url).length) continue
            const cached = await readCached(cacheFile(httpsUrl(url).href), limit)
            if (cached) return cached
          }
        }
        const candidates = [...new Set(sources.flatMap(iconSources))]
        return Promise.any(candidates.map(async (url, index) => {
          if (index) await delay((incremental ? 120 : 450) * index, undefined, { signal: controller.signal })
          return fetchIcon(url, controller.signal, limit)
        }))
      }))
    }).finally(() => controller.abort()).then(async ({ buffer, image }) => {
      await atomicWrite(file, buffer).catch(() => {})
      if (++saved % 32 === 0) void trim().catch(() => {})
      return image
    }, () => '').finally(() => pending.delete(file))
    pending.set(file, work)
    return work
  }
  const load = async (value, findCoverUrls) => {
    if (typeof value !== 'string' || value.length > 2048 || !findCoverUrls && !iconSources(value).length) return ''
    const key = findCoverUrls ? 'cover:' + value : httpsUrl(value).href
    const findSources = findCoverUrls || (() => [key])
    const limit = findCoverUrls || modrinthGallery.test(key) ? coverLimit : remoteIconLimit
    const file = cacheFile(key)
    const cached = await readCached(file, limit)
    if (cached) {
      if (!cached.fresh) void refresh(file, findSources, limit)
      return cached.image
    }
    return refresh(file, findSources, limit)
  }
  load.cachedCover = async (value) => {
    const cached = await readCached(cacheFile('cover:' + value), coverLimit)
    return cached?.fresh ? cached.image : ''
  }
  load.gallery = async (primary, alternates) => {
    if (typeof primary !== 'string' || primary.length > 2048 || !modrinthGallery.test(primary)) return ''
    const directory = primary.match(modrinthGallery)[0]
    const sources = [...new Set([primary, ...alternates.slice(0, 2).filter((url) =>
      typeof url === 'string' && url.length <= 2048 && url.startsWith(directory))])]
    if (sources.length === 1) return load(primary)
    const cached = await readCached(cacheFile(primary), coverLimit)
    return cached?.image || load(primary, () => sources)
  }
  return load
}

function iconPaths(value) {
  if (typeof value === 'string') return [value]
  if (!value || typeof value !== 'object') return []
  return Object.keys(value).filter((size) => /^\d+$/.test(size))
    .sort((a, b) => Math.abs(a - 64) - Math.abs(b - 64)).map((size) => value[size])
}

function declaredIcons(name, buffer) {
  if (!buffer) return []
  const text = buffer.toString('utf8').replace(/^\uFEFF/, '')
  if (name.endsWith('.toml')) {
    return Array.from(text.matchAll(/^\s*logoFile\s*=\s*(["'])([^"'\r\n]+)\1/gm), (match) => match[2])
  }
  try {
    const metadata = JSON.parse(text)
    if (name === 'fabric.mod.json') return iconPaths(metadata?.icon)
    if (name === 'quilt.mod.json') return iconPaths(metadata?.quilt_loader?.metadata?.icon)
    const mods = Array.isArray(metadata) ? metadata : metadata?.modList
    return Array.isArray(mods) ? mods.flatMap((mod) => iconPaths(mod?.logoFile)) : iconPaths(metadata?.logoFile)
  } catch {
    return []
  }
}

async function readZipEntry(zip, entry, limit) {
  if (!entry || entry.uncompressedSize > limit) return null
  try {
    const chunks = []
    for await (const chunk of await zip.openReadStreamPromise(entry)) chunks.push(chunk)
    return Buffer.concat(chunks)
  } catch {
    return null
  }
}

function tomlModFields(body) {
  const fields = new Map()
  const pattern = /^[ \t]*(modId|displayName|version|description)[ \t]*=[ \t]*(?:"""([\s\S]*?)"""|'''([\s\S]*?)'''|"((?:\\.|[^"\r\n])*)"|'([^'\r\n]*)')/gm
  for (const [, key, multiline, multilineLiteral, basic, literal] of body.matchAll(pattern)) {
    let value = multiline ?? multilineLiteral ?? literal
    if (basic !== undefined) {
      try { value = JSON.parse('"' + basic + '"') } catch { value = basic }
    }
    fields.set(key, value)
  }
  return {
    id: fields.get('modId'), title: fields.get('displayName'), version: fields.get('version'),
    description: fields.get('description'),
  }
}

async function readModMetadata(file) {
  const zip = await yauzl.openPromise(file, { autoClose: false, strictFileNames: true }).catch(() => null)
  if (!zip) return []
  const mods = new Map()
  const textValue = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : ''
  const add = (entry, loader) => {
    const id = textValue(entry?.id, 128).toLowerCase()
    if (!/^[\w.-]+$/.test(id)) return
    const version = textValue(entry.version, 80)
    const data = { id, loader, title: textValue(entry.title, 120),
      version: version.includes('${') ? '' : version, description: textValue(entry.description, 700) }
    const existing = mods.get(id)
    if (!existing || (!existing.title && data.title)) mods.set(id, data)
  }
  try {
    for await (const entry of zip.eachEntry()) {
      const name = entry.fileName
      if (!modManifests.includes(name)) continue
      const text = (await readZipEntry(zip, entry, metadataLimit))?.toString('utf8').replace(/^\uFEFF/, '')
      if (!text) continue
      if (name.endsWith('.toml')) {
        const modBlocks = text.split(/^[ \t]*\[\[[ \t]*mods[ \t]*\]\][ \t]*(?:#.*)?$/m).slice(1)
        const loader = name.includes('neoforge') ? 'NeoForge' : 'Forge'
        for (const block of modBlocks) add(tomlModFields(block.split(/^\s*\[/m)[0]), loader)
        continue
      }
      let data
      try { data = JSON.parse(text) } catch { continue }
      if (name === 'fabric.mod.json') {
        add({ id: data?.id, title: data?.name, version: data?.version, description: data?.description }, 'Fabric')
      } else if (name === 'quilt.mod.json') {
        const row = data?.quilt_loader
        add({ id: row?.id, title: row?.metadata?.name, version: row?.version, description: row?.metadata?.description }, 'Quilt')
      } else {
        for (const row of (Array.isArray(data) ? data : Array.isArray(data?.modList) ? data.modList : [data])) {
          add({ id: row?.modid, title: row?.name, version: row?.version, description: row?.description }, 'Forge')
        }
      }
    }
  } catch {
    return []
  } finally {
    zip.close()
  }
  return [...mods.values()]
}

async function modIds(file) {
  return (await readModMetadata(file)).map(({ id }) => id)
}

async function archiveArtwork(file, type) {
  const zip = await yauzl.openPromise(file, { autoClose: false, strictFileNames: true }).catch(() => null)
  if (!zip) return ''
  try {
    const entries = new Map()
    const limit = type === 'modpack' ? coverLimit : iconLimit
    for await (const entry of zip.eachEntry()) {
      if (entry.uncompressedSize <= limit && /\.(?:png|jpe?g|webp|gif|json|toml|info)$/i.test(entry.fileName)) {
        entries.set(entry.fileName, entry)
      }
    }
    let candidates
    if (type === 'mod') {
      candidates = []
      for (const manifest of modManifests) {
        candidates.push(...declaredIcons(manifest, await readZipEntry(zip, entries.get(manifest), metadataLimit)))
      }
      candidates.push('logo.png', 'icon.png', 'mod_logo.png')
    } else if (type === 'modpack') {
      candidates = [...coverNames, 'client-overrides/' + pclCover, 'overrides/' + pclCover]
    } else {
      candidates = ['pack.png', ...[...entries.keys()].filter((name) => /^[^/]+\/pack\.png$/i.test(name))]
    }
    for (const name of new Set(candidates)) {
      if (typeof name !== 'string') continue
      const entry = entries.get(name.replace(/^\.?\//, ''))
      const image = rasterUrl(await readZipEntry(zip, entry, limit))
      if (image) return image
    }
  } catch {
    // A malformed archive can still be managed from the file list.
  } finally {
    zip.close()
  }
  return ''
}

async function instanceArtwork(folder) {
  for (const name of coverNames) {
    const file = path.join(folder, name)
    const stat = await fs.lstat(file).catch(() => null)
    if (!stat?.isFile() || stat.size > coverLimit) continue
    const image = rasterUrl(await fs.readFile(file).catch(() => null))
    if (image) return image
  }
  return ''
}

module.exports = { archiveArtwork, instanceArtwork, modIds, readModMetadata, projectIconCache }

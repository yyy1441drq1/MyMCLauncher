const { setTimeout: delay } = require('node:timers/promises')
const { json } = require('./files')

const mirror = 'https://mod.mcimirror.top'
const curseLoaders = { forge: 1, liteloader: 3, fabric: 4, quilt: 5, neoforge: 6 }
const curseLoaderNames = Object.keys(curseLoaders)
const forgeCdn = /^https:\/\/(?:media|mediafilez|edge)\.forgecdn\.net\//

async function modrinthJson(route, valid, { preferMirror = false, ...request } = {}) {
  const controller = new AbortController()
  const signal = request.signal ? AbortSignal.any([controller.signal, request.signal]) : controller.signal
  const options = { timeout: 10000, ...request, signal }
  const read = async (base) => {
    const data = await json(base + route, options)
    if (!valid(data)) throw Error('Modrinth 返回了无效的数据')
    return data
  }
  const official = 'https://api.modrinth.com/v2'
  const backupBase = mirror + '/modrinth/v2'
  const primary = read(preferMirror ? backupBase : official)
  const wait = delay(preferMirror ? 250 : 1000, undefined, { signal })
  const backup = Promise.race([wait, primary.then(() => wait, () => undefined)]).then(() => {
    signal.throwIfAborted()
    return read(preferMirror ? official : backupBase)
  })
  try {
    return await Promise.any([primary, backup])
  } catch (error) {
    throw Error('Modrinth 官方接口和镜像均未能返回数据，请重试', { cause: error })
  } finally {
    controller.abort()
  }
}

async function curseForgeJson(route, valid, signal, { preferMirror = false, ...request } = {}) {
  const key = process.env.CURSEFORGE_API_KEY
  const read = async (base, credentials) => {
    const data = await json(base + route, { ...request, signal, timeout: 10000, redirect: 'error',
      headers: { ...request.headers, ...credentials } })
    if (!valid(data)) throw Error('CurseForge 返回了无效的数据')
    return data
  }
  const primary = key ? ['https://api.curseforge.com/v1', { 'x-api-key': key }] : null
  const fallback = [mirror + '/curseforge/v1']
  const sources = primary ? (preferMirror ? [fallback, primary] : [primary, fallback]) : [fallback]
  let failure
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await delay(250 * 2 ** (attempt - 1), undefined, { signal })
    let transient = false
    for (const source of sources) {
      try {
        return await read(...source)
      } catch (error) {
        signal?.throwIfAborted()
        failure = error
        transient ||= error.status == null || error.status === 429 || error.status >= 500
      }
    }
    if (!transient) break
  }
  throw failure
}

function modrinthFileSources(url, preferMirror) {
  if (!/^https:\/\/cdn\.modrinth\.com\/data\//.test(url)) return [url]
  const fallback = mirror + url.slice('https://cdn.modrinth.com'.length)
  return preferMirror ? [fallback, url] : [url, fallback]
}

function curseId(value) {
  const id = String(value)
  if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))) throw Error('CurseForge 项目或文件 ID 无效')
  return id
}

function curseDownload(file) {
  const sha1 = file.hashes?.find(({ algo }) => algo === 1)?.value
  if (!forgeCdn.test(file.downloadUrl) || !/^[0-9a-f]{40}$/i.test(sha1)) return null
  const url = new URL(file.downloadUrl)
  // Mirror only file URLs that CurseForge itself made available to this client.
  const suffix = url.pathname + url.search
  const downloads = url.pathname.startsWith('/files/') ? [...new Set([
    mirror + suffix, 'https://mediafilez.forgecdn.net' + suffix, 'https://edge.forgecdn.net' + suffix, url.href,
  ])] : [url.href]
  return { url: url.href, downloads, filename: file.fileName, size: file.fileLength, hashes: { sha1 } }
}

function cursePackCdnSources(file, name) {
  if (file.downloadUrl || file.isAvailable !== true || !Number.isSafeInteger(file.fileLength) || file.fileLength < 1) return []
  const id = Number(curseId(file.id))
  const relative = `/files/${Math.floor(id / 1000)}/${id % 1000}/${encodeURIComponent(name)}`
  return ['https://mediafilez.forgecdn.net', 'https://edge.forgecdn.net', mirror].map((host) => host + relative)
}

async function curseFileRecord(project, file, signal) {
  const id = curseId(project)
  const fileId = curseId(file)
  const { data } = await curseForgeJson(`/mods/${id}/files/${fileId}`,
    (result) => String(result?.data?.modId) === id && String(result.data.id) === fileId, signal)
  return data
}

module.exports = { modrinthJson, modrinthFileSources, curseForgeJson, curseFileRecord, curseDownload, cursePackCdnSources, curseId,
  curseLoaders, curseLoaderNames, forgeCdn }

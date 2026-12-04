const { createReadStream } = require('node:fs')
const { createHash } = require('node:crypto')
const { archiveArtwork } = require('./artwork')
const { modrinthJson, curseForgeJson, forgeCdn } = require('./resource-api')

const jsonHeaders = { 'Content-Type': 'application/json' }
const batchSize = 48
const multiplier = 0x5bd1e995
const whitespace = (byte) => byte === 9 || byte === 10 || byte === 13 || byte === 32

async function modFileSignatures(file) {
  // CurseForge's MurmurHash2 seeds the hash with the normalized file length.
  const sha1 = createHash('sha1')
  let length = 0
  for await (const chunk of createReadStream(file)) {
    sha1.update(chunk)
    for (const byte of chunk) if (!whitespace(byte)) length++
  }

  let hash = 1 ^ length
  let word = 0
  let shift = 0
  for await (const chunk of createReadStream(file)) {
    for (const byte of chunk) {
      if (whitespace(byte)) continue
      word |= byte << shift
      shift += 8
      if (shift === 32) {
        const mixed = Math.imul(word, multiplier)
        hash = Math.imul(hash, multiplier) ^ Math.imul(mixed ^ (mixed >>> 24), multiplier)
        word = 0
        shift = 0
      }
    }
  }
  if (shift) hash = Math.imul(hash ^ word, multiplier)
  hash = Math.imul(hash ^ (hash >>> 13), multiplier)
  return { sha1: sha1.digest('hex'), fingerprint: (hash ^ (hash >>> 15)) >>> 0 }
}

async function modrinthIcons(rows, signal) {
  const hashes = [...new Set(rows.map(({ sha1 }) => sha1))]
  const versions = await modrinthJson('/version_files',
    (data) => data && typeof data === 'object' && !Array.isArray(data), {
      method: 'POST', headers: jsonHeaders, body: JSON.stringify({ hashes, algorithm: 'sha1' }), signal, preferMirror: true,
    })
  const pairs = rows.map((row) => {
    const version = versions[row.sha1]
    const id = version?.project_id
    const match = Array.isArray(version?.files) && version.files.some((file) =>
      typeof file?.hashes?.sha1 === 'string' && file.hashes.sha1.toLowerCase() === row.sha1)
    return [row, match && /^[a-z0-9]{8}$/i.test(id) ? id : null]
  }).filter(([, id]) => id)
  if (!pairs.length) return []
  const ids = [...new Set(pairs.map(([, id]) => id))]
  const projects = await modrinthJson('/projects?ids=' + encodeURIComponent(JSON.stringify(ids)), Array.isArray,
    { signal, preferMirror: true })
  const icons = new Map(projects.filter((item) => /^https:\/\/cdn\.modrinth\.com\/data\//.test(item?.icon_url))
    .map((item) => [item.id, item.icon_url]))
  return pairs.map(([row, id]) => [row, icons.has(id) ? [icons.get(id)] : []])
}

async function curseForgeIcons(rows, signal) {
  const fingerprints = [...new Set(rows.map(({ fingerprint }) => fingerprint))]
  const { data } = await curseForgeJson('/fingerprints/432',
    (result) => Array.isArray(result?.data?.exactMatches), signal, {
      method: 'POST', headers: jsonHeaders, body: JSON.stringify({ fingerprints }), preferMirror: true,
    })
  const matches = new Map()
  for (const match of data.exactMatches) {
    const file = match?.file
    const id = file?.modId ?? match?.id
    const fingerprint = file?.fileFingerprint
    if (!Number.isSafeInteger(id) || id <= 0 || !Number.isSafeInteger(fingerprint)) continue
    if (!matches.has(fingerprint)) matches.set(fingerprint, [])
    matches.get(fingerprint).push({ id, file })
  }
  const pairs = rows.flatMap((row) => (matches.get(row.fingerprint) || []).filter(({ file }) => {
    const sha1 = Array.isArray(file.hashes) && file.hashes.find((hash) => hash?.algo === 1)?.value
    return sha1 ? typeof sha1 === 'string' && sha1.toLowerCase() === row.sha1 : file.fileLength === row.size
  }).slice(0, 1).map(({ id }) => [row, id]))
  if (!pairs.length) return []
  const modIds = [...new Set(pairs.map(([, id]) => id))]
  const projects = await curseForgeJson('/mods', (result) => Array.isArray(result?.data), signal, {
    method: 'POST', headers: jsonHeaders, body: JSON.stringify({ modIds }), preferMirror: true,
  })
  const icons = new Map(projects.data.filter((item) => item && item.isAvailable !== false).map((item) => [
    item.id, [item.logo?.thumbnailUrl, item.logo?.url].filter((url) => forgeCdn.test(url)),
  ]))
  return pairs.map(([row, id]) => [row, icons.get(id) || []])
}

function modProjectArtwork(projectIcon) {
  const waiting = []
  let scheduled = false
  let batches = 0

  async function lookupBatch(batch) {
    const rows = []
    // Bound concurrent reads when a large list scrolls into view.
    for (let start = 0; start < batch.length; start += 4) {
      await Promise.all(batch.slice(start, start + 4).map(async (row) => {
        try { rows.push({ ...row, ...await modFileSignatures(row.file) }) }
        catch { row.sources.forEach((source) => source.resolve([])) }
      }))
    }
    if (!rows.length) return
    const signal = AbortSignal.timeout(9000)
    await Promise.all([modrinthIcons(rows, signal), curseForgeIcons(rows, signal)].map(async (lookup, index) => {
      const results = new Map(await lookup.catch(() => []))
      for (const row of rows) row.sources[index].resolve(results.get(row) || [])
    }))
  }

  function schedule() {
    if (scheduled || batches >= 2 || !waiting.length) return
    scheduled = true
    setTimeout(() => {
      scheduled = false
      batches++
      const batch = waiting.splice(0, batchSize)
      const finish = () => {
        for (const row of batch) row.sources.forEach((source) => source.resolve([]))
        batches--
        schedule()
      }
      void lookupBatch(batch).then(finish, finish)
      schedule()
    }, 55)
  }

  return async (file, { size, mtimeMs }) => {
    const key = 'local-mod:' + JSON.stringify([file.replace(/\.disabled$/i, ''), size, mtimeMs])
    const cached = await projectIcon.cachedCover(key)
    if (cached) return cached
    const local = await archiveArtwork(file, 'mod')
    if (local) return local
    return projectIcon(key, () => {
      const sources = [Promise.withResolvers(), Promise.withResolvers()]
      waiting.push({ file, size, sources })
      schedule()
      return sources.map((source) => source.promise)
    })
  }
}

module.exports = { modProjectArtwork, modFileSignatures }

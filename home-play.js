const fs = require('node:fs/promises')
const path = require('node:path')
const { gunzipSync } = require('node:zlib')
const nbt = require('nbtify')
const { filename, readJson } = require('./files')

async function worldFile(directory, folder) {
  const world = path.join(directory, 'saves', filename(folder))
  const stat = await fs.lstat(world).catch(() => null)
  if (!stat?.isDirectory()) return null
  const file = path.join(world, 'level.dat')
  const level = await fs.lstat(file).catch(() => null)
  return level?.isFile() ? { file, time: level.mtimeMs } : null
}

async function worldName(file, fallback) {
  try {
    const input = await fs.readFile(file)
    if (input.length > 2 * 1024 * 1024) return fallback
    const bytes = input[0] === 0x1f && input[1] === 0x8b
      ? gunzipSync(input, { maxOutputLength: 4 * 1024 * 1024 }) : input
    const { data } = await nbt.read(bytes, { endian: 'big', compression: null, rootName: true, bedrockLevel: false })
    return typeof data.Data?.LevelName === 'string' && data.Data.LevelName.trim() ? data.Data.LevelName.slice(0, 150) : fallback
  } catch {
    return fallback
  }
}

async function latestWorld(directory, after = 0) {
  const children = await fs.readdir(path.join(directory, 'saves'), { withFileTypes: true }).catch(() => [])
  let latest
  for (const child of children) {
    if (!child.isDirectory()) continue
    const level = await worldFile(directory, child.name).catch(() => null)
    if (level && level.time >= after && (!latest || level.time > latest.time)) {
      latest = { ...level, target: child.name }
    }
  }
  if (!latest) return null
  return {
    kind: 'world', target: latest.target, time: latest.time,
    title: await worldName(latest.file, latest.target),
  }
}

async function instanceWorlds(directory) {
  const saves = path.join(directory, 'saves')
  if (!(await fs.lstat(saves).catch(() => null))?.isDirectory()) return []
  const entries = await fs.readdir(saves, { withFileTypes: true })
  const worlds = await Promise.all(entries.filter((entry) => entry.isDirectory()).map(async ({ name: id }) => {
    const level = await worldFile(directory, id).catch(() => null)
    return level ? { id, time: level.time, name: await worldName(level.file, id) } : null
  }))
  return worlds.filter(Boolean).sort((a, b) => b.time - a.time).map(({ id, name }) => ({ id, name }))
}

async function recentDestination(log, directory, normalizeAddress) {
  const stat = await fs.lstat(log).catch(() => null)
  if (!stat?.isFile() || stat.size > 16 * 1024) return null
  const data = await readJson(log).catch(() => null)
  const record = Array.isArray(data) ? data.at(-1) : data
  if (typeof record?.id !== 'string' || !record.id || typeof record.name !== 'string') return null
  const time = Date.parse(record.lastPlayedTime) || stat.mtimeMs
  if (record.type === 'singleplayer' && await worldFile(directory, record.id).catch(() => null)) {
    return { kind: 'world', target: record.id, title: record.name.slice(0, 150) || record.id, time }
  }
  if (record.type === 'multiplayer') {
    try {
      const target = normalizeAddress(record.id).address
      return { kind: 'server', target, title: record.name.slice(0, 150) || target, time }
    } catch { return null }
  }
  return null
}

module.exports = { worldFile, latestWorld, recentDestination, instanceWorlds }

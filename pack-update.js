const fs = require('node:fs/promises')
const path = require('node:path')
const { inside, hashFile } = require('./files')
const { modIds } = require('./artwork')
const { overrideKey: key } = require('./pack-plan')

const mod = (name) => /^mods\/[^/]+\.jar(?:\.disabled)?$/i.test(name)
const disabled = (name) => /\.disabled$/i.test(name)
const alternate = (name) => disabled(name) ? name.slice(0, -9) : name + '.disabled'
const ownValue = (object, name) => object && Object.hasOwn(object, name) ? object[name] : undefined

async function instanceFiles(root, checkpoint) {
  const files = new Map()
  async function walk(relative = '') {
    for (const entry of await fs.readdir(relative ? inside(root, relative) : root, { withFileTypes: true })) {
      const name = relative ? relative + '/' + entry.name : entry.name
      await checkpoint()
      const stat = await fs.lstat(inside(root, name))
      if (stat.isDirectory()) {
        files.set(key(name), { name, directory: true })
        await walk(name)
      } else if (stat.isFile()) files.set(key(name), { name, size: stat.size })
      else throw Error('实例含有链接或非常规文件，请先移除它或安装为新实例')
    }
  }
  await walk()
  return files
}

function unique(rows, identify) {
  const result = new Map()
  for (const row of rows) {
    const id = identify(row)
    if (id) result.set(id, result.has(id) ? null : row)
  }
  return result
}

async function planUpdate(current, source, oldPack, newPack, checkpoint, repair) {
  const files = await instanceFiles(current, checkpoint)
  const hashes = new Map()
  const digest = (file) => {
    if (!file) return Promise.resolve(null)
    if (file.directory) return Promise.resolve('directory')
    if (!hashes.has(file.name)) hashes.set(file.name, hashFile(inside(current, file.name), 'sha256'))
    return hashes.get(file.name)
  }
  const rows = (pack) => Object.entries(pack?.managed || {}).map(([name, hash]) => ({
    name, hash, owner: ownValue(pack.owners, name),
  }))
  const before = rows(oldPack)
  const after = rows(newPack)
  const expected = new Set(before.map(({ name }) => key(name)))
  const claimed = new Set()
  for (const row of before) {
    const saved = ownValue(oldPack?.locations, row.name)
    row.local = (saved && files.get(key(saved))) || files.get(key(row.name)) || null
    if (row.local) claimed.add(key(row.local.name))
  }
  for (const row of before) {
    if (row.local || !mod(row.name)) continue
    const other = key(alternate(row.name))
    if (expected.has(other) || claimed.has(other)) continue
    row.local = files.get(other) || null
    if (row.local) claimed.add(other)
  }
  const missingMods = before.filter((row) => mod(row.name) && !row.local)
  if (missingMods.length) {
    const unclaimed = [...files.values()].filter((file) => mod(file.name) && !file.directory &&
      !expected.has(key(file.name)) && !claimed.has(key(file.name)))
    for (const file of unclaimed) {
      await checkpoint()
      file.hash = await digest(file)
    }
    const byHash = unique(unclaimed, (file) => file.hash)
    for (const row of missingMods) {
      const file = byHash.get(row.hash)
      if (!file || claimed.has(key(file.name))) continue
      row.local = file
      claimed.add(key(file.name))
    }
  }
  for (const row of before) {
    await checkpoint()
    row.actual = await digest(row.local)
  }

  const used = new Set()
  const pairs = new Map()
  const byName = new Map(before.map((row) => [key(row.name), row]))
  const link = (next, old) => {
    if (!old || used.has(old) || pairs.has(next)) return
    pairs.set(next, old)
    used.add(old)
  }
  const pairBy = (identity) => {
    const old = unique(before.filter((row) => !used.has(row)), identity)
    const next = unique(after.filter((row) => !pairs.has(row)), identity)
    for (const [id, row] of next) if (row) link(row, old.get(id))
  }
  pairBy((row) => mod(row.name) && row.owner)
  for (const row of after) link(row, byName.get(key(row.name)))
  pairBy((row) => mod(row.name) && row.hash)

  const unmatchedOld = before.filter((row) => !used.has(row) && mod(row.name) && row.local && !row.local.directory)
  const unmatchedNew = after.filter((row) => !pairs.has(row) && mod(row.name))
  if (unmatchedOld.length && unmatchedNew.length) {
    for (const [list, root] of [[unmatchedOld, current], [unmatchedNew, source]]) {
      for (const row of list) {
        await checkpoint()
        row.modId = (await modIds(inside(root, row.local?.name || row.name))).sort().join('/')
      }
    }
    pairBy((row) => row.modId)
  }

  const actions = []
  async function compare(old, next) {
    await checkpoint()
    let destination = next?.name || old.name
    if (next && old?.local && mod(destination) && disabled(old.local.name) && !disabled(destination)) {
      destination += '.disabled'
    }
    const atDestination = files.get(key(destination))
    const local = old ? old.local : atDestination
    const actual = old ? old.actual : await digest(local)
    const previous = old?.hash ?? null
    const revised = next?.hash ?? null
    const samePath = local && key(local.name) === key(destination)
    const occupied = atDestination && !samePath
    let action
    if ((!repair && revised === previous) || (actual === revised && !occupied)) action = 'keep'
    else if (actual !== previous || occupied || atDestination?.directory) action = 'conflict'
    else action = revised === null ? 'remove' : old ? 'replace' : 'add'
    if (!next && !local) return
    actions.push({ name: next?.name || old.name, destination, local: local?.name, actual, previous, revised,
      occupied: occupied ? await digest(atDestination) : null, action })
  }
  for (const next of after) await compare(pairs.get(next), next)
  const destinations = new Set(actions.map((row) => key(row.destination)))
  for (const old of before) {
    if (!used.has(old) && !destinations.has(key(old.local?.name || old.name))) await compare(old, null)
  }
  return { actions, files }
}

function selectChanges(actions, useNew) {
  const locations = Object.create(null)
  const removals = new Set()
  const copies = []
  for (const row of actions) {
    if (row.action === 'keep' || (row.action === 'conflict' && !useNew.has(row.name))) {
      if (row.revised && row.local && row.local !== row.name) locations[row.name] = row.local
      continue
    }
    if (row.actual === 'directory' || row.occupied === 'directory') {
      throw Error('目标文件位置有目录：' + row.destination)
    }
    if (row.local) removals.add(key(row.local))
    if (row.revised) {
      removals.add(key(row.destination))
      copies.push(row)
      if (row.destination !== row.name) locations[row.name] = row.destination
    }
  }
  return { locations, removals, copies }
}

module.exports = { planUpdate, selectChanges, instanceFiles }


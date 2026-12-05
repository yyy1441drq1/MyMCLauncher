const fs = require('node:fs/promises')
const path = require('node:path')
const { filename, hashFile, httpsUrl, inside, openZip, zipJson } = require('./files')
const { loaders, safeId } = require('./game')
const { curseForgeJson, curseFileRecord, curseDownload, cursePackCdnSources } = require('./resource-api')

const packLoaders = { 'fabric-loader': 'fabric', forge: 'forge', neoforge: 'neoforge', 'quilt-loader': 'quilt' }
const privateFiles = /^(?:saves\/|screenshots\/|backups?\/|options(?:of|shaders)?\.txt$|servers\.dat(?:_old)?$|realms_persistence\.json$)/i
const runtimeFiles = /^(?:versions|libraries|assets|runtime|natives|logs|crash-reports|webcache|\.fabric)\//i
const overrideKey = (relative) => process.platform === 'win32' ? relative.toLowerCase() : relative

function packLoader(entries) {
  if (entries.length > 1 || entries.some(([id]) => !Object.hasOwn(packLoaders, id))) {
    throw Error('此包使用了不支持的加载器组合')
  }
  const [key, loaderVersion] = entries[0] || []
  return { loader: packLoaders[key] || 'vanilla', loaderVersion }
}

function loaderKey(id) {
  return ({ fabric: 'fabric-loader', quilt: 'quilt-loader' })[id] || id
}

function manifestLoader(id) {
  const match = /^(forge|neoforge|fabric|quilt)(?:-loader)?-(.+)$/i.exec(id)
  if (!match) throw Error(`不支持的加载器：${id}`)
  return [loaderKey(match[1].toLowerCase()), match[2]]
}

function profileLoader(profile, base) {
  const parts = (profile?.libraries || []).map((lib) => lib?.name?.split(':')).find((parts) =>
    parts?.length >= 3 && Object.hasOwn(packLoaders, parts[1]))
  if (!parts) return packLoader([])
  const [group, artifact, version] = parts
  const loaderVersion = artifact === 'forge' && group !== 'net.neoforged' && base && version.startsWith(base + '-')
    ? version.slice(base.length + 1) : version
  return packLoader([[group === 'net.neoforged' ? 'neoforge' : artifact, loaderVersion]])
}

async function inspectPack(file, fallbackName) {
  const zip = await openZip(file)
  const paths = new Set()
  try {
    let count = 0
    for await (const entry of zip.eachEntry()) {
      if (++count > 100000) throw Error('归档中的文件数量过多')
      if (!entry.fileName.endsWith('/')) {
        if (paths.has(entry.fileName)) throw Error('整合包包含重复的文件路径')
        paths.add(entry.fileName)
      }
    }
  } finally {
    zip.close()
  }
  const find = (marker) => {
    if (paths.has(marker)) return marker
    const nested = [...paths].filter((name) => name.split('/').length === 2 && name.endsWith('/' + marker))
    if (nested.length > 1) throw Error('压缩包中包含多个整合包清单，请分别导入')
    return nested[0]
  }
  const planFor = (format, spec, release, prefixes, files) => {
    const plan = makePlan(format, spec, release, prefixes, files, fallbackName)
    const overrides = new Map()
    for (const prefix of prefixes) {
      for (const entry of paths) {
        const relative = entry.startsWith(prefix) ? entry.slice(prefix.length) : ''
        if (!relative || runtimeFiles.test(relative) || (format === 'hmcl' && relative === 'pack.json')) continue
        overrides.set(overrideKey(relative), { entry, relative })
      }
    }
    return { ...plan, overrides }
  }
  const archives = [
    ['launcher', 'mc-launcher.json'], ['modrinth', 'modrinth.index.json'],
    ['curseforge', 'manifest.json'], ['hmcl', 'modpack.json'],
  ]
  for (const [format, marker] of archives) {
    const fileName = find(marker)
    if (!fileName) continue
    const data = await zipJson(file, fileName)
    const base = fileName.slice(0, -marker.length)
    if (format === 'launcher') {
      if (data?.format !== 1 || !data.instance) throw Error('实例压缩包版本有误')
      return planFor(format, data.instance, data.instance.release, [base + 'overrides/'], [])
    }
    if (format === 'modrinth') {
      if (data?.game !== 'minecraft' || data.formatVersion !== 1 || !Array.isArray(data.files)) throw Error('Modrinth 整合包清单无效')
      const deps = data.dependencies || {}
      const spec = { name: data.name, version: deps.minecraft,
        ...packLoader(Object.entries(deps).filter(([key]) => key !== 'minecraft')) }
      return planFor(format, spec, data.versionId, [base + 'overrides/', base + 'client-overrides/'], data.files)
    }
    if (format === 'curseforge') {
      if (data?.manifestType !== 'minecraftModpack' || data.manifestVersion !== 1 || !Array.isArray(data.files)) continue
      const declared = data.minecraft?.modLoaders || []
      const primary = declared.filter((item) => item.primary)
      const spec = { name: data.name, version: data.minecraft?.version,
        ...packLoader((primary.length ? primary : declared).map((item) => manifestLoader(item.id))) }
      const overrides = data.overrides || 'overrides'
      inside('root', overrides)
      return planFor(format, spec, data.version, [base + overrides + '/'], data.files)
    }
    const gamePath = base + 'minecraft/pack.json'
    const profile = paths.has(gamePath) ? await zipJson(file, gamePath) : null
    const gameVersion = data?.gameVersion || profile?.jar?.id || profile?.inheritsFrom
    if (!gameVersion) throw Error('HMCL 整合包缺少 Minecraft 版本')
    const deps = (data?.addons || []).filter((item) => item.id !== 'game' && item.id !== 'minecraft')
      .map((item) => [loaderKey(item.id), item.version])
    const spec = { name: data?.name, version: gameVersion, ...deps.length ? packLoader(deps) : profileLoader(profile, gameVersion) }
    return planFor(format, spec, data.version, [base + 'minecraft/'], [])
  }
  const versions = [...paths].filter((entry) => /^(?:[^/]+\/){0,2}versions\/([^/]+)\/\1\.json$/.test(entry))
  const profiles = await Promise.all(versions.slice(0, 16).map((entry) => zipJson(file, entry)))
  const parentIds = new Set(profiles.map((profile) => profile?.inheritsFrom).filter(Boolean))
  const leaves = profiles.map((profile, index) => ({ profile, index })).filter(({ profile }) => profile?.id && !parentIds.has(profile.id))
  if (versions.length <= 16 && leaves.length === 1) {
    const { profile, index } = leaves[0]
    const root = versions[index].slice(0, versions[index].lastIndexOf('versions/'))
    const base = profile.inheritsFrom || profile.id
    return planFor('manual', { version: base, ...profileLoader(profile, base) }, '', [root], [])
  }
  throw Error(versions.length ? '手工归档包含多个游戏实例，请分别压缩导入' : '未识别到整合包清单或可导入的游戏目录')
}

function makePlan(format, spec, release, prefixes, files, fallbackName) {
  safeId(spec.version)
  spec.loader ||= 'vanilla'
  if (!loaders.includes(spec.loader) || spec.loader === 'optifine') throw Error('整合包使用了无法独立安装的加载器')
  if (spec.loaderVersion) safeId(spec.loaderVersion)
  if (files.length > 8000) throw Error('整合包文件数量过多')
  const name = String(spec.name || '').trim() || fallbackName
  return {
    format, spec: { name: name.slice(0, 60), version: spec.version, loader: spec.loader,
      loaderVersion: spec.loaderVersion, memory: spec.memory },
    release: String(release || '').slice(0, 150), prefixes, files,
  }
}

async function cursePackFiles(items, signal) {
  const ids = [...new Set(items.map(({ fileID }) => fileID).filter((id) => Number.isSafeInteger(id) && id > 0))]
  const records = new Map()
  for (let offset = 0; offset < ids.length; offset += 100) {
    const fileIds = ids.slice(offset, offset + 100)
    try {
      const { data } = await curseForgeJson('/mods/files', (result) => Array.isArray(result?.data), signal, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fileIds }),
      })
      for (const file of data) records.set(file.id, file)
    } catch (error) {
      signal.throwIfAborted()
      // Some endpoints do not offer batch lookups. Missing files are resolved individually.
      break
    }
  }
  return records
}

async function curseFile(item, signal, records) {
  if (!Number.isSafeInteger(item.projectID) || item.projectID < 1 ||
      !Number.isSafeInteger(item.fileID) || item.fileID < 1) throw Error('CurseForge 文件 ID 无效')
  const cached = records?.get(item.fileID)
  const data = cached?.modId === item.projectID ? cached : await curseFileRecord(item.projectID, item.fileID, signal)
  const contents = new Set(Array.isArray(data.modules) ? data.modules.map((module) => module.name) : [])
  const directory = /\.jar$/i.test(data.fileName) || contents.has('META-INF') || contents.has('mcmod.info')
    ? 'mods/' : contents.has('pack.mcmeta') ? 'resourcepacks/' : contents.has('shaders') ? 'shaderpacks/' : 'mods/'
  const file = curseDownload(data)
  if (!file) {
    const hash = data.hashes?.find(({ algo }) => algo === 1)?.value
    if (!/^[0-9a-f]{40}$/i.test(hash)) throw Error(`CurseForge 未提供文件校验值：${data.fileName || item.fileID}`)
    const name = filename(data.fileName)
    return { path: directory + name, downloads: cursePackCdnSources(data, name), hash, algorithm: 'sha1', fileSize: data.fileLength,
      manual: { name, hash: hash.toLowerCase(), size: data.fileLength, projectID: item.projectID, fileID: item.fileID } }
  }
  return { path: directory + filename(file.filename), downloads: file.downloads,
    hash: file.hashes.sha1, algorithm: 'sha1', fileSize: file.size }
}

async function packFiles(target, checkpoint, folder = '') {
  const files = Object.create(null)
  for (const item of await fs.readdir(folder ? inside(target, folder) : target, { withFileTypes: true })) {
    const relative = folder ? folder + '/' + item.name : item.name
    if (item.isDirectory()) {
      if (!privateFiles.test(relative + '/') && !runtimeFiles.test(relative + '/')) Object.assign(files, await packFiles(target, checkpoint, relative))
    } else if (item.isFile() && !privateFiles.test(relative)) {
      await checkpoint()
      files[relative] = await hashFile(inside(target, relative), 'sha256')
    }
  }
  return files
}

module.exports = { inspectPack, curseFile, cursePackFiles, privateFiles, runtimeFiles, overrideKey, packFiles, profileLoader }

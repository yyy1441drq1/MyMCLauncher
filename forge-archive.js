const fs = require('node:fs/promises')
const { randomUUID } = require('node:crypto')
const { isDeepStrictEqual } = require('node:util')
const { LibraryInfo } = require('@xmcl/core')
const { atomicWrite, hashFile, inside, openZip, readJson, unpack, zipJson, filename } = require('./files')

async function installForgeArchive(file, folder, minecraft, artifact, checkpoint) {
  const profile = await zipJson(file, 'install_profile.json')
  if (!profile) return
  const legacy = profile.versionInfo && profile.install
  if (!legacy && (!Array.isArray(profile.processors) || profile.processors.length || typeof profile.json !== 'string')) return
  const version = legacy ? profile.versionInfo : await zipJson(file, profile.json.replace(/^\//, ''))
  if (!version?.id || !Array.isArray(version.libraries)) return

  const coordinate = `net.minecraftforge:forge:${artifact}`
  const relative = `net/minecraftforge/forge/${artifact}/forge-${artifact}.jar`
  const library = version.libraries.find((item) => item.name === coordinate)
  if (!library || (legacy && (profile.install.path !== coordinate || typeof profile.install.filePath !== 'string'))) return
  const base = version.inheritsFrom || profile.minecraft || profile.install?.minecraft
  if (base !== minecraft || (profile.minecraft && profile.minecraft !== minecraft)) throw Error('Forge 安装包与 Minecraft 版本不匹配')
  if (!/^[a-z0-9_.+\-]{1,100}$/i.test(version.id) || version.id === minecraft) throw Error('Forge 版本标识无效')
  filename(version.id)

  const entry = legacy ? profile.install.filePath : 'maven/' + relative
  if (!legacy) {
    const installer = await openZip(file)
    try {
      for await (const candidate of installer.eachEntry()) {
        if (candidate.fileName.startsWith('maven/') && !candidate.fileName.endsWith('/') && candidate.fileName !== entry) return
      }
    } finally {
      installer.close()
    }
  }
  const output = folder.getLibraryByPath(relative)
  const temporary = output + '.' + randomUUID() + '.part'
  const digest = library.downloads?.artifact?.sha1
  const size = library.downloads?.artifact?.size
  try {
    await unpack(file, (name) => name === entry ? temporary : null, checkpoint)
    const result = await fs.stat(temporary).catch(() => null)
    if (!result || (size > 0 && result.size !== size) ||
        (digest && await hashFile(temporary, 'sha1') !== digest.toLowerCase())) throw Error('Forge 内置主文件校验失败')
    ;(await openZip(temporary)).close()
    await checkpoint()
    await fs.rename(temporary, output)
    await atomicWrite(folder.getVersionJson(version.id), JSON.stringify({ ...version, inheritsFrom: minecraft }))
    return version.id
  } finally {
    await fs.rm(temporary, { force: true })
  }
}

async function cachedNeoForge(folder, minecraft, loader, runtimeRoots) {
  if (!runtimeRoots?.length || minecraft === '1.20.1') return
  try {
    const id = 'neoforge-' + loader
    const file = inside(folder.libraries, 'net/neoforged/neoforge/' + loader + '/' + id + '-installer.jar')
    const plan = await zipJson(file, 'install_profile.json')
    if (plan?.minecraft !== minecraft || plan.version !== id || plan.json !== '/version.json') return
    const profile = await zipJson(file, 'version.json')
    if (profile?.id !== id || profile.inheritsFrom !== minecraft ||
        !isDeepStrictEqual(profile, await readJson(folder.getVersionJson(id)))) return
    if (plan.data?.PATCHED?.client !== '[net.neoforged:neoforge:' + loader + ':client]') return
    const outputs = ['PATCHED', 'MC_EXTRA'].map((key) => {
      const maven = /^\[([^/\\[\]@]+)\]$/.exec(plan.data?.[key]?.client)?.[1]
      return maven && LibraryInfo.resolve(maven).path
    })
    if (outputs.some((relative) => !relative?.endsWith('.jar'))) return
    const expected = await Promise.all(outputs.map(async (relative) => {
      const artifact = inside(folder.libraries, relative)
      ;(await openZip(artifact)).close()
      return hashFile(artifact, 'sha256')
    }))
    for (const runtime of runtimeRoots) {
      const installed = await Promise.all(outputs.map((relative) =>
        hashFile(inside(runtime, 'libraries/' + relative), 'sha256').catch(() => '')))
      if (installed.every((hash, index) => hash === expected[index])) return id
    }
  } catch {
    // An incomplete or different installation must run the full installer.
  }
}

module.exports = { installForgeArchive, cachedNeoForge }

const fs = require('node:fs/promises')
const { createWriteStream } = require('node:fs')
const { spawn, execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { randomUUID } = require('node:crypto')
const path = require('node:path')
const os = require('node:os')
const { Version, MinecraftFolder, launch, DEFAULT_EXTRA_JVM_ARGS } = require('@xmcl/core')
const { installer, withInstallerSignal } = require('./installer-download')
const { version: launcherVersion } = require('./package.json')
const { exists, json, checked, request, readJson, atomicWrite, download, filename, inside, openZip, hashFile } = require('./files')
const { setTimeout: sleep } = require('node:timers/promises')
const { describe } = require('./jobs')
const { retryableDownload } = require('./download-engine')
const { installForgeArchive, cachedNeoForge } = require('./forge-archive')
const { launchMemory, launchResolution, priorityValues } = require('./launch-settings')
const { worldFile, latestWorld, recentDestination } = require('./home-play')

const runFile = promisify(execFile)
const manifestUrl = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json'
const mirrorHost = 'https://bmclapi2.bangbang93.com'
const forgeMaven = 'https://maven.minecraftforge.net'
const forgeLegacyMaven = 'https://files.minecraftforge.net/maven'
const neoMaven = 'https://maven.neoforged.net/releases/net/neoforged'
const loaders = ['vanilla', 'fabric', 'forge', 'neoforge', 'optifine', 'quilt']
const windows = process.platform === 'win32'
const singleStream = { computeRanges: () => [] }

async function settleTogether(work, fail) {
  const results = await Promise.allSettled(work.map((task) => task.catch((error) => {
    fail?.(error)
    throw error
  })))
  const failed = results.find((result) => result.status === 'rejected')
  if (failed) throw failed.reason
  return results.map((result) => result.value)
}

async function firstJson(urls, valid, signal) {
  const sources = [...new Set(urls)]
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted()
    const controller = new AbortController()
    const active = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
    const read = async (url, index) => {
      if (index) await sleep(index * 400, undefined, { signal: active })
      const data = await json(url, { signal: active, timeout: 8000 + attempt * 2000 })
      if (!valid(data)) throw Error(`${new URL(url).hostname} 返回的清单格式异常`)
      return data
    }
    try {
      return await Promise.any(sources.map(read))
    } catch (error) {
      signal?.throwIfAborted()
      const transient = error.errors.some((entry) => entry.status == null || entry.status === 429 || entry.status >= 500)
      if (attempt === 2 || !transient) throw error
    } finally {
      controller.abort()
    }
    await sleep(500 * 2 ** attempt, undefined, { signal })
  }
}

function javaInstaller(job, label, create) {
  return job.task(label, async (signal, start) => {
    const processes = new Set()
    const spawnJava = (command, args, options) => {
      signal.throwIfAborted()
      const child = spawn(command, args, { ...options, windowsHide: true })
      const stop = () => child.kill('SIGKILL')
      const closed = new Promise((resolve) => child.once('close', () => {
        signal.removeEventListener('abort', stop)
        processes.delete(closed)
        resolve()
      }))
      processes.add(closed)
      signal.addEventListener('abort', stop, { once: true })
      return child
    }
    const fetch = (url, options = {}) => request(url, { ...options,
      signal: AbortSignal.any([signal, ...(options.signal ? [options.signal] : [])]) })
    try {
      return await withInstallerSignal(signal, () => start(create({ spawn: spawnJava, signal, fetch })))
    } finally {
      await Promise.all(processes)
    }
  })
}

async function useCachedArtifact({ hash, size, target, candidates = [] }, signal) {
  if (!/^[a-f0-9]{40}$/i.test(hash || '')) return false
  for (const file of [target, ...new Set(candidates)]) {
    signal.throwIfAborted()
    const stat = await fs.stat(file).catch(() => null)
    if (!stat?.isFile() || (size > 0 && stat.size !== size)) continue
    if (file === target) {
      if (await hashFile(file, 'sha1') === hash.toLowerCase()) return true
      continue
    }
    const temporary = target + '.reuse-' + randomUUID()
    try {
      await fs.mkdir(path.dirname(target), { recursive: true })
      await fs.copyFile(file, temporary)
      if (await hashFile(temporary, 'sha1') !== hash.toLowerCase()) continue
      signal.throwIfAborted()
      await fs.rename(temporary, target)
      return true
    } catch (error) {
      signal.throwIfAborted()
      if (error.code !== 'ENOENT' && error.code !== 'EACCES' && error.code !== 'EPERM') throw error
    } finally {
      await fs.rm(temporary, { force: true })
    }
  }
  return false
}

async function downloadArtifact(artifact, signal, onProgress) {
  if (await useCachedArtifact(artifact, signal)) return
  if (!artifact.hash && await exists(artifact.target)) {
    if (!artifact.zip) return
    const current = await openZip(artifact.target).catch(() => null)
    if (current) { current.close(); return }
  }
  try {
    await download(artifact.urls, artifact.target, {
      algorithm: 'sha1', hash: artifact.hash || undefined, size: artifact.size || undefined, signal, onProgress,
      verifyFile: artifact.zip && !artifact.hash ? async (file) => (await openZip(file)).close() : undefined,
    })
  } catch (error) {
    signal.throwIfAborted()
    throw Error(`${path.basename(artifact.target)}：${describe(error)}`, { cause: error })
  }
}

async function batch(job, label, items, threads) {
  const entries = [...new Map(items.map((item) => [item.target.toLowerCase(), item])).values()]
  for (const item of entries) {
    if (!item.relative) continue
    item.candidates = [...new Set([...item.candidates, ...(job.reuseRuntimes || []).map((root) => inside(root, item.relative))])]
  }
  await downloadBatch(job, label, entries, job.threads || threads, downloadArtifact)
}

async function pendingArtifacts(items) {
  const missing = []
  let kept = 0
  for (const item of items) {
    if (await exists(item.target)) kept += 1
    else missing.push(item)
  }
  return { missing, kept }
}

async function downloadBatch(job, label, entries, threads, load) {
  if (!entries.length) return
  const done = new Set()
  await job.transfer(label, async (signal, meter) => {
    const sizes = entries.map((file) => file.size > 0 ? file.size : 0)
    const total = sizes.every(Boolean) ? sizes.reduce((a, b) => a + b, 0) : 0
    let bytes = [...done].reduce((sum, index) => sum + sizes[index], 0)
    let received = 0
    const report = () => meter(total ? bytes : done.size, total || entries.length,
      { received, remaining: entries.length - done.size, unit: total ? undefined : 'items' })
    report()
    let pending = entries.map((_, index) => index).filter((index) => !done.has(index))
    for (let round = 0; pending.length; round++) {
      let cursor = 0
      let fatal
      const failed = new Map()
      const worker = async () => {
        while (!fatal && !signal.aborted && cursor < pending.length) {
          const index = pending[cursor++]
          let written = 0
          try {
            await load(entries[index], signal, (current, _total, chunk) => {
              received += chunk
              const next = Math.min(current, sizes[index])
              bytes += next - written
              written = next
              report()
            }, index)
            bytes += sizes[index] - written
            done.add(index)
            report()
          } catch (error) {
            bytes -= written
            if (signal.aborted) return
            if (retryableDownload(error)) failed.set(index, error)
            else fatal ||= error
          }
        }
      }
      await Promise.all(Array.from({ length: Math.min(pending.length, threads) }, worker))
      signal.throwIfAborted()
      if (fatal) throw fatal
      if (round === 2 && failed.size) throw new AggregateError([...failed.values()],
        [...new Set([...failed.values()].map((error) => error.message))].join(' · '))
      pending = [...failed.keys()]
      if (pending.length) await sleep(400 * 2 ** round, undefined, { signal })
    }
    signal.throwIfAborted()
  })
}

function safeId(input) {
  if (typeof input !== 'string' || !/^[a-z0-9_.+\-]{1,100}$/i.test(input)) throw Error('版本号无效')
  return filename(input)
}

function versionOrder(a, b) {
  return a.localeCompare(b, 'en', { numeric: true })
}

function splitArguments(text, label = '额外 JVM 参数') {
  const result = []
  let word = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (char === '\\' && text[i + 1] === '"') word += text[++i]
    else if (char === '"') quoted = !quoted
    else if (/\s/.test(char) && !quoted) {
      if (word) result.push(word)
      word = ''
    } else word += char
  }
  if (quoted) throw Error(label + '中有未闭合的双引号')
  if (word) result.push(word)
  return result
}

function serverAddress(value) {
  const text = String(value).trim()
  const match = /^(?:\[([a-f0-9:]+)\]|([a-z0-9.-]+))(?::(\d{1,5}))?$/i.exec(text)
  if (!match) throw Error('请输入主机名或 IP 地址，例如 192.168.1.10:25565')
  const port = Number(match[3] || 25565)
  if (port < 1 || port > 65535) throw Error('端口范围为 1–65535')
  return { ip: match[1] || match[2], port, address: text }
}

function mirror(value, preferMirror = true) {
  const url = new URL(value)
  if (value.startsWith(forgeMaven + '/') || value.startsWith(forgeLegacyMaven + '/')) {
    const root = value.startsWith(forgeMaven) ? forgeMaven : forgeLegacyMaven
    const relative = value.slice(root.length)
    const alternate = mirrorHost + '/maven' + relative
    const official = [...new Set([forgeMaven + relative, value, forgeLegacyMaven + relative])]
    return preferMirror ? [alternate, ...official] : [...official, alternate]
  }
  if (['piston-meta.mojang.com', 'piston-data.mojang.com', 'launchermeta.mojang.com',
    'launcher.mojang.com', 'libraries.minecraft.net'].includes(url.hostname)) {
    const prefix = url.hostname === 'libraries.minecraft.net' ? '/maven' : ''
    const alternate = mirrorHost + prefix + url.pathname + url.search
    const official = url.hostname === 'piston-data.mojang.com' && url.pathname.startsWith('/v1/objects/')
      ? [value, 'https://launcher.mojang.com' + url.pathname + url.search] : [value]
    return preferMirror ? [alternate, ...official] : [...official, alternate]
  }
  return [value]
}

class Game {
  manifestCache = null
  versions = new Map()
  javaCache = new Map()
  running = new Map()

  constructor(root, settings, log, changed, runtimeFolders = () => []) {
    this.root = root
    this.runtime = path.join(root, 'runtime')
    this.cache = path.join(root, 'cache')
    this.settings = settings
    this.log = log
    this.changed = changed
    this.runtimeFolders = runtimeFolders
  }

  instanceRoot(id) {
    return inside(path.join(this.root, 'instances'), id)
  }

  gamePath(instance) {
    if (instance.dirPath) {
      // 导入目录的版本文件夹名来自扫描结果，可能含空格等 safeId 不接受的字符
      const folder = path.basename(String(instance.profile || ''))
      if (!folder || folder === '.' || folder === '..') throw Error('版本目录无效')
      return instance.isolation === false ? instance.dirPath : path.join(instance.dirPath, 'versions', folder)
    }
    return instance.isolation === false ? path.join(this.root, 'shared-game') : this.instanceRoot(instance.id)
  }

  // 导入目录自带 versions/libraries/assets，不能借用启动器的 runtime
  baseRoot(instance) {
    return instance.dirPath || this.runtime
  }

  async manifest(force = false, signal) {
    if (!force && this.manifestCache && Date.now() < this.manifestCache.expires) return this.manifestCache.data
    const file = path.join(this.cache, 'versions.json')
    let data
    try {
      const sources = mirror(manifestUrl, this.settings().source === 'mirror')
      const legacy = manifestUrl.replace('piston-meta.mojang.com', 'launchermeta.mojang.com')
      data = await firstJson([...sources, legacy], (value) => Array.isArray(value?.versions) && value.latest?.release, signal)
      await atomicWrite(file, JSON.stringify(data))
    } catch (error) {
      signal?.throwIfAborted()
      if (!await exists(file)) throw error
      data = await readJson(file)
    }
    this.manifestCache = { data, expires: Date.now() + 15 * 60 * 1000 }
    return data
  }

  async metadata(id, signal) {
    safeId(id)
    const cached = this.manifestCache?.data || await readJson(path.join(this.cache, 'versions.json')).catch(() => null)
    const existing = Array.isArray(cached?.versions) && cached.versions.find((version) => version.id === id)
    if (existing) return existing
    const { versions } = await this.manifest(false, signal)
    const meta = versions.find((v) => v.id === id)
    if (!meta) throw Error(`找不到 Minecraft ${id}`)
    return meta
  }

  async loaderVersions(version, loader) {
    safeId(version)
    const key = `${version}/${loader}`
    if (this.versions.has(key)) return this.versions.get(key)
    let results = []
    if (loader === 'fabric') {
      const list = await json(`https://meta.fabricmc.net/v2/versions/loader/${version}`)
      results = list.filter((row) => row.loader).map((row) => ({ id: row.loader.version, stable: row.loader.stable }))
    } else if (loader === 'quilt') {
      const list = await json(`https://meta.quiltmc.org/v3/versions/loader/${version}`)
      results = list.filter((row) => row.loader).map((row) => ({ id: row.loader.version, stable: !row.loader.version.includes('-') }))
    } else if (loader === 'forge' || loader === 'neoforge') {
      const forge = loader === 'forge'
      const transitional = version === '1.20.1'
      const url = forge ? `${forgeMaven}/net/minecraftforge/forge` : `${neoMaven}/${transitional ? 'forge' : 'neoforge'}`
      const xml = await (await checked(url + '/maven-metadata.xml')).text()
      const [major, minor, patch = '0'] = version.split('.')
      const prefix = forge || transitional ? `${version}-` : major === '1' ? `${minor}.${patch}.` : `${major}.${minor}.${patch}.`
      results = [...xml.matchAll(/<version>([^<]+)<\/version>/g)].map((match) => match[1])
        .filter((id) => id.startsWith(prefix))
        .map((id) => ({ id: forge ? id.slice(prefix.length) : id, stable: !/-alpha|-beta|-rc|snapshot/i.test(id) }))
        .sort((a, b) => versionOrder(b.id, a.id))
      if (forge) {
        const promos = await json('https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json').catch(() => ({}))
        const recommended = promos.promos?.[`${version}-recommended`]
        if (recommended) results.sort((a, b) => Number(b.id === recommended) - Number(a.id === recommended))
      }
    } else if (loader === 'optifine') {
      const preferMirror = this.settings().source === 'mirror'
      const fromBmcl = async () => {
        const list = await json(`${mirrorHost}/optifine/${encodeURIComponent(version)}`).catch((error) => {
          if (error?.status === 404) return []
          throw error
        })
        return (Array.isArray(list) ? list : [])
          .filter((row) => row?.type && row?.patch)
          .map((row) => ({
            id: `${row.type} ${row.patch}`,
            stable: !/^pre/i.test(String(row.patch)) && !/_pre/i.test(String(row.patch)),
          }))
      }
      const fromOfficial = () => this.optifineOfficialList(version)
      const [primary, fallback] = preferMirror ? [fromBmcl, fromOfficial] : [fromOfficial, fromBmcl]
      let rows
      try {
        rows = await primary()
      } catch (primaryError) {
        try {
          rows = await fallback()
        } catch {
          throw primaryError
        }
      }
      results = rows.sort((a, b) => versionOrder(b.id, a.id))
    }
    results.sort((a, b) => Number(b.stable) - Number(a.stable))
    this.versions.set(key, results)
    return results
  }

  async optifineOfficialCatalog() {
    if (this._optifineCatalog && Date.now() - this._optifineCatalog.at < 600_000) return this._optifineCatalog.byVersion
    const response = await checked('https://optifine.net/downloads')
    const html = await response.text()
    const files = [...new Set([...html.matchAll(/(?:preview_)?OptiFine_[0-9a-zA-Z._-]+\.jar/g)].map((m) => m[0]))]
    const pattern = /^(preview_)?OptiFine_(\d+(?:\.\d+)+)_(HD_[A-Z])_(.+)\.jar$/i
    const byVersion = new Map()
    for (const filename of files) {
      const match = pattern.exec(filename)
      if (!match) continue
      const [, preview, mcVersion, type, patch] = match
      const stable = !preview && !/pre/i.test(patch)
      if (!byVersion.has(mcVersion)) byVersion.set(mcVersion, [])
      byVersion.get(mcVersion).push({ id: `${type} ${patch}`, stable, filename })
    }
    this._optifineCatalog = { at: Date.now(), byVersion }
    return byVersion
  }

  async optifineOfficialList(version) {
    const byVersion = await this.optifineOfficialCatalog()
    return (byVersion.get(version) || []).map(({ id, stable }) => ({ id, stable }))
  }

  async optifineOfficialUrl(version, ofType, ofPatch, signal) {
    const byVersion = await this.optifineOfficialCatalog().catch(() => null)
    const targetId = `${ofType} ${ofPatch}`
    const matched = byVersion?.get(version)?.find((row) => row.id === targetId)?.filename
    const fallbackFile = `${/pre/i.test(ofPatch) ? 'preview_' : ''}OptiFine_${version}_${ofType}_${ofPatch}.jar`
    const filename = matched || fallbackFile
    const res = await checked(`https://optifine.net/adloadx?f=${encodeURIComponent(filename)}`, { signal })
    const html = await res.text()
    const link = /downloadx\?f=[^"'\s<>]+/.exec(html)?.[0]
    if (!link) throw Error('未能从 OptiFine 官网解析下载地址')
    return `https://optifine.net/${link.replaceAll('&amp;', '&')}`
  }

  options() {
    const preferMirror = this.settings().source === 'mirror'
    return {
      rangePolicy: singleStream,
      json: (meta) => mirror(meta.url, preferMirror),
      client: (version) => mirror(version.downloads.client.url, preferMirror),
      libraryHost: (lib) => lib.download.url ? mirror(lib.download.url, preferMirror) : undefined,
    }
  }

  artifact(file, target, urls = [file.url], zip = false, root = this.runtime) {
    const relative = path.relative(root, target).split(path.sep).join('/')
    this.knownRuntimeFolders ||= this.runtimeFolders()
    return { urls: [...new Set(urls)].filter((url) => url?.startsWith('https:')), target,
      hash: file.sha1, size: file.size > 0 ? file.size : 0, zip,
      ...(relative && relative !== '..' && !relative.startsWith('../') && !path.isAbsolute(relative) && file.sha1 && {
        relative, candidates: this.knownRuntimeFolders.map((folder) => inside(folder, relative)),
      }) }
  }

  libraryArtifacts(version, root = this.runtime) {
    const { source } = this.settings()
    const useMirror = source === 'mirror'
    const folder = MinecraftFolder.from(root)
    return version.libraries.map((lib) => {
      const primary = lib.download.url?.replace(/^http:/, 'https:')
      const urls = primary ? mirror(primary, useMirror) : []
      const central = 'https://repo.maven.apache.org/maven2/' + lib.download.path
      const fromForge = primary?.startsWith(forgeMaven + '/') || primary?.startsWith(forgeLegacyMaven + '/')
      const standardLibrary = /^(org\/(scala-lang|apache|ow2|jline)|com\/typesafe)\//.test(lib.download.path)
      if (fromForge && standardLibrary && /^[a-f0-9]{40}$/i.test(lib.download.sha1)) urls.unshift(central)
      else urls.push(central)
      return this.artifact(lib.download, inside(folder.libraries, lib.download.path), urls, true, root)
    })
  }

  async dependencies(version, job, label = '下载 Minecraft 依赖库', root = this.runtime) {
    await batch(job, label, this.libraryArtifacts(version, root), this.settings().threads)
  }

  assetArtifacts(version, objects, root = this.runtime) {
    const useMirror = this.settings().source === 'mirror'
    const folder = MinecraftFolder.from(root)
    return Object.values(objects).map(({ hash, size }) => {
      const relative = hash.slice(0, 2) + '/' + hash
      const url = installer.DEFAULT_RESOURCE_ROOT_URL + '/' + relative
      const alternate = mirrorHost + '/assets/' + relative
      const urls = useMirror ? [alternate, url] : [url, alternate]
      return this.artifact({ sha1: hash, size }, folder.getAsset(hash), urls, false, root)
    })
  }

  assetIndexPath(version, root = this.runtime) {
    return inside(path.join(root, 'assets', 'indexes'), filename(version.assets) + '.json')
  }

  async assets(version, job, root = this.runtime) {
    if (!version.assetIndex) return
    const useMirror = this.settings().source === 'mirror'
    const index = version.assetIndex
    const indexPath = this.assetIndexPath(version, root)
    await batch(job, '下载资源索引', [this.artifact(index, indexPath, mirror(index.url, useMirror), false, root)], 1)
    const { objects } = await readJson(indexPath)
    await batch(job, '下载游戏资源', this.assetArtifacts(version, objects, root), this.settings().threads)
  }

  async installForge(version, loaderVersion, folder, options, readyForJava, job, runtime = this.runtime) {
    const oldCoordinates = /^1\.[78]\./.test(version)
    const shortVersion = oldCoordinates && loaderVersion.endsWith('-' + version)
      ? loaderVersion.slice(0, -version.length - 1) : loaderVersion
    const artifact = oldCoordinates ? `${version}-${shortVersion}-${version}`
      : shortVersion.startsWith(version + '-') ? shortVersion : `${version}-${shortVersion}`
    const extension = version.startsWith('1.4.') ? 'universal.zip' : 'installer.jar'
    const relative = `net/minecraftforge/forge/${artifact}/forge-${artifact}-${extension}`
    const official = forgeMaven + '/' + relative
    const preferMirror = this.settings().source === 'mirror'
    const sources = [...mirror(official, preferMirror), forgeLegacyMaven + '/' + relative]
    const checksum = await job.transfer('获取 Forge 详细信息', async (signal) => {
      let last
      for (const url of sources) {
        try {
          const value = (await (await checked(url + '.sha1', { signal, timeout: 5500 })).text()).trim().match(/^[0-9a-f]{40}/i)?.[0]
          if (value) return value
          throw Error('Forge 校验值格式无效')
        } catch (error) {
          signal.throwIfAborted()
          last = error
        }
      }
      throw Error('无法获取 Forge 安装包校验值：' + describe(last), { cause: last })
    })
    const file = folder.getLibraryByPath(relative)
    const installerArtifact = this.artifact({ sha1: checksum, url: official }, file, sources, true, runtime)
    await job.transfer('下载 Forge 主文件', (signal, meter) => downloadArtifact(installerArtifact, signal, meter))
    await job.checkpoint()
    job.update('安装 Forge（解包）')
    const unpacked = await installForgeArchive(file, folder, version, artifact, job.checkpoint)
    if (unpacked) return unpacked
    const [, java] = await readyForJava()
    return javaInstaller(job, '运行 Forge 安装处理器', (control) => installer.installForgeTask({
      mcversion: version, version: shortVersion, installer: { path: official, sha1: checksum },
    }, runtime, { ...options, ...control, mavenHost: [forgeMaven, forgeLegacyMaven, mirrorHost + '/maven'], java }))
  }

  async javaInfo(location) {
    const executable = windows ? /^java\.exe$/i : /^java$/
    if (!path.isAbsolute(location) || !executable.test(path.basename(location))) {
      throw Error('请选择 Java 的可执行文件')
    }
    const stat = await fs.stat(location)
    if (!stat.isFile()) throw Error('所选 Java 不是可执行文件')
    const previous = this.javaCache.get(location)
    if (previous?.mtimeMs === stat.mtimeMs && previous.size === stat.size) return previous.info
    const { stderr, stdout } = await runFile(location, ['-version'], { timeout: 10000, windowsHide: true })
    const text = stderr + stdout
    const version = /version "([^"]+)"/i.exec(text)?.[1]
    const major = Number(/^(?:1\.)?(\d+)/.exec(version || '')?.[1])
    if (!major) throw Error('无法识别 Java 版本')
    const relative = path.relative(path.join(this.root, 'java'), location)
    const info = { location, version, major, managed: !!relative && !relative.startsWith('..') && !path.isAbsolute(relative) }
    this.javaCache.set(location, { mtimeMs: stat.mtimeMs, size: stat.size, info })
    return info
  }

  async javaCandidates(configured = []) {
    const executable = windows ? 'java.exe' : 'java'
    const home = os.homedir()
    const locations = [
      ...configured,
      ...[process.env.JAVA_HOME, process.env.JDK_HOME, process.env.JRE_HOME]
        .filter((dir) => typeof dir === 'string' && dir.trim())
        .map((dir) => path.join(dir.trim().replace(/^"|"$/g, ''), 'bin', executable)),
      ...(process.env.PATH || '').split(path.delimiter).map((dir) => dir.trim().replace(/^"|"$/g, ''))
        .filter((dir) => path.isAbsolute(dir)).map((dir) => path.join(dir, executable)),
    ]
    const vendors = [
      'Java', 'Eclipse Adoptium', 'AdoptOpenJDK', 'Temurin', 'Microsoft',
      'BellSoft', 'Liberica', 'Zulu', 'Azul', 'Amazon Corretto', 'Corretto',
      'OpenJDK', 'Semeru', 'SapMachine', 'Oracle', 'GraalVM', 'RedHat',
    ]
    const roots = [path.join(this.root, 'java')]
    const nestedJbrRoots = []
    const deepRuntimeRoots = []
    const scoopAppsRoots = []
    if (windows) {
      const programRoots = [
        process.env.ProgramFiles,
        process.env['ProgramFiles(x86)'],
        process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs'),
      ].filter(Boolean)
      roots.push(...programRoots.flatMap((root) => vendors.map((vendor) => path.join(root, vendor))))
      roots.push(
        home && path.join(home, '.jdks'),
        home && path.join(home, '.gradle', 'jdks'),
        home && path.join(home, '.sdkman', 'candidates', 'java'),
        process.env.APPDATA && path.join(process.env.APPDATA, '.minecraft', 'runtime'),
        process.env.APPDATA && path.join(process.env.APPDATA, 'ModrinthApp', 'meta', 'java_versions'),
        process.env.APPDATA && path.join(process.env.APPDATA, 'PrismLauncher', 'java'),
        process.env.APPDATA && path.join(process.env.APPDATA, '.hmcl', 'java'),
        process.env.APPDATA && path.join(process.env.APPDATA, 'PCL', 'Java'),
        process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'PCL', 'Java'),
        'C:\\Java', 'C:\\JDK', 'D:\\Java', 'D:\\JDK',
      )
      // 其他启动器下载的运行时常放在各自游戏目录里，直接复用可以避免重复下载
      this.knownRuntimeFolders ||= this.runtimeFolders()
      for (const folder of this.knownRuntimeFolders) {
        for (const name of ['runtime', 'java', 'jre', 'Runtime']) {
          deepRuntimeRoots.push(path.join(folder, name))
        }
      }
      if (process.env.ProgramFiles) nestedJbrRoots.push(path.join(process.env.ProgramFiles, 'JetBrains'))
      if (process.env.LOCALAPPDATA) {
        nestedJbrRoots.push(path.join(process.env.LOCALAPPDATA, 'Programs'))
        deepRuntimeRoots.push(
          path.join(process.env.LOCALAPPDATA, 'Packages', 'Microsoft.4297127D64EC6_8wekyb3d8bbwe', 'LocalCache', 'Local', 'runtime'),
        )
      }
      if (home) scoopAppsRoots.push(path.join(home, 'scoop', 'apps'))
    } else if (process.platform === 'linux') {
      roots.push('/usr/lib/jvm', home && path.join(home, '.jdks'), home && path.join(home, '.sdkman', 'candidates', 'java'))
    } else if (process.platform === 'darwin') {
      roots.push('/Library/Java/JavaVirtualMachines', home && path.join(home, 'Library', 'Java', 'JavaVirtualMachines'))
    }
    const scanDirs = async (dir) => {
      const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
      return entries.filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
    }
    const installed = await Promise.all(roots.filter(Boolean).map(async (root) => {
      const dirs = await scanDirs(root)
      const found = [path.join(root, 'bin', executable)]
      for (const dir of dirs) {
        found.push(path.join(root, dir.name, 'bin', executable))
        if (process.platform === 'darwin') {
          found.push(path.join(root, dir.name, 'Contents', 'Home', 'bin', executable))
        }
      }
      return found
    }))
    const jbrFound = await Promise.all(nestedJbrRoots.map(async (root) => {
      const dirs = await scanDirs(root)
      return dirs.map((dir) => path.join(root, dir.name, 'jbr', 'bin', executable))
    }))
    const scoopFound = await Promise.all(scoopAppsRoots.map(async (root) => {
      const dirs = await scanDirs(root)
      return dirs
        .filter((dir) => /jdk|jre|java|temurin|zulu|corretto|openjdk|graal|liberica|semeru|sapmachine/i.test(dir.name))
        .map((dir) => path.join(root, dir.name, 'current', 'bin', executable))
    }))
    const deepFound = await Promise.all(deepRuntimeRoots.map(async (root) => {
      const found = []
      const walk = async (dir, depth) => {
        if (depth > 4) return
        const dirs = await scanDirs(dir)
        for (const entry of dirs) {
          const full = path.join(dir, entry.name)
          if (entry.name.toLowerCase() === 'bin') found.push(path.join(full, executable))
          else await walk(full, depth + 1)
        }
      }
      await walk(root, 0)
      return found
    }))
    const registryFound = []
    if (windows) {
      const regKeys = [
        'HKLM\\SOFTWARE\\JavaSoft\\JDK',
        'HKLM\\SOFTWARE\\JavaSoft\\Java Development Kit',
        'HKLM\\SOFTWARE\\JavaSoft\\Java Runtime Environment',
        'HKLM\\SOFTWARE\\Eclipse Adoptium\\JDK',
        'HKLM\\SOFTWARE\\Eclipse Adoptium\\JRE',
        'HKLM\\SOFTWARE\\AdoptOpenJDK\\JDK',
        'HKLM\\SOFTWARE\\Azul Systems\\Zulu',
        'HKLM\\SOFTWARE\\BellSoft\\Liberica',
        'HKLM\\SOFTWARE\\Microsoft\\JDK',
        'HKLM\\SOFTWARE\\Amazon\\Corretto',
        'HKLM\\SOFTWARE\\WOW6432Node\\JavaSoft\\Java Runtime Environment',
      ]
      await Promise.all(regKeys.map(async (key) => {
        try {
          const { stdout } = await runFile('reg', ['query', key, '/s'], { timeout: 2500, windowsHide: true })
          for (const line of stdout.split(/\r?\n/)) {
            const match = /^\s*(?:JavaHome|InstallationPath|Path)\s+REG_(?:SZ|EXPAND_SZ)\s+(.+?)\s*$/i.exec(line)
            if (match?.[1] && path.isAbsolute(match[1])) {
              registryFound.push(path.join(match[1], 'bin', executable))
            }
          }
        } catch {}
      }))
    }
    const unique = new Map()
    for (const location of [...locations, ...installed.flat(), ...jbrFound.flat(), ...scoopFound.flat(), ...deepFound.flat(), ...registryFound]) {
      if (typeof location !== 'string' || !path.isAbsolute(location)) continue
      const normalized = path.normalize(location)
      const key = windows ? normalized.toLowerCase() : normalized
      if (!unique.has(key)) unique.set(key, normalized)
    }
    return [...unique.values()]
  }

  async listJava(configured) {
    const candidates = await this.javaCandidates(configured)
    const results = []
    const seenReal = new Set()
    let cursor = 0
    const workers = Array.from({ length: Math.min(8, Math.max(1, candidates.length)) }, async () => {
      while (cursor < candidates.length) {
        const location = candidates[cursor++]
        const info = await this.javaInfo(location).catch(() => null)
        if (!info) continue
        const real = await fs.realpath(location).catch(() => location)
        const realKey = windows ? real.toLowerCase() : real
        if (seenReal.has(realKey)) continue
        seenReal.add(realKey)
        results.push(info)
      }
    })
    await Promise.all(workers)
    return results.sort((a, b) => b.major - a.major ||
      Number(b.managed) - Number(a.managed) || versionOrder(b.version, a.version))
  }

  async resolveJava(version, explicit, job) {
    const major = version.javaVersion?.majorVersion || 8
    const component = version.javaVersion?.component || 'jre-legacy'
    if (explicit) {
      try {
        const { major: actual } = await this.javaInfo(explicit)
        if (actual !== major) throw Error(`所选 Java 为 ${actual}，此游戏版本需要 Java ${major}`)
        return explicit
      } catch (error) {
        throw Error(`Java 设置无效：${describe(error)}`)
      }
    }
    const destination = path.join(this.root, 'java', safeId(component))
    const managed = path.join(destination, 'bin', windows ? 'java.exe' : 'java')
    if ((await this.javaInfo(managed).catch(() => null))?.major === major) return managed
    const local = (await this.listJava()).find((item) => item.major === major)
    if (local) return local.location
    if (!job) throw Error(`未找到 Java ${major}，请安装游戏依赖或在设置中选择对应的 java.exe`)
    if (!windows) throw Error(`未找到 Java ${major}，请在设置中选择对应的 Java`)
    const all = await job.transfer(`获取 Java ${major} 下载信息`, (signal) =>
      firstJson(mirror(installer.DEFAULT_RUNTIME_ALL_URL, this.settings().source === 'mirror'),
        (value) => !!value?.['windows-' + process.arch], signal))
    const runtime = all['windows-' + process.arch]?.[component]?.[0]
    if (!runtime) throw Error(`Mojang 没有提供当前系统架构的 Java ${major}`)
    const manifestPath = path.join(this.cache, 'java', safeId(component) + '.json')
    await batch(job, `下载 Java ${major} 清单`, [this.artifact(runtime.manifest, manifestPath)], 1)
    const manifest = await readJson(manifestPath)
    const files = Object.entries(manifest.files)
    await batch(job, `安装 Java ${major}`, files.filter(([, entry]) => entry.type === 'file')
      .map(([relative, entry]) => this.artifact(entry.downloads.raw, inside(destination, relative))), this.settings().threads)
    for (const [relative, entry] of files) {
      const target = inside(destination, relative)
      if (entry.type === 'directory') await fs.mkdir(target, { recursive: true })
      if (entry.type === 'link' && !await exists(target)) {
        const resolved = path.relative(destination, path.resolve(path.dirname(target), entry.target))
        const source = inside(destination, resolved.split(path.sep).join('/'))
        await fs.mkdir(path.dirname(target), { recursive: true })
        await fs.link(source, target)
      }
    }
    this.javaCache.delete(managed)
    if ((await this.javaInfo(managed)).major !== major) throw Error(`自动下载的运行时与 Java ${major} 不匹配`)
    return managed
  }

  async install(spec, job) {
    const { version, loader } = spec
    if (!loaders.includes(loader)) throw Error('未知模组加载器')
    // 指定 dirPath 时装进该目录（导入根），否则装进启动器 runtime
    const runtime = spec.dirPath ? path.resolve(spec.dirPath) : this.runtime
    if (spec.dirPath) job.reuseRuntimes = [...new Set([this.runtime, ...(job.reuseRuntimes || [])])]
    const options = this.options()
    const hasLoader = loader !== 'vanilla'
    const weighted = typeof job.weighted === 'function' ? job.weighted(hasLoader
      ? { meta: 4, client: 16, java: 8, libraries: 20, assets: 32, loader: 12, loaderDeps: 6, finalize: 2 }
      : { meta: 4, client: 20, java: 6, libraries: 24, assets: 44, finalize: 2 }) : null
    const subJob = (key) => {
      if (!weighted) return job
      const b = weighted.branch(key)
      b.reuseRuntimes = job.reuseRuntimes
      return b
    }
    const finishPhase = (key) => weighted?.done(key)

    const metaJob = subJob('meta')
    const meta = await metaJob.transfer(`读取 Minecraft ${version} 版本清单`, (signal) => this.metadata(version, signal))
    let loaderVersion = spec.loaderVersion && safeId(spec.loaderVersion)
    if (!loaderVersion && loader !== 'vanilla' && !(loader === 'optifine' && spec.optifine)) {
      loaderVersion = (await this.loaderVersions(version, loader))[0]?.id
      if (!loaderVersion) throw Error(`没有与 Minecraft ${version} 匹配的加载器版本`)
    }
    const folder = MinecraftFolder.from(runtime)
    await batch(metaJob, `获取 Minecraft ${version} 版本信息`, [
      this.artifact(meta, folder.getVersionJson(version), options.json?.(meta) || [meta.url]),
    ], 1)
    finishPhase('meta')
    const base = await Version.parse(folder, version)
    const client = base.downloads.client
    if (!client?.url || !client.sha1) throw Error('此版本没有可校验的客户端')
    const clientUrls = options.client?.(base) || [client.url]
    const clientJob = subJob('client')
    const clientReady = clientJob.transfer(`下载 Minecraft ${version} 客户端`, async (signal, onProgress) => {
      const target = folder.getVersionJar(version)
      const downloadOptions = { hash: client.sha1, algorithm: 'sha1', size: client.size, signal, onProgress }
      const artifact = this.artifact(client, target, clientUrls, true, runtime)
      const extra = (job.reuseRuntimes || []).map((root) => inside(root, artifact.relative))
      if (await useCachedArtifact({ ...artifact, candidates: [...artifact.candidates, ...extra] }, signal)) return
      await download(clientUrls, target, downloadOptions)
    }).then((res) => { finishPhase('client'); return res })
    const javaJob = subJob('java')
    const javaReady = this.resolveJava(base, spec.java || this.settings().java, javaJob)
      .then((res) => { finishPhase('java'); return res })
    const libraryJob = subJob('libraries')
    const libraryReady = this.dependencies(base, libraryJob, '下载 Minecraft 依赖库', runtime)
      .then((res) => { finishPhase('libraries'); return res })
    const readyForJava = () => settleTogether([clientReady, javaReady, libraryReady])
    const assetJob = subJob('assets')
    const assetReady = this.assets(base, assetJob, runtime)
      .then((res) => { finishPhase('assets'); return res })
    const loaderJob = hasLoader ? subJob('loader') : job
    const loaderDepsJob = hasLoader ? subJob('loaderDeps') : job
    const finalizeJob = subJob('finalize')
    const loaderReady = (async () => {
      let id = version
      if (loader === 'fabric') {
        await loaderJob.checkpoint()
        loaderJob.update('安装 Fabric')
        id = await installer.installFabric({
          minecraft: runtime, minecraftVersion: version, version: loaderVersion, fetch: checked,
        })
      } else if (loader === 'quilt') {
        await loaderJob.checkpoint()
        loaderJob.update('安装 Quilt')
        const profile = await json(`https://meta.quiltmc.org/v3/versions/loader/${version}/${loaderVersion}/profile/json`)
        id = safeId(profile.id)
        await atomicWrite(path.join(runtime, 'versions', id, id + '.json'), JSON.stringify(profile))
      } else if (loader === 'forge') {
        id = await this.installForge(version, loaderVersion, folder, options, readyForJava, loaderJob, runtime)
      } else if (loader === 'neoforge') {
        id = await cachedNeoForge(folder, version, loaderVersion, job.reuseRuntimes)
        if (!id) {
          const [, java] = await readyForJava()
          const mappings = base.downloads.client_mappings
          const handler = async ({ jar, args }) => {
            if (!mappings?.url || !/^[a-f0-9]{40}$/i.test(mappings.sha1) ||
                !jar.startsWith('net.neoforged.installertools:installertools:') ||
                args[args.indexOf('--task') + 1] !== 'DOWNLOAD_MOJMAPS' ||
                args[args.indexOf('--version') + 1] !== version || args[args.indexOf('--side') + 1] !== 'client') return false
            const output = args[args.indexOf('--output') + 1]
            if (!output || !path.isAbsolute(output)) return false
            const relative = path.relative(folder.libraries, output).split(path.sep).join('/')
            const target = inside(folder.libraries, relative)
            const artifact = this.artifact(mappings, target, mirror(mappings.url, this.settings().source === 'mirror'), false, runtime)
            await loaderJob.transfer('校验 NeoForge 客户端映射', (signal, meter) => downloadArtifact(artifact, signal, meter))
            return true
          }
          id = await javaInstaller(loaderJob, '安装 NeoForge', (control) => installer.installNeoForgedTask(
            version === '1.20.1' ? 'forge' : 'neoforge', loaderVersion, runtime, { ...options, ...control, java, handler },
          ))
        }
      } else if (loader === 'optifine') {
        let optifineJar = spec.optifine
        if (!optifineJar) {
          const [ofType, ofPatch] = String(loaderVersion || '').trim().split(/\s+/)
          if (!ofType || !ofPatch) throw Error('请选择与所选游戏版本匹配的 OptiFine 版本或本地官方安装包')
          const cacheDir = path.join(this.runtime, '.optifine-installers')
          await fs.mkdir(cacheDir, { recursive: true })
          optifineJar = inside(cacheDir, `OptiFine_${version}_${ofType}_${ofPatch}.jar`)
          const preferMirror = this.settings().source === 'mirror'
          const bmclUrl = `${mirrorHost}/optifine/${encodeURIComponent(version)}/${encodeURIComponent(ofType)}/${encodeURIComponent(ofPatch)}`
          await loaderJob.transfer(`下载 OptiFine ${ofType} ${ofPatch}`, async (signal, onProgress) => {
            const officialUrl = await this.optifineOfficialUrl(version, ofType, ofPatch, signal).catch(() => null)
            const urls = preferMirror
              ? [bmclUrl, officialUrl].filter(Boolean)
              : [officialUrl, bmclUrl].filter(Boolean)
            await download(urls, optifineJar, { signal, onProgress, zip: true })
          })
        }
        const [, java] = await readyForJava()
        id = await javaInstaller(loaderJob, '安装 OptiFine', (control) =>
          installer.installOptifineTask(optifineJar, runtime, { ...control, java }))
        if (!id.startsWith(version + '-')) throw Error('所选 OptiFine 安装包与游戏版本不匹配')
        loaderVersion = id.replace(/^.*?-OptiFine[_-]?/i, '')
      }
      if (hasLoader) finishPhase('loader')
      const resolved = id === version ? base : await Version.parse(runtime, id)
      if (id !== version) {
        const baseLibraries = new Set(base.libraries.map(({ download }) => download.path + ':' + download.sha1))
        const libraries = resolved.libraries.filter(({ download }) => !baseLibraries.has(download.path + ':' + download.sha1))
        await this.dependencies({ ...resolved, libraries }, loaderDepsJob, loader === 'forge' ? '下载 Forge 支持库' : '下载加载器依赖', runtime)
      }
      if (hasLoader) finishPhase('loaderDeps')
      const logConfig = resolved.logging?.client?.file
      if (logConfig) {
        const logPath = inside(path.join(runtime, 'assets', 'log_configs'), logConfig.id)
        await finalizeJob.transfer('校验日志配置', (signal) =>
          download(logConfig.url, logPath, { algorithm: 'sha1', hash: logConfig.sha1, size: logConfig.size, signal }))
      }
      finishPhase('finalize')
      return { profile: id, loaderVersion: loaderVersion || '', javaMajor: resolved.javaVersion?.majorVersion || 8,
        versionType: meta.type }
    })()
    const [installed] = await settleTogether([loaderReady, clientReady, libraryReady, assetReady, javaReady], job.fail)
    return installed
  }

  // 外部目录由别的启动器维护：只补下载缺失的文件，已存在的一律不覆盖
  async verify(instance, job) {
    const root = this.baseRoot(instance)
    const folder = MinecraftFolder.from(root)
    const version = await Version.parse(root, instance.profile)
    const threads = this.settings().threads
    const items = []
    const client = version.downloads?.client
    if (client?.url && /^[a-f0-9]{40}$/i.test(client.sha1 || '')) {
      items.push(this.artifact(client, folder.getVersionJar(version.jar || version.id),
        this.options().client?.(version) || [client.url], true, root))
    }
    items.push(...this.libraryArtifacts(version, root))
    const logConfig = version.logging?.client?.file
    if (logConfig?.url) {
      items.push(this.artifact(logConfig, inside(path.join(root, 'assets', 'log_configs'), logConfig.id),
        [logConfig.url], false, root))
    }
    const index = version.assetIndex
    if (index?.url) {
      items.push(this.artifact(index, this.assetIndexPath(version, root),
        mirror(index.url, this.settings().source === 'mirror'), false, root))
    }
    const files = await pendingArtifacts(items)
    if (files.kept) job.update(`保留已有 ${files.kept} 个文件`)
    await batch(job, '补齐游戏文件', files.missing, threads)
    let objects = { missing: [], kept: 0 }
    if (index?.url) {
      const list = (await readJson(this.assetIndexPath(version, root))).objects || {}
      objects = await pendingArtifacts(this.assetArtifacts(version, list, root))
    }
    await batch(job, '补齐游戏资源', objects.missing, threads)
    return { repaired: files.missing.length + objects.missing.length, kept: files.kept + objects.kept }
  }

  async run(instance, session, { server, world, resolveAgent, onExit, launcherSize } = {}) {
    const gamePath = this.gamePath(instance)
    if (this.running.has(gamePath)) throw Error('这个游戏目录已在使用中')
    const running = { instance: instance.id, port: null }
    this.running.set(gamePath, running)
    try {
      const settings = this.settings()
      const base = this.baseRoot(instance)
      const version = await Version.parse(base, instance.profile)
      const javaPath = await this.resolveJava(version, instance.java || settings.java)
      const yggdrasilAgent = session.server && await resolveAgent(session.server)
      const logPath = path.join(this.root, 'logs', `game-${instance.id}.log`)
      await fs.mkdir(gamePath, { recursive: true })
      await fs.mkdir(path.dirname(logPath), { recursive: true })
      if (world && !await worldFile(gamePath, world)) throw Error('这个存档已移动或删除')
      const joined = server && serverAddress(server)
      const supports = (flag) => version.arguments.game.some((argument) =>
        argument === flag || (Array.isArray(argument?.value) && argument.value.includes(flag)))
      const quick = joined && supports('--quickPlayMultiplayer')
      const quickLog = supports('--quickPlayPath') ? path.join(path.dirname(logPath), randomUUID() + '.quickplay.json') : null
      const extraMCArgs = splitArguments(instance.gameArgs || settings.gameArgs || '', '额外游戏参数')
      if (quickLog) extraMCArgs.push('--quickPlayPath', quickLog)
      if (world && supports('--quickPlaySingleplayer')) extraMCArgs.push('--quickPlaySingleplayer', world)
      const account = session.profile
      const proc = await launch({
        gamePath, resourcePath: this.baseRoot(instance), version, javaPath,
        gameProfile: { id: account.id.replaceAll('-', ''), name: account.name },
        accessToken: session.token || '0',
        userType: session.type === 'microsoft' ? 'msa' : 'legacy',
        features: { launcher_auth: { auth_xuid: session.xuid || '', clientid: session.clientId || '' } },
        launcherName: 'MC Launcher', launcherBrand: launcherVersion,
        minMemory: 512, maxMemory: launchMemory(settings, instance),
        extraJVMArgs: [...DEFAULT_EXTRA_JVM_ARGS.filter((arg) => !/^-Xm[sx]/.test(arg)), ...splitArguments(instance.jvm || settings.jvm || '')],
        extraMCArgs,
        resolution: launchResolution(settings, launcherSize),
        yggdrasilAgent,
        nativeRoot: path.join(this.runtime, 'natives', instance.id),
        quickPlayMultiplayer: quick ? joined.address : undefined,
        server: quick ? undefined : joined,
        extraExecOption: { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
        spawn: (command, args, options) => spawn(command, args, options),
      })
      const log = createWriteStream(logPath, { flags: 'w' })
      log.on('error', (error) => this.log(describe(error)))
      let recent = ''
      const record = (chunk) => {
        const text = String(chunk)
        const sanitized = session.token && session.token.length > 5 ? text.replaceAll(session.token, '[令牌]') : text
        log.write(sanitized)
        recent = (recent + sanitized).slice(-1024)
        const port = /(?:Started serving on|Started serving on port|Local game hosted on port)\s+(\d{1,5})/i.exec(recent)?.[1]
        if (port && Number(port) !== running.port) {
          running.port = Number(port)
          this.changed()
        }
      }
      proc.stdout.on('data', record)
      proc.stderr.on('data', record)
      let startedTick
      let exitedTick
      proc.once('exit', () => { exitedTick = performance.now() })
      running.closed = new Promise((resolve) => {
        proc.once('close', async (code) => {
          if (this.running.get(gamePath) === running) this.running.delete(gamePath)
          resolve()
          log.end()
          if (!running.process) return
          this.log(`Minecraft ${instance.version} 退出，代码 ${code ?? '未知'}`)
          const playedMs = Math.max(0, Math.round((exitedTick ?? performance.now()) - startedTick))
          try {
            const destination = quickLog
              ? await recentDestination(quickLog, gamePath, serverAddress).finally(() => fs.rm(quickLog, { force: true }).catch(() => {}))
              : instance.isolation !== false ? await latestWorld(gamePath, running.startedAt - 1000) : null
            await onExit?.(code, running.stopping === true, playedMs, destination)
          } catch (error) {
            this.log(describe(error))
          }
          this.changed()
        })
      })
      await new Promise((resolve, reject) => {
        proc.once('spawn', () => {
          running.process = proc
          running.startedAt = Date.now()
          startedTick = performance.now()
          const priority = priorityValues[settings.launchPriority]
          if (priority !== undefined) {
            try { os.setPriority(proc.pid, priority) } catch (error) {
              this.log('无法设置游戏进程优先级：' + describe(error))
            }
          }
          resolve()
        })
        proc.once('error', reject)
      })
      this.log(`已启动 Minecraft ${instance.version} · ${instance.loader}`)
      this.changed()
      return running.startedAt
    } catch (error) {
      if (this.running.get(gamePath) === running) this.running.delete(gamePath)
      throw error
    }
  }

  async stop(instance) {
    const gamePath = this.gamePath(instance)
    const running = this.running.get(gamePath)
    if (running?.instance !== instance.id || !running.process) throw Error('这个实例没有正在运行的游戏')
    if (running.stopping) return
    running.stopping = true
    this.changed()
    const proc = running.process
    const isActive = () => this.running.get(gamePath) === running && proc.exitCode === null && proc.signalCode === null
    try {
      if (windows && isActive()) {
        const requested = await runFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
          `$gameProcess = Get-Process -Id ${proc.pid} -ErrorAction SilentlyContinue; if (!$gameProcess -or !$gameProcess.CloseMainWindow()) { exit 1 }`],
        { windowsHide: true, timeout: 2500 }).then(() => true, () => false)
        if (requested && await Promise.race([running.closed.then(() => true), sleep(12000, false, { ref: false })])) return
      }
      if (isActive() && !proc.kill() && isActive()) throw Error('无法结束游戏，请重试')
    } catch (error) {
      running.stopping = false
      this.changed()
      throw error
    }
  }

  newInstance(spec) {
    const name = String(spec.name || '').trim()
    if (!name || name.length > 60) throw Error('请输入 1–60 字的实例名称')
    if (spec.dirPath && !path.isAbsolute(String(spec.dirPath))) throw Error('安装目录必须是绝对路径')
    return { id: randomUUID(), name, version: safeId(spec.version), loader: spec.loader || 'vanilla',
      isolation: true, java: '', memory: 0, jvm: '', played: null, playtimeMs: 0,
      ...(spec.dirPath ? { dirPath: path.resolve(String(spec.dirPath)), dirId: String(spec.dirId || '') } : {}) }
  }
}

module.exports = { Game, loaders, splitArguments, serverAddress, safeId, versionOrder, downloadBatch, javaInstaller }

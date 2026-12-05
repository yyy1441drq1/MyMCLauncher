const fs = require('node:fs/promises')
const path = require('node:path')
const { profileLoader } = require('./pack-plan')

const MAX_ROOTS_PER_PARENT = 200
const MAX_VERSIONS_PER_ROOT = 500
const isolatedMarkers = ['mods', 'saves', 'config', 'resourcepacks', 'shaderpacks']
// versions/ 之外还得有“真的在跑游戏”的痕迹，否则会把 Modrinth 的 meta 缓存当成游戏目录
const rootMarkers = ['launcher_profiles.json', 'options.txt', 'servers.dat', 'PCL.ini', 'saves', 'mods',
  'logs', 'crash-reports', 'resourcepacks', 'screenshots', 'profiles.json']

async function isDirectory(target) {
  try { return (await fs.stat(target)).isDirectory() } catch { return false }
}

async function existsAny(dir, names) {
  for (const name of names) {
    if (await fs.stat(path.join(dir, name)).catch(() => null)) return true
  }
  return false
}

async function childDirectories(dir, limit) {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
  const names = entries.filter((entry) => entry.isDirectory() && !entry.name.startsWith('.')).map((entry) => entry.name)
  return names.slice(0, limit).map((name) => path.join(dir, name))
}

async function isMinecraftRoot(dir, strict) {
  if (!await isDirectory(path.join(dir, 'versions'))) return false
  return strict ? existsAny(dir, rootMarkers) : true
}

// 用户选的文件夹可能是 .minecraft 本体，也可能是 Prism/Modrinth 那种“每个子目录一个游戏目录”的父目录
async function detectGameDir(dir) {
  if (await isMinecraftRoot(dir, false)) return { kind: 'root', roots: [dir] }
  const roots = []
  // PCL 常把 .minecraft 放在启动器同级，选中程序目录时也要能找到
  const beside = path.join(dir, '.minecraft')
  if (await isMinecraftRoot(beside, true)) roots.push(beside)
  for (const child of await childDirectories(dir, MAX_ROOTS_PER_PARENT)) {
    if (await isMinecraftRoot(child, true)) roots.push(child)
    // Prism 等启动器把游戏目录藏在 instances/<名称>/.minecraft
    else {
      const nested = path.join(child, '.minecraft')
      if (await isMinecraftRoot(nested, true)) roots.push(nested)
    }
  }
  return roots.length ? { kind: 'parent', roots } : null
}

async function readVersionProfile(folder) {
  const entries = await fs.readdir(folder).catch(() => [])
  const base = path.basename(folder)
  const name = entries.includes(base + '.json') ? base + '.json' : entries.find((file) => file.endsWith('.json'))
  if (!name) return null
  try {
    const data = JSON.parse(await fs.readFile(path.join(folder, name), 'utf8'))
    return data && typeof data === 'object' ? data : null
  } catch { return null }
}

function libraryNames(profile) {
  return (profile?.libraries || []).map((lib) => (typeof lib === 'string' ? lib : lib?.name) || '')
}

// 加载器安装器合并版本 JSON 时未必保留 forge/fabric 主库，只能再靠入口类和坐标前缀判断
function guessLoader(profile) {
  const names = libraryNames(profile)
  const main = String(profile?.mainClass || '')
  if (main.includes('fabricmc.loader')) return 'fabric'
  if (main.includes('quiltmc.loader')) return 'quilt'
  if (names.some((name) => name.startsWith('net.neoforged:'))) return 'neoforge'
  if (names.some((name) => /^net\.minecraftforge[:.]/.test(name))) return 'forge'
  if (main.includes('bootstraplauncher') || main.includes('modlauncher')) {
    return names.some((name) => name.startsWith('net.neoforged')) ? 'neoforge' : 'forge'
  }
  if (main.includes('launchwrapper') && names.some((name) => /minecraftforge|minecraftforge/.test(name))) return 'forge'
  return 'vanilla'
}

function guessLoaderVersion(profile, loader, version) {
  const patterns = {
    fabric: /^net\.fabricmc:fabric-loader:(.+)$/,
    quilt: /^org\.quiltmc:quilt-loader:(.+)$/,
    neoforge: /^net\.neoforged:neoforge:(.+)$/,
    forge: /^net\.minecraftforge:forge:(.+)$/,
  }
  const pattern = patterns[loader]
  if (!pattern) return ''
  for (const name of libraryNames(profile)) {
    const found = pattern.exec(name)
    if (found) return version && found[1].startsWith(version + '-') ? found[1].slice(version.length + 1) : found[1]
  }
  return ''
}

async function scanRoot(dir) {
  const versionsDir = path.join(dir, 'versions')
  const folders = await childDirectories(versionsDir, MAX_VERSIONS_PER_ROOT)
  const profiles = new Map()
  for (const folder of folders) {
    // PCL 用 .pclignore 标记还在安装中的半成品版本
    if (await fs.stat(path.join(folder, '.pclignore')).catch(() => null)) continue
    const profile = await readVersionProfile(folder)
    if (profile) profiles.set(path.basename(folder), profile)
  }
  const parents = new Set([...profiles.values()]
    .map((profile) => profile.inheritsFrom).filter((id) => typeof id === 'string'))
  const instances = []
  for (const [versionId, profile] of profiles) {
    if (parents.has(versionId)) continue
    const chain = []
    let cursor = versionId
    for (let depth = 0; depth < 8 && profiles.has(cursor); depth += 1) {
      const current = profiles.get(cursor)
      chain.push(current)
      cursor = typeof current.inheritsFrom === 'string' ? current.inheritsFrom : undefined
    }
    if (!chain.length) continue
    const base = chain[chain.length - 1]
    // PCL/HMCL 等启动器会把版本 JSON 合并，此时靠 clientVersion 或最上层档案还原真实版本号
    const version = chain.map((part) => part.clientVersion).find((value) => typeof value === 'string' && value) ||
      (typeof base.id === 'string' && base.id ? base.id : versionId) ||
      (typeof base.jar === 'string' && base.jar ? base.jar : versionId)
    let loader = { loader: 'vanilla', loaderVersion: '' }
    for (const part of chain) {
      const detected = profileLoader(part, version)
      if (detected.loader !== 'vanilla') {
        loader = { loader: detected.loader, loaderVersion: detected.loaderVersion || '' }
        break
      }
    }
    if (loader.loader === 'vanilla') {
      for (const part of chain) {
        const guessed = guessLoader(part)
        if (guessed !== 'vanilla') {
          loader = { loader: guessed, loaderVersion: guessLoaderVersion(part, guessed, version) }
          break
        }
      }
    }
    const dirs = await fs.readdir(path.join(versionsDir, versionId), { withFileTypes: true }).catch(() => [])
    const names = new Set(dirs.filter((entry) => entry.isDirectory()).map((entry) => entry.name))
    instances.push({
      versionId,
      name: versionId,
      version,
      ...loader,
      isolated: isolatedMarkers.some((marker) => names.has(marker)),
    })
  }
  return instances.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
}

// 只探测主流启动器的默认位置，不做全盘搜索
function knownGameDirCandidates(context) {
  const { appData, localAppData, home, desktop, downloads, shortcuts = [] } = context
  const list = [
    { path: path.join(appData, '.minecraft'), label: '官方版 .minecraft' },
    { path: path.join(appData, 'PrismLauncher', 'instances'), label: 'Prism Launcher' },
    { path: path.join(localAppData, 'PrismLauncher', 'instances'), label: 'Prism Launcher' },
    { path: path.join(appData, 'ModrinthApp', 'projects'), label: 'Modrinth App' },
    { path: path.join(appData, 'MultiMC', 'instances'), label: 'MultiMC' },
    { path: path.join(appData, 'hmcl'), label: 'HMCL' },
    { path: path.join(home, '.minecraft'), label: '用户目录 .minecraft' },
    { path: path.join(desktop, '.minecraft'), label: '桌面 .minecraft' },
    { path: path.join(downloads, '.minecraft'), label: '下载目录 .minecraft' },
  ]
  for (const target of shortcuts) {
    list.push({ path: path.join(path.dirname(String(target || '')), '.minecraft'), label: 'PCL2' })
  }
  const seen = new Set()
  return list.filter((item) => {
    const key = item.path.toLowerCase().replace(/[\\/]+$/, '')
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

async function countVersions(root) {
  const entries = await fs.readdir(path.join(root, 'versions'), { withFileTypes: true }).catch(() => [])
  return entries.filter((entry) => entry.isDirectory() && !entry.name.startsWith('.')).length
}

// 安装前确认真的能写：权限、只读挂载、同步盘占用都会在这里暴露
async function probeWritable(dir) {
  const probe = path.join(dir, '.pizza-probe-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8))
  try {
    await fs.writeFile(probe, 'probe')
    await fs.rm(probe, { force: true })
    return { writable: true }
  } catch (error) {
    await fs.rm(probe, { force: true }).catch(() => {})
    return { writable: false, error: String(error?.code || error?.message || error) }
  }
}

// 根级已有 mods/saves 等 = HMCL 式共享约定；否则按 PCL 式版本隔离约定
async function rootUsesSharedData(dir) {
  return existsAny(dir, isolatedMarkers)
}

module.exports = { detectGameDir, scanRoot, isMinecraftRoot, knownGameDirCandidates, countVersions, probeWritable, rootUsesSharedData }

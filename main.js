const { app, BrowserWindow, Menu, ipcMain, dialog, shell, clipboard, nativeImage, nativeTheme, session } = require('electron')
const fs = require('node:fs/promises')
const { appendFileSync, writeFileSync, renameSync, realpathSync } = require('node:fs')
const { spawn } = require('node:child_process')
const path = require('node:path')
const os = require('node:os')
const net = require('node:net')
const { fileURLToPath } = require('node:url')
const { randomUUID, createHash } = require('node:crypto')
const { exists, atomicWrite, readJson, archive, inside, filename, json, httpsUrl } = require('./files')
const { archiveArtwork, instanceArtwork, projectIconCache, readModMetadata } = require('./artwork')
const { modProjectArtwork } = require('./mod-artwork')
const { Game, loaders, splitArguments, serverAddress, versionOrder } = require('./game')
const { launchDefaults, launchChoices, migrateLaunchSettings, memoryLimit, memoryInfo, defaultIsolation } = require('./launch-settings')
const { Jobs, describe, isActiveJob } = require('./jobs')
const accounts = require('./accounts')
const { makeSkinLibrary, littleSkinSearch, littleSkinPageCount, serveOfflineSkin, mojangSkinUrl } = require('./skin-library')
const content = require('./content')
const { curseForgeJson, curseId } = require('./resource-api')
const { isValidWikiUrl } = require('./resource-i18n')
const { LocalPacks, availableName, compatible, normalize } = require('./local-packs')
const { readServers, changeServers, queryServerStatus } = require('./server-list')
const { latestWorld, worldFile, instanceWorlds } = require('./home-play')
const { searchPublicServers, publicServerDetails, isPublicServerUrl } = require('./public-servers')
const { createNewsCache, newsArticleUrl } = require('./news')
const { createAppUpdater, GITHUB_REPO_URL, GITHUB_RELEASES_PAGE } = require('./app-updater')
const { resolveDataRoot } = require('./data-root')
const { detectGameDir, scanRoot, knownGameDirCandidates, countVersions, probeWritable, rootUsesSharedData } = require('./game-dirs')
const launcherPage = 'index.html'
const customWindowControls = process.platform === 'win32'

app.setName('PIZZA')
app.setPath('userData', resolveDataRoot({
  override: process.env.MC_LAUNCHER_DATA,
  packaged: app.isPackaged,
  portableExeFile: process.env.PORTABLE_EXECUTABLE_FILE,
  execPath: process.execPath,
  appData: app.getPath('appData'),
}))
// 引擎缓存体积大且只对本机有意义，放 LocalAppData，不随便携目录或漫游配置走
app.setPath('sessionData', path.join(process.env.LOCALAPPDATA || app.getPath('appData'), 'MC Launcher'))
const root = app.getPath('userData')
const skins = makeSkinLibrary(root, nativeImage)
const stateFile = path.join(root, 'launcher.json')
const queueFile = path.join(root, 'download-queue.json')
const logs = path.join(root, 'logs')
const logFile = path.join(logs, 'launcher.log')
const defaults = {
  java: '', ...launchDefaults,
  theme: 'light', background: 'glass', bgMotion: 'drs', navPosition: 'top', accent: 'papaya', homeTitle: '',
  onboardingDone: false,
  source: 'official', threads: 64, checkUpdates: true, updateFeed: '',
  gameDirs: [], installRoot: '',
  microsoftClientId: process.env.MC_MICROSOFT_CLIENT_ID || 'e88494fa-fb37-48b8-ae66-77f0016a8e7a',
}
const links = {
  help: 'https://help.minecraft.net/hc/zh-cn',
  optifine: 'https://optifine.net/downloads',
  microsoft: 'https://www.microsoft.com/link',
  github: GITHUB_REPO_URL,
  releases: GITHUB_RELEASES_PAGE,
}
let win
let state
let saving = Promise.resolve()
let updateInfo = null
let packUpdates = new Map()
let microsoftLogin = null
let launching = false
let launchingInstance = null
const removingInstances = new Set()
const serverWrites = new Map()
const hiddenGames = new Set()
let stateSequence = 0
let progressTimer
let pendingProgress
const jobs = new Jobs(() => state.settings.threads)
const game = new Game(root, () => state.settings, log, push, installedMinecraftRoots)
const projectIcon = projectIconCache(path.join(game.cache, 'project-icons'))
const news = createNewsCache(path.join(game.cache, 'news.json'))
const projectModIcon = modProjectArtwork(projectIcon)
const appUpdater = createAppUpdater({
  app,
  getSettings: () => state?.settings,
  log,
  onChange: (next) => {
    updateInfo = next
    push()
  },
})
const localPacks = new LocalPacks(game, () => state.instances.map((item) => ({
  ...item, running: item.id === launchingInstance || removingInstances.has(item.id) || localPacks.blocked.has(item.id) ||
    game.running.has(game.gamePath(item)),
})), installedMinecraftRoots)
let gameDirViews = []
let gameDirHints = []
let externalInstances = []

function pathKey(value) {
  return process.platform === 'win32' ? value.toLowerCase().replace(/[\\/]+$/, '') : value.replace(/[\\/]+$/, '')
}

function dirIdFor(pathValue) {
  // 由路径推导，保证同一目录重复扫描时外部实例 id 不变
  return createHash('sha1').update(pathKey(path.resolve(pathValue))).digest('hex').slice(0, 8)
}

function registeredGameDirs() {
  const seen = new Set()
  const list = []
  for (const item of Array.isArray(state?.settings.gameDirs) ? state.settings.gameDirs : []) {
    const folder = typeof item?.path === 'string' && path.isAbsolute(item.path) ? path.resolve(item.path) : ''
    if (!folder || seen.has(pathKey(folder))) continue
    seen.add(pathKey(folder))
    list.push({
      id: typeof item.id === 'string' && item.id ? item.id : dirIdFor(folder),
      path: folder,
      label: String(item.label || path.basename(path.dirname(folder)) || path.basename(folder) || folder).slice(0, 40),
    })
  }
  return list
}

function externalIdSuffix(value) {
  const clean = String(value).replace(/[^a-zA-Z0-9._+-]/g, '-').slice(0, 60)
  // 中文名等被替换掉字符时补一段散列，避免不同版本撞同一个 id
  return clean === String(value) ? clean : clean + '-' + createHash('sha1').update(String(value)).digest('hex').slice(0, 4)
}

async function scanGameDirs() {
  const own = pathKey(root)
  const views = []
  for (const dir of registeredGameDirs()) {
    if (pathKey(dir.path) === own) {
      views.push({ ...dir, error: '这是本启动器的数据目录' })
      continue
    }
    let detected
    try {
      detected = await detectGameDir(dir.path)
    } catch {
      views.push({ ...dir, error: '无法读取该目录' })
      continue
    }
    if (!detected) {
      // 空目录也是合法安装目标（安装时才创建 versions），只有读不了才算错误
      const entries = await fs.readdir(dir.path).catch(() => null)
      if (!entries) views.push({ ...dir, error: '无法读取该目录' })
      else views.push({ ...dir, kind: 'empty', shared: false, groups: [] })
      continue
    }
    const groups = []
    for (const folder of detected.roots) {
      groups.push({ path: folder, name: path.basename(folder), instances: await scanRoot(folder).catch(() => []) })
    }
    const shared = detected.kind === 'root' ? await rootUsesSharedData(dir.path) : undefined
    views.push({ ...dir, kind: detected.kind, shared, groups })
  }
  gameDirViews = views
  game.knownRuntimeFolders = null
  refreshExternalInstances()
  return views
}

function refreshExternalInstances() {
  const hidden = new Set(Array.isArray(state?.hiddenExternal) ? state.hiddenExternal : [])
  const overrides = state?.externalSettings && typeof state.externalSettings === 'object' ? state.externalSettings : {}
  const used = new Set(state?.instances.map((item) => item.id) || [])
  const list = []
  for (const dir of gameDirViews) {
    for (const group of dir.groups || []) {
      const shared = group.path === dir.path
      for (const item of group.instances) {
        // 实例 id 会用作日志文件名，必须避免出现 Windows 非法字符
        let id = ['ext', dir.id, shared ? '' : path.basename(group.path), item.versionId]
          .filter(Boolean).map(externalIdSuffix).join('-')
        if (used.has(id)) id += '-' + (used.size + 1)
        used.add(id)
        if (hidden.has(id)) continue
        const extra = overrides[id] && typeof overrides[id] === 'object' ? overrides[id] : {}
        list.push({
          id, external: true, dirId: dir.id, dirPath: group.path, dirLabel: dir.label, dirShared: shared,
          profile: item.versionId, name: String(extra.name || item.name).slice(0, 60) || item.name,
          version: item.version, loader: item.loader, loaderVersion: item.loaderVersion,
          isolation: typeof extra.isolation === 'boolean' ? extra.isolation : item.isolated,
          java: typeof extra.java === 'string' ? extra.java : '',
          jvm: typeof extra.jvm === 'string' ? extra.jvm : '',
          gameArgs: typeof extra.gameArgs === 'string' ? extra.gameArgs : '',
          memory: Number(extra.memory) > 0 ? Number(extra.memory) : 0,
          joinServer: typeof extra.joinServer === 'string' ? extra.joinServer : '',
          played: extra.played, playtimeMs: Number(extra.playtimeMs) || 0, recentPlay: extra.recentPlay,
        })
      }
    }
  }
  externalInstances = list
}

function gameDirSummary() {
  return gameDirViews.map(({ id, path: folder, label, error, kind, shared, groups }) => ({
    id, path: folder, label, error, kind, shared,
    count: groups?.reduce((total, group) => total + group.instances.length, 0) || 0,
    roots: groups?.length || 0,
  }))
}

function allInstances() {
  return state.instances.concat(externalInstances)
}

function gameDirCandidates() {
  const shortcuts = []
  for (const shortcut of ['Plain Craft Launcher 2.lnk', 'PCL2.lnk']) {
    try {
      shortcuts.push(shell.readShortcutLink(path.join(app.getPath('desktop'), shortcut)).target)
    } catch {
      // 本机可能没有安装 PCL
    }
  }
  return knownGameDirCandidates({
    appData: app.getPath('appData'),
    localAppData: process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
    home: os.homedir(),
    desktop: app.getPath('desktop'),
    downloads: app.getPath('downloads'),
    shortcuts,
  })
}

async function detectKnownGameDirs() {
  const registered = new Set(registeredGameDirs().map((item) => pathKey(item.path)))
  const hints = []
  for (const item of gameDirCandidates()) {
    const key = pathKey(item.path)
    if (registered.has(key) || key === pathKey(root)) continue
    const detected = await detectGameDir(item.path).catch(() => null)
    if (!detected) continue
    let count = 0
    for (const folder of detected.roots) count += await countVersions(folder)
    if (!count) continue
    hints.push({ path: item.path, label: item.label, roots: detected.roots.length, count })
    if (hints.length >= 8) break
  }
  return hints
}

async function mountGameDirs(items) {
  const fresh = []
  for (const item of items) {
    const folder = path.resolve(String(item?.path || ''))
    if (!await detectGameDir(folder).catch(() => null)) continue
    if (registeredGameDirs().some((row) => pathKey(row.path) === pathKey(folder))) continue
    if (fresh.some((row) => pathKey(row.path) === pathKey(folder))) continue
    fresh.push({
      id: dirIdFor(folder), path: folder,
      label: String(item.label || path.basename(folder) || folder).slice(0, 40),
      addedAt: new Date().toISOString(),
    })
  }
  if (fresh.length) {
    await commit((st) => { st.settings.gameDirs = [...registeredGameDirs(), ...fresh] })
    await scanGameDirs()
  }
  gameDirHints = await detectKnownGameDirs().catch(() => gameDirHints)
  push()
  return gameDirSummary()
}

function setExternalOverride(id, mutate) {
  return commit((st) => { patchInstance(st, id, mutate) })
}

function patchInstance(data, id, mutate) {
  const row = data.instances.find((item) => item.id === id)
  if (row) {
    mutate(row)
    return
  }
  const records = data.externalSettings && typeof data.externalSettings === 'object' ? data.externalSettings : {}
  const entry = { ...(records[id] || {}) }
  mutate(entry)
  records[id] = entry
  data.externalSettings = records
}

function installedMinecraftRoots() {
  const reuseFlag = '--reuse-minecraft='
  const extra = process.argv.filter((value) => value.startsWith(reuseFlag))
    .map((value) => value.slice(reuseFlag.length)).filter((folder) => path.isAbsolute(folder))
  const roots = [path.join(app.getPath('appData'), '.minecraft'), ...extra]
  for (const dir of gameDirViews) {
    roots.push(dir.path, ...(dir.groups || []).map((group) => group.path))
  }
  if (process.platform === 'win32') {
    for (const label of ['Plain Craft Launcher 2.lnk', 'PCL2.lnk']) {
      try {
        const { target } = shell.readShortcutLink(path.join(app.getPath('desktop'), label))
        roots.push(path.join(path.dirname(target), '.minecraft'))
      } catch {
        // The launcher may not be installed on this machine.
      }
    }
  }
  return [...new Set(roots)]
}

function log(message) {
  try {
    appendFileSync(logFile, `[${new Date().toISOString()}] ${message}\n`, 'utf8')
  } catch (error) {
    console.error(describe(error))
  }
}

function commit(update) {
  const transaction = saving.then(async () => {
    const next = structuredClone(state)
    update(next)
    await atomicWrite(stateFile, JSON.stringify(next, null, 2))
    state = next
    refreshExternalInstances()
    push()
  })
  saving = transaction.catch(() => {})
  return transaction
}

function snapshot() {
  const { skinLibrary, ...publicState } = state
  return {
    ...publicState, accounts: state.accounts.map(({ secret, syncedSkinUrl, ...account }) => account),
    instances: state.instances.map(({ pack, packBackup, ...item }) => {
      const available = packUpdates.get(item.id)
      const packUpdate = available && pack?.releaseId === available.releaseId && pack.project === available.project &&
        pack.platform === available.platform && !hasInstanceJob(item.id)
        ? { versionId: available.versionId, number: available.number } : undefined
      const directory = game.gamePath(item)
      const active = game.running.get(directory)
      const running = active?.instance === item.id && Boolean(active.process)
      return { ...item, directory, running, stopping: running && active.stopping === true,
        playStartedAt: running ? active.startedAt : null,
        pack: pack && { release: pack.release, format: pack.format, platform: pack.platform,
          project: pack.project, releaseId: pack.releaseId },
        packUpdate, packRecoveryNeeded: localPacks.blocked.has(item.id),
        packBackup: packBackup && { release: packBackup.pack?.release, version: packBackup.version, created: packBackup.created } }
    }).concat(externalInstances.map((item) => {
      const directory = game.gamePath(item)
      const active = game.running.get(directory)
      const running = active?.instance === item.id && Boolean(active.process)
      return { ...item, directory, running, stopping: running && active.stopping === true,
        playStartedAt: running ? active.startedAt : null }
    })),
    gameDirs: gameDirSummary(),
    gameDirHints: state.settings.gameDirHintsDismissed ? [] : gameDirHints,
    jobs: jobs.snapshot(), paused: jobs.paused, sequence: stateSequence, launching,
    updateInfo: updateInfo || appUpdater.getSnapshot(), login: microsoftLogin?.view || null,
    version: app.getVersion(),
    windowMaximized: customWindowControls ? (win?.isMaximized() ?? false) : null,
  }
}

function push() {
  // The full snapshot already includes any progress waiting to be sent.
  clearTimeout(progressTimer)
  progressTimer = pendingProgress = undefined
  if (win && !win.isDestroyed()) {
    stateSequence++
    win.webContents.send('launcher:state', snapshot())
  }
}

function flushJobProgress() {
  const { view, changed } = pendingProgress
  progressTimer = pendingProgress = undefined
  if (!win || win.isDestroyed() || view.status !== 'running') return
  const { id, progress, speed, remaining, detail, transfer } = view
  const steps = [...changed].map((index) => {
    const { progress, speed, remaining } = view.steps[index]
    return { index, progress, speed, remaining }
  })
  win.webContents.send('launcher:job-progress', { sequence: ++stateSequence, id, progress, speed, remaining, detail, transfer, steps })
}

jobs.onProgress = (view, stepIndex) => {
  if (!win || win.isDestroyed()) return
  if (pendingProgress?.view !== view) pendingProgress = { view, changed: new Set() }
  if (stepIndex >= 0) pendingProgress.changed.add(stepIndex)
  progressTimer ??= setTimeout(flushJobProgress, 150)
}

let savedQueue = ''
jobs.onChange = () => {
  const serialized = JSON.stringify(jobs.journal())
  if (serialized !== savedQueue) {
    try {
      writeFileSync(queueFile + '.tmp', serialized, 'utf8')
      renameSync(queueFile + '.tmp', queueFile)
      savedQueue = serialized
    } catch (error) {
      log('保存下载队列失败：' + describe(error))
    }
  }
  push()
}
jobs.onError = (task) => log(`${task.name}失败：${task.detail}`)

function getInstance(id) {
  const found = state.instances.find((item) => item.id === id) ||
    externalInstances.find((item) => item.id === id)
  if (!found) throw Error('请先选择一个已安装实例')
  return found
}

function localInstance(instance) {
  if (instance.external) throw Error('外部游戏目录暂不支持该操作')
  return instance
}

function getAccount(id = state.account) {
  const found = state.accounts.find((item) => item.id === id)
  if (!found) throw Error('请先添加账号')
  return found
}

const skinSyncs = new Map()

function mergeAccountRecord(prev, next) {
  if (!prev) return next
  const sameSkin = Boolean(mojangSkinUrl(prev.skin) && mojangSkinUrl(prev.skin) === mojangSkinUrl(next.skin))
  return {
    ...next,
    ...(sameSkin && prev.localSkin && !next.localSkin ? { localSkin: prev.localSkin } : {}),
    ...(sameSkin && prev.syncedSkinUrl && !next.syncedSkinUrl ? { syncedSkinUrl: prev.syncedSkinUrl } : {}),
  }
}

async function syncMicrosoftAccountSkin(accountId) {
  const account = state.accounts.find((item) => item.id === accountId)
  if (!account || account.type !== 'microsoft') return false
  const url = mojangSkinUrl(account.skin)
  if (!url || account.syncedSkinUrl === url) return false
  const key = account.id + ':' + url
  if (skinSyncs.has(key)) return skinSyncs.get(key)
  const task = (async () => {
    const texture = await skins.remote({
      source: 'microsoft',
      url,
      name: account.name,
      model: account.skinModel,
    })
    const item = await skins.save(texture, {
      name: account.name,
      model: account.skinModel || texture.model,
      source: 'microsoft',
    })
    let added = false
    await commit((st) => {
      const target = st.accounts.find((row) => row.id === accountId)
      if (!target || target.type !== 'microsoft') return
      if (mojangSkinUrl(target.skin) !== url) return
      const library = new Map(st.skinLibrary.map((entry) => [entry.id, entry]))
      if (!library.has(item.id)) {
        library.set(item.id, item)
        st.skinLibrary = [...library.values()]
        added = true
      }
      target.syncedSkinUrl = url
      target.localSkin = { id: item.id, model: item.model }
    })
    return added
  })()
  skinSyncs.set(key, task)
  try {
    return await task
  } finally {
    if (skinSyncs.get(key) === task) skinSyncs.delete(key)
  }
}

async function syncMicrosoftSkins(timeoutMs = 0) {
  const pending = state.accounts.filter((account) => {
    if (account.type !== 'microsoft') return false
    const url = mojangSkinUrl(account.skin)
    return Boolean(url && account.syncedSkinUrl !== url)
  })
  if (!pending.length) return
  const work = Promise.allSettled(pending.map((account) =>
    syncMicrosoftAccountSkin(account.id).catch((error) => {
      log(`同步正版皮肤失败（${account.name}）：${describe(error)}`)
    }),
  ))
  if (!timeoutMs) {
    await work
    return
  }
  let timer
  try {
    await Promise.race([
      work,
      new Promise((resolve) => { timer = setTimeout(resolve, timeoutMs) }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

async function changeAccount(account, select = false) {
  await commit((data) => {
    const i = data.accounts.findIndex((row) => row.id === account.id)
    if (i < 0) {
      if (!select) return
      data.accounts.push(account)
    } else data.accounts[i] = mergeAccountRecord(data.accounts[i], account)
    if (select) data.account = account.id
  })
  if (account.type === 'microsoft') {
    void syncMicrosoftAccountSkin(account.id).catch((error) => log(`同步正版皮肤失败（${account.name}）：${describe(error)}`))
  }
}

function recordSkins(items) {
  return commit((st) => {
    const library = new Map(st.skinLibrary.map((item) => [item.id, item]))
    for (const item of items) if (!library.has(item.id)) library.set(item.id, item)
    st.skinLibrary = [...library.values()]
  })
}

async function applyPlayerSkin({ accountId, id, model }) {
  const player = getAccount(accountId)
  if (id === null && player.type === 'offline') {
    return commit((st) => {
      const account = st.accounts.find((item) => item.id === player.id)
      if (!account) throw Error('账号已移除')
      delete account.localSkin
    })
  }
  if (!state.skinLibrary.some((item) => item.id === id)) throw Error('请先导入皮肤')
  const texture = await skins.readLocal(id)
  const selectedModel = texture.height === 64 && model === 'slim' ? 'slim' : 'classic'
  let refresh
  let uploaded
  try {
    if (player.type === 'offline') await accounts.agentFor(root)
    else {
      uploaded = await accounts.updateSkin(player, (updated) => {
        refresh = commit((st) => {
          const account = st.accounts.find((item) => item.id === player.id)
          if (account) Object.assign(account, updated)
        })
      }, texture.bytes, selectedModel === 'slim')
    }
  } finally {
    await refresh
  }
  await commit((st) => {
    const account = st.accounts.find((item) => item.id === player.id)
    if (!account) throw Error('账号已移除')
    if (!st.skinLibrary.some((item) => item.id === id)) throw Error('皮肤已从皮肤库移除')
    account.localSkin = { id, model: selectedModel }
    if (uploaded) {
      Object.assign(account, uploaded)
      const url = mojangSkinUrl(uploaded.skin)
      if (url) account.syncedSkinUrl = url
    }
  })
}

function hasInstanceJob(id) {
  return jobs.items.some((item) => item.key?.endsWith('/' + id) && isActiveJob(item.view))
}

async function newInstance(instance, suggestName = false) {
  await commit((data) => {
    if (data.instances.some(({ id }) => id === instance.id)) return
    const used = data.instances.map((item) => item.name)
    if (used.some((name) => normalize(name) === normalize(instance.name))) {
      if (!suggestName) throw Error(`实例名称已存在，可改为「${availableName(instance.name, used)}」`)
      instance = { ...instance, name: availableName(instance.name, [...used, ...reservedNames()]) }
    }
    data.instances.push(instance)
    data.selected = instance.id
  })
  return instance.id
}

function reservedNames() {
  return jobs.items.filter(({ descriptor, view }) => descriptor?.reservedName && isActiveJob(view))
    .map(({ descriptor }) => descriptor.reservedName)
}

function validateInstanceName(name) {
  const used = [...state.instances.map((item) => item.name), ...localPacks.reserved, ...reservedNames()]
  if (used.some((candidate) => normalize(candidate) === normalize(name))) {
    throw Error(`实例名称已存在，可改为「${availableName(name, used)}」`)
  }
}

function stopMicrosoft() {
  const login = microsoftLogin
  if (!login || !['starting', 'waiting', 'verifying'].includes(login.view.status)) return
  login.controller.abort()
  Object.assign(login.view, { status: 'cancelled', code: undefined, expires: undefined })
  push()
}

async function startMicrosoft({ clientId, mode }) {
  if (!['browser', 'device'].includes(mode)) throw Error('登录方式无效')
  if (microsoftLogin?.view.status === 'saving') throw Error('正在保存账号，请稍候')
  stopMicrosoft()
  const controller = new AbortController()
  const login = { controller, view: { id: randomUUID(), mode, status: 'starting' } }
  microsoftLogin = login
  push()
  const signal = controller.signal
  const current = () => microsoftLogin === login && !signal.aborted
  try {
    const applicationId = String(clientId || state.settings.microsoftClientId || defaults.microsoftClientId).trim()
    if (!applicationId) throw Error('启动器尚未配置 Microsoft 应用 ID')
    const auth = await accounts.beginMicrosoft(applicationId, mode, signal)
    if (!current()) return
    login.link = mode === 'browser' ? auth.url : auth.verification
    Object.assign(login.view, { status: 'waiting', code: auth.data?.user_code, expires: auth.until })
    push()
    if (mode === 'browser') await shell.openExternal(login.link)
    const account = await accounts.finishMicrosoft(auth, signal, () => {
      if (!current()) return
      Object.assign(login.view, { status: 'verifying', code: undefined, expires: undefined })
      push()
    })
    if (!current()) return
    login.view.status = 'saving'
    push()
    await commit((st) => {
      const existing = st.accounts.findIndex((item) => item.id === account.id)
      if (existing === -1) st.accounts.push(account)
      else st.accounts[existing] = mergeAccountRecord(st.accounts[existing], account)
      st.account = account.id
      st.settings.microsoftClientId = account.clientId
    })
    void syncMicrosoftAccountSkin(account.id).catch((error) => log(`同步正版皮肤失败（${account.name}）：${describe(error)}`))
    Object.assign(login.view, { status: 'done', account: account.name })
    push()
  } catch (error) {
    if (!current()) return
    controller.abort()
    Object.assign(login.view, { status: 'failed', error: describe(error), code: undefined, expires: undefined })
    push()
  }
}

function targetRevision(target) {
  return { id: target.id, profile: target.profile, updateId: target.pack?.updateId, backupId: target.packBackup?.id }
}

function packUpdateTarget(target) {
  const current = mutable(getInstance(target.id), true)
  if (current.isolation === false || current.profile !== target.profile || current.pack?.updateId !== target.updateId ||
      (target.backupId && current.packBackup?.id !== target.backupId)) {
    throw Error('目标实例已经变化，请重新打开整合包版本')
  }
  return current
}

function savePackUpdate(id, revision) {
  return commit((st) => {
    const instance = st.instances.find((item) => item.id === id)
    if (!instance) throw Error('实例已被移除')
    Object.assign(instance, revision)
  })
}

function linkedPack(id) {
  const instance = getInstance(id)
  if (!instance.pack?.project || !['curseforge', 'modrinth'].includes(instance.pack.platform)) {
    throw Error('此整合包没有已核实的在线来源')
  }
  return instance.pack
}

async function confirmLocalPack(selection) {
  const record = localPacks.previews.get(selection.id)
  if (!record) throw Error('该预览已失效，请重新选择文件')
  if (record.task) return record.task
  if (record.confirming) return record.confirming
  const transaction = (async () => {
    const isUpdate = selection.action === 'update'
    if (!isUpdate && selection.action !== 'new') throw Error('无效的导入操作')
    const target = isUpdate ? mutable(getInstance(selection.target)) : null
    if (target?.dirPath) throw Error('导入目录中的整合包暂不支持更新')
    if (target && (hasInstanceJob(target.id) || !compatible(target, record.plan, record.source) ||
        (!record.source && !selection.confirmUnknown))) throw Error('请确认来源和实例兼容性，或改为新建实例')
    const name = target?.name || String(selection.name || '').trim()
    if (!target && (!name || name.length > 60)) throw Error('请输入 1–60 字的实例名称')
    const { dir, isolationMode, sharedConvention } = await resolveInstallDir(selection)
    await localPacks.verify(record)
    if (!target) {
      validateInstanceName(name)
      localPacks.reserved.add(name)
    } else {
      if (hasInstanceJob(target.id)) throw Error('此实例正在使用，请稍后重试')
      packUpdateTarget(targetRevision(target))
    }
    const { id, file, label, stamp, hash, source } = record
    const descriptor = { kind: 'local-pack', record: { id, file, label, stamp, hash, source }, name,
      target: target && targetRevision(target),
      reservedName: target ? undefined : name, instanceId: randomUUID(), dir, isolationMode, sharedConvention }
    const { run, dispose } = resolveJob(descriptor)
    record.task = jobs.add(`${target ? '更新' : '导入'} ${name}`, run,
      target ? 'import-update/' + target.id : 'local-pack/' + id,
      { name, format: record.plan.format, action: selection.action }, dispose, descriptor)
    return record.task
  })()
  record.confirming = transaction
  try {
    return await transaction
  } finally {
    record.confirming = null
  }
}

async function pickFile(name, extensions, multiple = false) {
  const choose = await dialog.showOpenDialog(win, {
    filters: [{ name, extensions }], properties: multiple ? ['openFile', 'multiSelections'] : ['openFile'],
  })
  return choose.canceled ? [] : choose.filePaths
}

async function saveFile(defaultPath, name, extension) {
  const result = await dialog.showSaveDialog(win, { defaultPath, filters: [{ name, extensions: [extension] }] })
  return result.canceled ? null : result.filePath
}

async function openPath(file, folder = false) {
  if (folder) await fs.mkdir(file, { recursive: true })
  if (!await exists(file)) throw Error('文件尚未生成')
  const error = await shell.openPath(file)
  if (error) throw Error(error)
}

async function openTextFile(file) {
  if (!await exists(file)) throw Error('文件尚未生成')
  if (process.platform === 'win32' && /\.log$/i.test(file)) {
    const child = spawn('notepad.exe', [file], { detached: true, stdio: 'ignore', windowsHide: false })
    child.unref()
    return
  }
  const error = await shell.openPath(file)
  if (error) shell.showItemInFolder(file)
}

async function readTail(file, maxBytes = 65536) {
  const handle = await fs.open(file)
  try {
    const size = (await handle.stat()).size
    const buffer = Buffer.alloc(Math.min(maxBytes, size))
    await handle.read(buffer, 0, buffer.length, size - buffer.length)
    return buffer.toString('utf8')
  } finally {
    await handle.close()
  }
}

async function dirBytes(target) {
  let total = 0
  const stat = await fs.lstat(target).catch(() => null)
  if (!stat) return 0
  if (stat.isFile()) return stat.size
  if (!stat.isDirectory()) return 0
  const entries = await fs.readdir(target, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    const full = path.join(target, entry.name)
    if (entry.isDirectory()) total += await dirBytes(full)
    else if (entry.isFile()) total += (await fs.stat(full).catch(() => null))?.size || 0
  }
  return total
}

function installTarget(data) {
  if (!data.dirId && !data.dirPath) return {}
  const dirs = registeredGameDirs()
  const row = data.dirId ? dirs.find((item) => item.id === data.dirId)
    : dirs.find((item) => pathKey(item.path) === pathKey(path.resolve(String(data.dirPath))))
  if (!row) throw Error('安装目录未添加，请先在游戏目录中添加')
  return { dirPath: row.path, dirId: row.id }
}

async function resolveInstallDir(data) {
  const dir = installTarget(data)
  const explicit = launchChoices.defaultIsolation.includes(data.isolationMode) ? data.isolationMode : ''
  if (!dir.dirPath) return { dir, isolationMode: explicit || state.settings.defaultIsolation, sharedConvention: false }
  const probe = await probeWritable(dir.dirPath)
  if (!probe.writable) throw Error('安装目录不可写（' + probe.error + '），请检查权限或同步盘占用')
  const sharedConvention = await rootUsesSharedData(dir.dirPath)
  return { dir, isolationMode: explicit || (sharedConvention ? 'shared' : 'all'), sharedConvention }
}

async function enqueueInstall(data, old, server, label) {
  if (!loaders.includes(data.loader)) throw Error('加载器无效')
  const { dir, isolationMode } = await resolveInstallDir(data)
  const instance = old || game.newInstance({ ...data, ...dir })
  if (old && game.running.has(game.gamePath(old))) throw Error('请先退出游戏')
  if (!old) validateInstanceName(instance.name)
  const descriptor = { kind: 'game', instance, repair: !!old, data, server, isolationMode,
    reservedName: old ? undefined : instance.name }
  return jobs.add(label || (old ? `修复 ${instance.name}` : `安装 ${instance.name}`), resolveJob(descriptor).run,
    old ? 'repair/' + old.id : 'install/' + normalize(instance.name), undefined, undefined, descriptor)
}

function enqueueVerify(instance) {
  if (game.running.has(game.gamePath(instance))) throw Error('请先退出游戏')
  const descriptor = { kind: 'verify', instance }
  return jobs.add(`补齐 ${instance.name} 的缺失文件`, resolveJob(descriptor).run,
    'verify/' + instance.id, undefined, descriptor)
}

function resolveJob(descriptor) {
  const { kind, data, instance, repair, instanceId, target, name, server } = descriptor
  const alreadyInstalled = (id) => state.instances.some((item) => item.id === id)
  if (kind === 'verify') return { run: async (job) => {
    const result = await game.verify(mutable(getInstance(instance.id), true), job)
    log(`补齐 ${instance.name}：下载 ${result.repaired} 个文件，保留已有 ${result.kept} 个`)
    return instance.id
  } }
  if (kind === 'game') return { run: async (job) => {
    if (!repair && alreadyInstalled(instance.id)) return instance.id
    const current = repair ? mutable(getInstance(instance.id), true) : null
    const installed = await game.install({ ...data, dirPath: instance.dirPath, java: current?.java }, job)
    await job.checkpoint()
    await fs.mkdir(instance.dirPath ? game.gamePath(instance) : game.instanceRoot(instance.id), { recursive: true })
    if (repair) await commit((st) => Object.assign(st.instances.find(({ id }) => id === instance.id), { loader: data.loader, ...installed }))
    else {
      if (server) await savePublicServer(instance.id, server)
      await newInstance({ ...instance, ...installed,
        isolation: !!server || defaultIsolation(descriptor.isolationMode, instance.loader, installed.versionType) })
    }
    log(`已安装 ${instance.name}`)
    return instance.id
  } }
  if (kind === 'resource') return { run: (job) =>
    content.installProject(game, mutable(getInstance(data.instance), true), data, job) }
  if (kind === 'online-pack') return { dispose: target ? () => content.discardPackStage(game, instanceId) : undefined, run: async (job) => {
    if (!target && alreadyInstalled(instanceId)) return instanceId
    if (target && getInstance(target.id).pack?.updateId === instanceId) {
      await content.discardPackStage(game, instanceId)
      return target.id
    }
    const current = target ? packUpdateTarget(target) : null
    const file = await content.getPack(game, data, job)
    const reuseRoots = state.instances.filter(({ pack }) => pack?.platform === data.platform && pack.project === data.id)
      .map((entry) => game.gamePath(entry))
    const source = { platform: data.platform, project: data.id, releaseId: data.versionId }
    return content.importPack(game, file, job, async (incoming, step) => {
      if (current) {
        const active = packUpdateTarget(target)
        if (active.pack?.platform !== source.platform || active.pack?.project !== source.project ||
            !active.pack.managed || active.pack.format !== incoming.pack.format) {
          throw Error('所选整合包和这个实例的来源不匹配')
        }
        await localPacks.updateInstance(active, incoming, step, (replacement) => savePackUpdate(active.id, replacement),
          data.versionId === active.pack.releaseId)
        return active.id
      }
      if (server) await savePublicServer(incoming.id, server)
      return newInstance(incoming, true)
    }, {
      instanceId, reuseRoots, source, optionalDefaults: current?.pack?.selectedOptional, updating: Boolean(target),
      dirPath: descriptor.dir?.dirPath, dirId: descriptor.dir?.dirId,
      isolationMode: descriptor.isolationMode, sharedConvention: descriptor.sharedConvention,
    })
  } }
  if (kind === 'restore-pack') return { run: async (job) => {
    if (getInstance(target.id).pack?.updateId === instanceId) return target.id
    const current = packUpdateTarget(target)
    await localPacks.restoreInstance(current, instanceId, job, (replacement) => savePackUpdate(current.id, replacement))
    return current.id
  } }
  if (kind === 'local-pack') {
    const record = localPacks.previews.get(descriptor.record.id) || localPacks.savedRecord(descriptor.record)
    const action = target ? 'update' : 'new'
    return {
      dispose: async () => {
        if (target) await content.discardPackStage(game, instanceId)
        await localPacks.release(record, action, name)
      },
      run: async (job) => {
        if (!target && alreadyInstalled(instanceId)) return instanceId
        if (target && getInstance(target.id).pack?.updateId === instanceId) {
          await content.discardPackStage(game, instanceId)
          await localPacks.release(record, action, name)
          return target.id
        }
        const current = target && packUpdateTarget(target)
        return localPacks.run(record, job, action, name, async (incoming, step) => {
          if (!target) return newInstance(incoming)
          const active = packUpdateTarget(target)
          if (!compatible(active, record.plan, record.source)) throw Error('目标实例已变化，请重新预览')
          await localPacks.updateInstance(active, incoming, step, (replacement) => savePackUpdate(active.id, replacement),
            Boolean(record.source?.releaseId && active.pack.releaseId === record.source.releaseId))
          return active.id
        }, instanceId, current, descriptor.dir?.dirPath
          ? { ...descriptor.dir, isolationMode: descriptor.isolationMode, sharedConvention: descriptor.sharedConvention }
          : undefined)
      },
    }
  }
  return null
}

const folders = { mod: 'mods', resourcepack: 'resourcepacks', shader: 'shaderpacks',
  saves: 'saves', screenshots: 'screenshots', root: '' }
function folderPath(instance, folder) {
  if (!Object.hasOwn(folders, folder)) throw Error('未知实例文件夹')
  return path.join(game.gamePath(instance), folders[folder])
}

function mutable(instance, updating = false) {
  if (game.running.has(game.gamePath(instance)) || launchingInstance === instance.id) throw Error('请先退出游戏或等待启动完成')
  if (localPacks.blocked.has(instance.id)) throw Error('此实例的整合包更新恢复失败，请查看启动器日志')
  if (removingInstances.has(instance.id)) throw Error('此实例正在删除')
  if (!updating && jobs.items.some((item) => item.key === 'import-update/' + instance.id &&
    isActiveJob(item.view))) throw Error('此实例正在更新整合包')
  const resource = jobs.current?.descriptor
  if (!updating && resource?.kind === 'resource' &&
      game.gamePath(getInstance(resource.data.instance)) === game.gamePath(instance)) {
    throw Error('此游戏目录正在安装资源，请稍后重试')
  }
  return instance
}

function libraryExtension(type) {
  if (type === 'mod') return /\.jar(?:\.disabled)?$/i
  if (type === 'resourcepack' || type === 'shader') return /\.zip(?:\.disabled)?$/i
  throw Error('未知文件类型')
}

async function installedResource(folder, type, name) {
  if (!libraryExtension(type).test(filename(name))) throw Error('文件类型无效')
  const file = inside(folder, name)
  const info = await fs.lstat(file).catch((error) => {
    if (error.code !== 'ENOENT') throw error
  })
  if (!info?.isFile()) throw Error('文件已不存在')
  return file
}

const modMetadataCache = new Map()

function cachedModMetadata(folder, name, size, mtimeMs) {
  const key = path.join(folder, name)
  const stamp = size + ':' + mtimeMs
  const cached = modMetadataCache.get(key)
  if (cached?.stamp === stamp) return cached.promise
  const promise = readModMetadata(inside(folder, name))
  modMetadataCache.delete(key)
  modMetadataCache.set(key, { stamp, promise })
  if (modMetadataCache.size > 4096) modMetadataCache.delete(modMetadataCache.keys().next().value)
  return promise
}

async function files(id, type) {
  const folder = folderPath(getInstance(id), type)
  const ext = libraryExtension(type)
  const list = await fs.readdir(folder, { withFileTypes: true }).catch((error) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  return Promise.all(list.filter((entry) => entry.isFile() && ext.test(entry.name)).map(async ({ name }) => {
    const { size, mtimeMs } = await fs.stat(inside(folder, name))
    return { name, size, mtimeMs, enabled: !name.toLowerCase().endsWith('.disabled') }
  }))
}

async function modMetadata(id) {
  const folder = folderPath(getInstance(id), 'mod')
  const entries = await files(id, 'mod')
  // Keep directory listing and image reads responsive while inspecting large modpacks.
  let index = 0
  await Promise.all(Array.from({ length: Math.min(entries.length, 8) }, async () => {
    while (index < entries.length) {
      const file = entries[index++]
      file.mods = await cachedModMetadata(folder, file.name, file.size, file.mtimeMs)
    }
  }))
  return entries.map(({ name, mtimeMs, size, mods }) => ({ name, mtimeMs, size, mods }))
}

let optifineFile = ''
const imageFile = path.join(root, 'background.jpg')

async function updateCheck() {
  return appUpdater.check()
}

function endpoint(value) {
  if (!value) return ''
  const url = httpsUrl(value)
  url.hash = ''
  return url.toString()
}

function integer(value, min, max) {
  const number = Number(value)
  if (!Number.isInteger(number) || number < min || number > max) throw Error('数值超出范围')
  return number
}

function sanitizedSetting(key, value) {
  const choices = {
    theme: ['light', 'dark', 'system'], background: ['glass', 'solid', 'image'],
    bgMotion: ['drs', 'matrix', 'aero', 'dual', 'warp', 'static'],
    navPosition: ['top', 'bottom'],
    accent: ['papaya', 'blue', 'green', 'pink', 'orange', 'gray'],
    source: ['official', 'mirror'],
    ...launchChoices,
  }
  if (key === 'accent' && typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)) return value.toLowerCase()
  if (Object.hasOwn(choices, key) && choices[key].includes(value)) return value
  if (key === 'memory') return integer(value, 1, memoryLimit())
  if (key === 'windowWidth' || key === 'windowHeight') return integer(value, 100, 8192)
  if (key === 'threads') return integer(value, 1, 64)
  if (key === 'checkUpdates' || key === 'onboardingDone') return Boolean(value)
  if (key === 'jvm' || key === 'gameArgs') {
    const text = String(value).slice(0, 2000)
    splitArguments(text, key === 'jvm' ? '额外 JVM 参数' : '额外游戏参数')
    return text
  }
  if (key === 'homeTitle') return String(value).trim().slice(0, 60)
  if (key === 'updateFeed') return endpoint(value)
  if (key === 'java' && (value === '' || path.isAbsolute(value))) return value
  if (key === 'installRoot') {
    const text = String(value || '')
    if (!text) return ''
    if (!path.isAbsolute(text)) throw Error('默认安装目录必须是绝对路径')
    return path.resolve(text)
  }
  throw Error('未知设置或无效选项')
}

function gameNotice(title, detail, error = false) {
  if (win && !win.isDestroyed()) win.webContents.send('launcher:notice', { title, detail, error })
}

function quitWhenIdle() {
  const idle = () => !BrowserWindow.getAllWindows().length && !launching && !game.running.size
  if (idle()) void saving.then(() => { if (idle()) app.quit() })
}

async function runGame(id, address, world) {
  if (launching) throw Error('正在启动游戏')
  const instance = getInstance(id)
  mutable(instance)
  if (hasInstanceJob(id)) throw Error('请等此实例的下载任务完成后再启动')
  const visibility = state.settings.launchVisibility
  launching = true
  launchingInstance = id
  push()
  let offlineSkin
  try {
    await serverWrites.get(game.gamePath(instance))?.catch(() => {})
    const destination = world ? undefined : address || instance.joinServer
    const server = destination ? serverAddress(destination).address : undefined
    const player = getAccount()
    const session = await accounts.authorize(player, (account) => {
      void changeAccount(account).catch((error) => log(describe(error)))
    })
    if (player.type === 'offline' && player.localSkin) {
      const texture = await skins.readLocal(player.localSkin.id)
      offlineSkin = await serveOfflineSkin(session.profile, texture, player.localSkin.model)
      session.server = offlineSkin.server
    }
    const startedAt = await game.run(instance, session, {
      server, world, launcherSize: win?.isDestroyed() ? undefined : win?.getContentSize(),
      resolveAgent: (server) => accounts.agentFor(root, server),
      async onExit(code, stopped, playedMs, recent) {
        offlineSkin?.close()
        try {
          await commit((st) => {
            patchInstance(st, instance.id, (item) => {
              item.playtimeMs = (item.playtimeMs || 0) + playedMs
              if (recent && (!item.recentPlay || item.recentPlay.time <= recent.time)) item.recentPlay = recent
            })
          })
        } finally {
          if (hiddenGames.delete(instance.id) && !hiddenGames.size && !win?.isDestroyed()) win?.show()
          if (stopped || code === 0) gameNotice(stopped ? '游戏已结束' : '游戏已退出', instance.name)
          else gameNotice('游戏崩溃', instance.name + ' · 可在工具箱查看崩溃分析', true)
          quitWhenIdle()
        }
      },
    })
    gameNotice('游戏已启动', instance.name)
    await commit((st) => {
      patchInstance(st, instance.id, (item) => { item.played = new Date(startedAt).toISOString() })
    })
    if (game.running.has(game.gamePath(instance)) && !win?.isDestroyed()) {
      if (visibility === 'hide') {
        hiddenGames.add(instance.id)
        win?.hide()
      } else if (visibility === 'minimize') win?.minimize()
    }
  } catch (error) {
    if (!game.running.has(game.gamePath(instance))) offlineSkin?.close()
    throw error
  } finally {
    launching = false
    launchingInstance = null
    push()
    quitWhenIdle()
  }
}

async function crashReport(id) {
  const instance = getInstance(id)
  const gameLogPath = path.join(logs, `game-${instance.id}.log`)
  const crashDir = folderPath(instance, 'crash-reports')
  let latestCrashPath = ''
  if (await exists(crashDir)) {
    const entries = await fs.readdir(crashDir, { withFileTypes: true }).catch(() => [])
    const reports = await Promise.all(
      entries
        .filter((e) => e.isFile() && /^crash-.*\.txt$/i.test(e.name))
        .map(async (e) => {
          const full = path.join(crashDir, e.name)
          const st = await fs.stat(full).catch(() => null)
          return st ? { full, mtimeMs: st.mtimeMs } : null
        }),
    )
    const newest = reports.filter(Boolean).sort((a, b) => b.mtimeMs - a.mtimeMs)[0]
    if (newest) latestCrashPath = newest.full
  }
  const hasGameLog = await exists(gameLogPath)
  if (!hasGameLog && !latestCrashPath) return { finding: '此实例还没有启动日志或崩溃报告。', log: '' }
  const gameTail = hasGameLog ? await readTail(gameLogPath) : ''
  const crashTail = latestCrashPath ? await readTail(latestCrashPath) : ''
  const combined = [crashTail, gameTail].filter(Boolean).join('\n')
  const rules = [
    [/UnsupportedClassVersionError|class file version \d|requires Java \d/i, '游戏需要其他 Java 版本。请在版本设置或启动设置中检查 Java。'],
    [/OutOfMemoryError|Could not reserve enough space|Java heap space/i, '游戏可用内存不足或 Java 无法分配设定的内存，建议调大内存分配。'],
    [/GLFW error|Pixel format not accelerated|Failed to create window|EXCEPTION_ACCESS_VIOLATION|ig75icd64|nvoglv64|atio6axx/i, '图形驱动、OpenGL 初始化失败或本地库崩溃，请尝试更新显卡驱动。'],
    [/Incompatible mods|Mod resolution encountered|Missing or unsupported mandatory dependencies|ModLoadingException|Could not find required mod/i, '检测到 Mod 版本冲突或必需前置依赖缺失。'],
    [/MixinApplyError|MixinTransformerError|NoSuchMethodError|NoClassDefFoundError|ClassNotFoundException/i, '检测到 Mod / Mixin 注入冲突或与当前游戏/加载器版本不兼容。'],
    [/Address already in use/i, '监听端口已被其他程序占用。'],
  ]
  const matched = rules.find(([pattern]) => pattern.test(combined))?.[1]
  const cleanExit = !latestCrashPath && /\bStopping!\b/i.test(gameTail) && !/\b(?:ERROR|FATAL|CRASH|Exception)\b/.test(gameTail.slice(-4000))
  const finding = matched
    || (cleanExit ? '最近一次运行已正常退出，未检测到崩溃特征。' : '未识别出常见故障，请检查下方日志尾部。')
  const primaryText = latestCrashPath
    ? `=== 最新崩溃报告：${path.basename(latestCrashPath)} ===\n` + crashTail.split(/\r?\n/).slice(0, 120).join('\n')
      + (gameTail ? '\n\n=== 游戏运行日志（尾部）===\n' + gameTail.split(/\r?\n/).slice(-80).join('\n') : '')
    : gameTail.split(/\r?\n/).slice(-150).join('\n')
  return { finding, log: primaryText, hasGameLog }
}

function roomInfo() {
  const interfaces = Object.values(os.networkInterfaces()).flat().filter((row) => row && !row.internal && row.family === 'IPv4')
  interfaces.sort((a, b) => Number(/^(?:192\.168\.|10\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(b.address)) -
    Number(/^(?:192\.168\.|10\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(a.address)))
  return { local: [...new Set(interfaces.map((item) => item.address))],
    host: [...game.running.values()].filter((item) => item.port).map(({ instance, port }) => ({ instance, port })) }
}

function serverOverview() {
  const reads = new Map()
  return Promise.all(allInstances().map(async ({ id, name, version, loader }) => {
    const directory = game.gamePath(getInstance(id))
    const group = { id, name, version, loader, locked: game.running.has(directory) }
    try {
      if (!reads.has(directory)) reads.set(directory, readServers(directory))
      return { ...group, ...await reads.get(directory) }
    } catch {
      return { ...group, revision: '', servers: [], error: '无法读取服务器列表。请检查游戏目录中的 servers.dat。' }
    }
  }))
}

async function recentPlay() {
  const instances = [...allInstances()].sort((a, b) =>
    (b.recentPlay?.time || 0) - (a.recentPlay?.time || 0))
  for (const item of instances) {
    const entry = item.recentPlay
    if (entry?.kind === 'server' || (entry?.kind === 'world' &&
        await worldFile(game.gamePath(item), entry.target).catch(() => null))) {
      return { ...entry, instance: item.id }
    }
  }
  const last = instances.filter(({ played, isolation }) => played && isolation !== false)
    .sort((a, b) => Date.parse(b.played) - Date.parse(a.played))[0]
  if (!last) return null
  const world = await latestWorld(game.gamePath(last))
  return world ? { ...world, instance: last.id } : null
}

async function savePublicServer(id, { name, address }) {
  const directory = game.instanceRoot(id)
  const stored = await readServers(directory).catch((error) => {
    log('保留整合包的服务器列表：' + describe(error))
    return null
  })
  if (!stored) return
  const { revision, servers } = stored
  if (servers.some((server) => server.address.toLowerCase() === address.toLowerCase())) return
  await changeServers(directory, { action: 'add', revision, name: name.slice(0, 60), address, resources: 'ask' })
}

async function installPublicServer({ id, version, packVersion, address, dirId }) {
  const server = await publicServerDetails(id)
  if (server.packUnavailable) throw Error(server.packUnavailable)
  if (server.version !== version || (server.pack?.version || '') !== packVersion || server.address !== address) {
    throw Error('服务器配置已更新，请重新查看后再安装')
  }
  const name = availableName(server.name.slice(0, 60), [...state.instances.map((item) => item.name), ...reservedNames()])
  if (!server.pack) return enqueueInstall({ name, version, loader: 'vanilla', dirId }, undefined, { name, address })
  return enqueueOnlinePack({ name, type: 'modpack', platform: 'modrinth', id: server.pack.project,
    versionId: server.pack.version, dirId }, { name, address })
}

async function enqueueOnlinePack(data, server, target) {
  const label = String(data.name).slice(0, 100)
  const platform = data.platform || 'modrinth'
  const { dir, isolationMode, sharedConvention } = target
    ? { dir: {}, isolationMode: state.settings.defaultIsolation, sharedConvention: false }
    : await resolveInstallDir(data)
  const descriptor = { kind: 'online-pack', data: { ...data, platform }, instanceId: randomUUID(), server,
    target: target && targetRevision(target), dir, isolationMode, sharedConvention }
  const key = target ? 'import-update/' + target.id
    : server ? `server-pack/${server.address}/${data.versionId}` : `pack/${platform}/${data.versionId}`
  const action = target ? 'update' : 'online'
  const { run, dispose } = resolveJob(descriptor)
  return jobs.add(`${target ? '更新' : '安装'} ${label}`, run, key,
    { name: label, format: platform, action }, dispose, descriptor)
}

function editInstanceServers({ id, ...change }) {
  const directory = game.gamePath(mutable(getInstance(id)))
  if (launching) throw Error('正在启动游戏，请稍后再编辑')
  const previous = serverWrites.get(directory) || Promise.resolve()
  const writing = previous.catch(() => {}).then(() => {
    if (launching) throw Error('正在启动游戏，请稍后再编辑')
    if (game.gamePath(mutable(getInstance(id))) !== directory) throw Error('游戏目录已变化，请刷新后重试')
    return changeServers(directory, change)
  })
  serverWrites.set(directory, writing)
  return writing.finally(() => {
    if (serverWrites.get(directory) === writing) serverWrites.delete(directory)
  })
}

async function openCurseForgeFile(id, fileId) {
  const project = curseId(id)
  const file = curseId(fileId)
  const { data } = await curseForgeJson(`/mods/${project}`, (result) => String(result?.data?.id) === project)
  const site = httpsUrl(data.links?.websiteUrl)
  if (site.host !== 'www.curseforge.com' || !/^\/minecraft\/[a-z-]+\/[a-z0-9-]+\/?$/i.test(site.pathname)) {
    throw Error('未找到对应的 CurseForge 官网项目')
  }
  await shell.openExternal(site.origin + site.pathname.replace(/\/$/, '') + '/files/' + file)
}

async function readInstanceArtwork({ id, pack }) {
  const folder = state.instances.some((item) => item.id === id) ? game.instanceRoot(id) : game.gamePath(getInstance(id))
  const local = await instanceArtwork(folder)
  if (local) return local
  if (typeof pack?.cover === 'string' && pack.cover) {
    if (!pack.cover.startsWith('https://')) return pack.cover
    const stored = await projectIcon(pack.cover, () => [pack.cover])
    if (stored) return stored
  }
  return pack?.project ? projectIcon(pack.platform + '/' + pack.project, () => content.projectArtwork(pack)) : ''
}

const actions = {
  state: snapshot,
  manifest: async ({ force } = {}) => {
    const data = await game.manifest(force)
    return { latest: data.latest, versions: data.versions.map(({ id, type, releaseTime }) => ({ id, type, releaseTime })) }
  },
  loaderVersions: ({ version, loader }) => game.loaderVersions(version, loader),
  pickOptifine: async () => {
    const [chosen] = await pickFile('OptiFine 安装包', ['jar'])
    if (!chosen) return null
    optifineFile = chosen
    return path.basename(chosen)
  },
  install: (data) => enqueueInstall({ ...data, optifine: data.loader === 'optifine' && data.useLocalOptifine ? optifineFile : '' }),
  installLoader: async ({ id, loader, loaderVersion }) => {
    const loaderTitles = { fabric: 'Fabric', neoforge: 'NeoForge', forge: 'Forge', quilt: 'Quilt' }
    if (!Object.hasOwn(loaderTitles, loader)) throw Error('不支持的模组加载器')
    const instance = localInstance(getInstance(id))
    if (game.running.has(game.gamePath(instance))) throw Error('请先退出游戏')
    let resolvedVersion = String(loaderVersion || '').trim()
    if (!resolvedVersion) {
      const list = await game.loaderVersions(instance.version, loader)
      resolvedVersion = list[0]?.id || ''
      if (!resolvedVersion) throw Error(`Minecraft ${instance.version} 暂无可用的 ${loaderTitles[loader]} 版本`)
    }
    return enqueueInstall(
      { name: instance.name, version: instance.version, loader, loaderVersion: resolvedVersion },
      instance,
      undefined,
      `为 ${instance.name} 安装 ${loaderTitles[loader]}`,
    )
  },
  repair: ({ id }) => {
    const instance = getInstance(id)
    if (instance.external) return enqueueVerify(instance)
    return enqueueInstall({ ...instance, optifine: optifineFile }, instance)
  },
  select: ({ id }) => {
    getInstance(id)
    return commit((st) => { st.selected = id })
  },
  rename: ({ id, name }) => {
    getInstance(id)
    const value = String(name || '').trim()
    if (!value || value.length > 60) throw Error('请输入 1–60 字的名称')
    return commit((st) => { patchInstance(st, id, (row) => { row.name = value }) })
  },
  remove: async ({ id }) => {
    const instance = mutable(getInstance(id))
    if (instance.external) {
      // 外部目录不属于本启动器，只隐藏条目，不删任何文件
      return commit((st) => {
        st.hiddenExternal = [...new Set([...(st.hiddenExternal || []), id])]
        delete st.externalSettings?.[id]
        if (st.selected === id) st.selected = st.instances[0]?.id || allInstances()[0]?.id || null
      })
    }
    if (hasInstanceJob(id)) {
      throw Error('请等此实例的下载任务完成')
    }
    removingInstances.add(id)
    try {
      const standby = game.instanceRoot(id)
      if (await exists(standby)) await shell.trashItem(standby)
      await commit((st) => {
        st.instances = st.instances.filter((row) => row.id !== instance.id)
        if (st.selected === id) st.selected = st.instances[0]?.id || null
      })
      if (instance.packBackup?.id) {
        const backup = game.instanceRoot(instance.packBackup.id)
        if (await exists(backup)) await shell.trashItem(backup).catch((error) => log('移除整合包备份失败：' + describe(error)))
      }
    } finally {
      removingInstances.delete(id)
    }
  },
  instanceSettings: async ({ id, key, value }) => {
    const instance = mutable(getInstance(id))
    if (key === 'isolation' && hasInstanceJob(id)) throw Error('请等此实例的下载任务完成')
    let val
    if (key === 'java' && (value === '' || path.isAbsolute(value))) {
      if (value) await game.javaInfo(value)
      val = value
    } else if (key === 'memory') val = integer(value, 0, memoryLimit())
    else if (key === 'isolation') val = Boolean(value)
    else if (key === 'joinServer' && typeof value === 'string' && value.length <= 300) {
      val = value.trim() ? serverAddress(value).address : ''
    } else if (key === 'jvm' || key === 'gameArgs') {
      val = String(value).slice(0, 2000)
      splitArguments(val, key === 'jvm' ? '额外 JVM 参数' : '额外游戏参数')
    } else throw Error('实例设置无效')
    return commit((st) => {
      const entry = mutable(getInstance(instance.id))
      patchInstance(st, entry.id, (row) => { row[key] = val })
    })
  },
  addGameDir: async () => {
    const chosen = await dialog.showOpenDialog(win, { title: '选择游戏目录', properties: ['openDirectory'] })
    if (chosen.canceled || !chosen.filePaths.length) return null
    const folder = path.resolve(chosen.filePaths[0])
    if (!await detectGameDir(folder)) throw Error('这个文件夹里没有 versions 目录，不是 Minecraft 游戏目录')
    const existsDir = registeredGameDirs().some((item) => pathKey(item.path) === pathKey(folder))
    if (existsDir) throw Error('该游戏目录已添加')
    await commit((st) => {
      st.settings.gameDirs = [...registeredGameDirs(), {
        id: dirIdFor(folder), path: folder,
        label: String(path.basename(folder) || folder).slice(0, 40), addedAt: new Date().toISOString(),
      }]
    })
    const views = await scanGameDirs()
    const added = views.find((item) => pathKey(item.path) === pathKey(folder))
    return added ? gameDirSummary().find((item) => item.id === added.id) : null
  },
  rescanGameDirs: async () => {
    const summary = await scanGameDirs().then(gameDirSummary)
    gameDirHints = await detectKnownGameDirs().catch(() => gameDirHints)
    push()
    return summary
  },
  probeGameDir: ({ path: folder }) => probeWritable(path.resolve(String(folder || ''))),
  pickInstallDir: async () => {
    const chosen = await dialog.showOpenDialog(win, { title: '选择安装目录', properties: ['openDirectory', 'createDirectory'] })
    if (chosen.canceled || !chosen.filePaths.length) return null
    const folder = path.resolve(chosen.filePaths[0])
    const probe = await probeWritable(folder)
    if (!probe.writable) throw Error('这个目录不可写（' + probe.error + '），请检查权限或同步盘占用')
    const existing = registeredGameDirs().find((item) => pathKey(item.path) === pathKey(folder))
    if (!existing) {
      await commit((st) => {
        st.settings.gameDirs = [...registeredGameDirs(), {
          id: dirIdFor(folder), path: folder,
          label: String(path.basename(folder) || folder).slice(0, 40), addedAt: new Date().toISOString(),
        }]
      })
      await scanGameDirs()
    }
    return gameDirSummary().find((item) => pathKey(item.path) === pathKey(folder)) || null
  },
  pickInstallRoot: async () => {
    const row = await actions.pickInstallDir()
    if (!row) return null
    await commit((st) => { st.settings.installRoot = row.path })
    return row
  },
  detectGameDirs: async () => {
    gameDirHints = await detectKnownGameDirs()
    push()
    return gameDirHints
  },
  mountGameDirs: ({ items }) => mountGameDirs(Array.isArray(items) ? items : []),
  dismissGameDirHints: () => commit((st) => { st.settings.gameDirHintsDismissed = true }),
  renameGameDir: async ({ id, label }) => {
    const value = String(label || '').trim().slice(0, 40)
    if (!value) throw Error('请输入目录名称')
    await commit((st) => {
      const row = (st.settings.gameDirs || []).find((item) => item.id === id)
      if (row) row.label = value
    })
    const view = gameDirViews.find((item) => item.id === id)
    if (!view) return
    view.label = value
    refreshExternalInstances()
    push()
  },
  openGameDir: ({ id }) => {
    const row = registeredGameDirs().find((item) => item.id === id)
    if (!row) throw Error('未找到该游戏目录')
    return openPath(row.path, true)
  },
  removeGameDir: async ({ id }) => {
    await commit((st) => {
      st.settings.gameDirs = registeredGameDirs().filter((item) => item.id !== id)
      st.hiddenExternal = (st.hiddenExternal || []).filter((value) => !value.startsWith(`ext-${id}-`))
      for (const key of Object.keys(st.externalSettings || {})) {
        if (key.startsWith(`ext-${id}-`)) delete st.externalSettings[key]
      }
      if (!allInstances().some((item) => item.id === st.selected)) st.selected = st.instances[0]?.id || null
    })
    await scanGameDirs()
    return gameDirSummary()
  },
  launch: ({ id, address, world }) => runGame(id, address, world),
  serverOverview,
  recentPlay,
  instanceWorlds: ({ id }) => instanceWorlds(game.gamePath(getInstance(id))),
  searchPublicServers,
  publicServerDetails: ({ id }) => publicServerDetails(id),
  openPublicServerPage: ({ url }) => {
    if (!isPublicServerUrl(url)) throw Error('服务器网页链接无效')
    return shell.openExternal(url)
  },
  installPublicServer,
  editInstanceServers,
  serverStatus: ({ address }) => queryServerStatus(address),
  stopGame: ({ id }) => game.stop(getInstance(id)),
  openFolder: ({ id, type }) => openPath(folderPath(getInstance(id), type), true),
  files: ({ id, type }) => files(id, type),
  modMetadata: ({ id }) => modMetadata(id),
  fileArtwork: async ({ id, type, name }) => {
    if (!libraryExtension(type).test(filename(name))) return ''
    const file = inside(folderPath(getInstance(id), type), name)
    const stat = await fs.lstat(file).catch(() => null)
    if (!stat?.isFile()) return ''
    return type === 'mod' ? projectModIcon(file, stat) : archiveArtwork(file, type)
  },
  instanceArtwork: ({ id }) => readInstanceArtwork(getInstance(id)),
  taskArtwork: async ({ id }) => {
    const job = jobs.items.find((item) => item.view.id === id)
    const descriptor = job?.descriptor
    if (!descriptor) return ''
    const { kind, target, data, record } = descriptor
    const pack = kind === 'online-pack' || kind === 'resource'
      ? { platform: data.platform, project: data.id } : record?.source
    if (pack?.project) return projectIcon(pack.platform + '/' + pack.project, () => content.projectArtwork(pack))
    const instance = state.instances.find((item) => item.id === (job.view.instanceId || target?.id))
    return instance ? readInstanceArtwork(instance) : ''
  },
  addFiles: async ({ id, type }) => {
    const instance = mutable(getInstance(id))
    if (!['mod', 'resourcepack', 'shader'].includes(type)) throw Error('未知文件类型')
    const ext = type === 'mod' ? 'jar' : 'zip'
    const picked = await pickFile(type === 'mod' ? 'Mod' : '游戏资源', [ext], true)
    const folder = folderPath(instance, type)
    await fs.mkdir(folder, { recursive: true })
    for (const file of picked) {
      const name = path.basename(file)
      if (!name.toLowerCase().endsWith('.' + ext)) throw Error(`请选择 .${ext} 文件`)
      if (await exists(inside(folder, name)) || await exists(inside(folder, name + '.disabled'))) {
        throw Error(`已有同名文件：${name}`)
      }
    }
    for (const file of picked) await fs.copyFile(file, inside(folder, path.basename(file)), fs.constants.COPYFILE_EXCL)
    return picked.length
  },
  enableFile: async ({ id, type, name, enabled }) => {
    const folder = folderPath(mutable(getInstance(id)), type)
    const file = await installedResource(folder, type, name)
    if (/\.disabled$/i.test(name) !== enabled) return
    const target = inside(folder, enabled ? name.slice(0, -9) : name + '.disabled')
    if (await exists(target)) throw Error('同名目标文件已存在')
    mutable(getInstance(id))
    await fs.rename(file, target)
  },
  deleteFile: async ({ id, type, name }) => {
    const folder = folderPath(mutable(getInstance(id)), type)
    const file = await installedResource(folder, type, name)
    mutable(getInstance(id))
    await shell.trashItem(file)
  },
  pickPacks: async () => localPacks.inspect(await pickFile('整合包', ['mrpack', 'zip', 'jar'], true)),
  inspectPacks: ({ paths }) => localPacks.inspect(paths),
  discardPacks: ({ ids }) => localPacks.discard(ids),
  importPacks: async ({ selections }) => {
    if (!Array.isArray(selections)) throw Error('整合包选择无效')
    const results = []
    for (const selection of selections) {
      try {
        results.push({ id: selection.id, task: await confirmLocalPack(selection) })
      } catch (error) {
        results.push({ id: selection.id, error: describe(error) })
      }
    }
    return results
  },
  exportPack: async ({ id, includeSaves }) => {
    const instance = mutable(getInstance(id))
    const name = instance.name.replace(/[<>:"/\\|?*]/g, '_')
    const output = await saveFile(name + '.zip', '实例压缩包', 'zip')
    if (output) await content.exportInstance(game, instance, output, includeSaves)
    return !!output
  },
  projectSearch: content.search,
  openWiki: ({ url }) => {
    if (!isValidWikiUrl(url)) throw Error('MC 百科链接无效')
    return shell.openExternal(url)
  },
  openProjectPage: ({ platform, type, slug, id }) => {
    const cleanSlug = typeof slug === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(slug) ? slug : ''
    if (platform === 'modrinth') {
      const segment = ({ mod: 'mod', modpack: 'modpack', resourcepack: 'resourcepack', shader: 'shader', datapack: 'datapack' })[type]
      const target = cleanSlug || (typeof id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(id) ? id : '')
      if (!segment || !target) throw Error('Modrinth 页面链接无效')
      return shell.openExternal(`https://modrinth.com/${segment}/${target}`)
    }
    if (platform === 'curseforge') {
      const segment = ({ mod: 'mc-mods', modpack: 'modpacks', resourcepack: 'texture-packs', shader: 'shaders', datapack: 'data-packs' })[type]
      if (!segment || !cleanSlug) throw Error('CurseForge 页面链接无效')
      return shell.openExternal(`https://www.curseforge.com/minecraft/${segment}/${cleanSlug}`)
    }
    throw Error('不支持的资源平台')
  },
  projectIcon: ({ url, alternates }) => Array.isArray(alternates) ? projectIcon.gallery(url, alternates) : projectIcon(url),
  cachedNews: () => news.get(),
  refreshNews: ({ force } = {}) => news.refresh(force === true),
  newsPatchNotes: ({ id }) => news.patchNotes(id),
  openNewsArticle: ({ url }) => {
    const article = newsArticleUrl(url)
    if (!article) throw Error('新闻链接无效')
    return shell.openExternal(article)
  },
  projectVersions: content.listVersions,
  projectDependencies: content.projectDependencies,
  projectAlternate: content.projectAlternate,
  projectAlternates: content.projectAlternates,
  packVersions: ({ id }) => {
    const pack = linkedPack(id)
    return content.listVersions({ id: pack.project, platform: pack.platform, type: 'modpack', linked: true, installed: pack.releaseId })
  },
  packRelease: ({ id, version }) => {
    const pack = linkedPack(id)
    return content.packRelease({ platform: pack.platform, project: pack.project, version })
  },
  changePackVersion: ({ id, version, separate }) => {
    const instance = getInstance(id)
    const pack = linkedPack(id)
    let target
    if (!separate) {
      target = mutable(instance)
      if (!pack.managed || target.isolation === false || hasInstanceJob(id)) {
        throw Error('此实例暂时不能更新，可另建实例或等当前任务结束')
      }
    }
    if (typeof version !== 'string' || !version) throw Error('请选择整合包发布版')
    return enqueueOnlinePack({ name: instance.name, type: 'modpack', platform: pack.platform, id: pack.project,
      versionId: version }, undefined, target)
  },
  restorePack: ({ id }) => {
    const target = mutable(getInstance(id))
    if (!target.packBackup || target.isolation === false || hasInstanceJob(id)) throw Error('此实例暂时不能恢复')
    const descriptor = { kind: 'restore-pack', target: targetRevision(target), instanceId: randomUUID() }
    return jobs.add('恢复 ' + target.name, resolveJob(descriptor).run, 'import-update/' + id,
      { name: target.name, format: target.pack?.format || 'launcher', action: 'restore' }, undefined, descriptor)
  },
  confirmPackUpdate: ({ id, revision, useNew }) => jobs.confirmPackUpdate(id, revision, useNew),
  openProjectFile: ({ id, fileId }) => openCurseForgeFile(id, fileId),
  downloadProject: (data) => {
    const label = String(data.name).slice(0, 100)
    const platform = data.platform || 'modrinth'
    const source = { ...data, platform }
    if (data.type === 'modpack') return enqueueOnlinePack(source)
    mutable(getInstance(data.instance))
    const descriptor = { kind: 'resource', data: source }
    const destination =
      data.type === 'datapack'
        ? `${data.world === '__instance__' ? '__instance__' : encodeURIComponent(filename(data.world))}/${data.instance}`
        : data.instance
    return jobs.add(`下载 ${label}`, resolveJob(descriptor).run,
      `project/${platform}/${data.versionId}/${destination}`, undefined, undefined, descriptor)
  },
  pause: ({ paused }) => jobs.pause(Boolean(paused)),
  pauseTask: ({ id }) => jobs.pauseTask(id),
  selectPackFiles: ({ id, selection }) => jobs.selectPackFiles(id, selection),
  resumeTask: ({ id }) => jobs.resumeTask(id),
  cancelTask: ({ id }) => jobs.cancel(id),
  prioritizeTask: ({ id }) => jobs.prioritize(id),
  retry: ({ id }) => jobs.retry(id),
  dismissTask: ({ id }) => jobs.dismiss(id),
  removeTask: ({ id }) => jobs.remove(id),
  clearFinishedTasks: () => jobs.clearFinished(),
  openRequiredPackFile: async ({ id, fileId }) => {
    const job = jobs.items.find(({ view }) => view.id === id)
    const file = job?.view.missingFiles?.find((row) => String(row.fileID) === fileId)
    if (!file) throw Error('此文件已不在补齐列表')
    await openCurseForgeFile(file.projectID, file.fileID)
  },
  supplyPackFiles: async ({ id }) => {
    const job = jobs.items.find(({ view }) => view.id === id && view.status === 'failed')
    if (!job?.view.missingFiles?.length) throw Error('此任务不需要补齐文件')
    const files = await pickFile('从官网或已安装整合包取得的文件', ['jar', 'zip'], true)
    if (!files.length) return { remaining: job.view.missingFiles.map((file) => file.name) }
    const remaining = await content.supplyPackFiles(game.cache, job.view.missingFiles, files)
    job.view.missingFiles = remaining
    if (!remaining.length) return { remaining: [], task: jobs.retry(id) }
    push()
    return { remaining: remaining.map((file) => file.name) }
  },
  addOffline: ({ name }) => changeAccount(accounts.offlineAccount(name), true),
  renameOffline: ({ id, name }) => {
    const profile = accounts.offlineAccount(name)
    return commit((st) => {
      const player = st.accounts.find((item) => item.id === id && item.type === 'offline')
      if (!player) throw Error('离线账号已不存在')
      if (st.accounts.some((item) => item.id !== id && item.type === 'offline' && item.profileId === profile.profileId)) {
        throw Error('已有同名离线账号')
      }
      Object.assign(player, { name: profile.name, profileId: profile.profileId })
    })
  },
  addThird: async (data) => changeAccount(await accounts.thirdParty(data), true),
  selectAccount: ({ id }) => {
    getAccount(id)
    stopMicrosoft()
    return commit((st) => { st.account = id })
  },
  deleteAccount: ({ id }) => {
    getAccount(id)
    return commit((st) => {
      st.accounts = st.accounts.filter((row) => row.id !== id)
      if (st.account === id) st.account = st.accounts[0]?.id || null
    })
  },
  beginMicrosoft: (data) => {
    if (!['browser', 'device'].includes(data.mode)) throw Error('登录方式无效')
    if (microsoftLogin?.view.status === 'saving') throw Error('正在保存账号，请稍候')
    void startMicrosoft(data)
  },
  cancelMicrosoft: ({ id }) => {
    if (microsoftLogin?.view.id === id) stopMicrosoft()
  },
  openMicrosoft: ({ id }) => {
    const login = microsoftLogin
    if (login?.view.id !== id || login.view.status !== 'waiting' || !login.link) throw Error('当前没有等待中的 Microsoft 授权')
    return shell.openExternal(login.link)
  },
  launchInfo: ({ id } = {}) => memoryInfo(allInstances().find((item) => item.id === (id || state.selected))),
  listJava: () => game.listJava([state.settings.java, ...allInstances().map((item) => item.java)]),
  settings: async ({ key, value }) => {
    const prepared = sanitizedSetting(key, value)
    if (key === 'java' && prepared) await game.javaInfo(prepared)
    game.manifestCache = key === 'source' ? null : game.manifestCache
    return commit((st) => {
      if (key === 'updateFeed' && st.settings.updateFeed !== prepared) appUpdater.resetForFeedChange(prepared)
      st.settings[key] = prepared
    })
  },
  pickJava: async ({ instance }) => {
    const [java] = await pickFile('Java 可执行文件', ['exe'])
    if (!java) return false
    if (!/^javaw?\.exe$/i.test(path.basename(java))) throw Error('请选择 java.exe')
    const consoleJava = path.join(path.dirname(java), 'java.exe')
    if (!await exists(consoleJava)) throw Error('所选目录没有 java.exe')
    if (instance) await actions.instanceSettings({ id: instance, key: 'java', value: consoleJava })
    else await actions.settings({ key: 'java', value: consoleJava })
    return true
  },
  resetSettings: () => commit((st) => {
    st.settings = { ...defaults }
    game.manifestCache = null
    updateInfo = null
  }),
  pickBackground: async () => {
    const [file] = await pickFile('背景图片', ['png', 'jpg', 'jpeg', 'webp'])
    if (!file) return false
    if ((await fs.stat(file)).size > 20 * 1024 * 1024) throw Error('图片大小不能超过 20 MB')
    const image = nativeImage.createFromPath(file)
    if (image.isEmpty()) throw Error('无法读取这张图片')
    const small = image.getSize().width > 1920 ? image.resize({ width: 1920 }) : image
    await atomicWrite(imageFile, small.toJPEG(88))
    await commit((st) => { st.settings.background = 'image' })
    return true
  },
  background: async () => await exists(imageFile)
    ? 'data:image/jpeg;base64,' + (await fs.readFile(imageFile)).toString('base64') : '',
  roomInfo,
  probe: async ({ address }) => {
    const { ip, port } = serverAddress(address)
    return new Promise((resolve) => {
      const socket = net.createConnection({ host: ip, port, timeout: 4000 })
      const finish = (reachable) => { socket.destroy(); resolve(reachable) }
      socket.once('connect', () => finish(true))
      socket.once('timeout', () => finish(false))
      socket.once('error', () => finish(false))
    })
  },
  copy: ({ text }) => clipboard.writeText(String(text).slice(0, 100000)),
  crashReport: ({ id }) => crashReport(id),
  launcherLog: async () => {
    if (!await exists(logFile)) return { log: '', path: logFile }
    const tail = await readTail(logFile, 65536)
    return { log: tail.split(/\r?\n/).slice(-200).join('\n'), path: logFile }
  },
  log: ({ id, reveal } = {}) => {
    const file = id ? path.join(logs, `game-${getInstance(id).id}.log`) : logFile
    if (reveal) {
      return exists(file).then((ok) => {
        if (!ok) throw Error('文件尚未生成')
        shell.showItemInFolder(file)
      })
    }
    return openTextFile(file)
  },
  clearCache: async () => {
    if (jobs.items.some((item) => isActiveJob(item.view))) throw Error('请等下载任务结束')
    game.manifestCache = null
    game.versions.clear()
    const targets = [
      'versions.json',
      'news.json',
      'packs',
      'pack-files',
      'project-icons',
      'resource-files',
      'java',
    ].map((name) => path.join(game.cache, name))
    let clearedBytes = 0
    for (const target of targets) {
      if (!await exists(target)) continue
      const size = await dirBytes(target)
      try {
        await fs.rm(target, { recursive: true, force: true })
        clearedBytes += size
      } catch (error) {
        log(`清理缓存项失败（${path.basename(target)}）：${describe(error)}`)
      }
    }
    await session.defaultSession.clearCache().catch(() => {})
    return { clearedBytes }
  },
  backup: async ({ id }) => {
    const instance = mutable(getInstance(id))
    const saves = folderPath(instance, 'saves')
    if (!await exists(saves) || !(await fs.readdir(saves)).length) throw Error('此实例还没有存档')
    const base = filename(`Minecraft-${instance.name}-存档备份`) || 'Minecraft-存档备份'
    const output = await saveFile(base + '.zip', '存档 ZIP', 'zip')
    if (output) await archive(output, { saves })
    return !!output
  },
  skinList: async () => {
    await syncMicrosoftSkins(4500)
    const upgrades = []
    for (const item of state.skinLibrary) {
      if (item.thumbVersion === 2) continue
      try {
        const texture = await skins.readLocal(item.id)
        upgrades.push({ ...item, thumb: texture.thumb, thumbVersion: 2 })
      } catch {}
    }
    if (upgrades.length) await recordSkins(upgrades)
    return state.skinLibrary
  },
  skinSearch: ({ keyword, page, order }) => littleSkinSearch(keyword, page, order),
  skinPageCount: ({ keyword }) => littleSkinPageCount(keyword),
  skinImport: async ({ paths } = {}) => {
    const files = paths ?? await pickFile('玩家皮肤', ['png'], true)
    if (!Array.isArray(files) || files.length > 50) throw Error('一次最多导入 50 张皮肤')
    const items = []
    const errors = []
    for (const file of files) {
      try {
        const texture = await skins.readFile(file)
        items.push(await skins.save(texture, { name: path.basename(file, path.extname(file)), source: 'file' }))
      } catch (error) {
        errors.push(describe(error))
      }
    }
    if (items.length) await recordSkins(items)
    return { items, errors }
  },
  skinPreview: async (input) => {
    const texture = input.source === 'local' ? await skins.readLocal(input.id) : await skins.remote(input)
    const { png, height, name, model } = texture
    return { png, height, name, model }
  },
  skinSave: async (input) => {
    const texture = await skins.remote(input)
    const item = await skins.save(texture, input)
    await recordSkins([item])
    return item
  },
  skinCreate: async ({ png, name, model } = {}) => {
    if (typeof png !== 'string' || !png.startsWith('data:image/png;base64,')) {
      throw Error('皮肤图片格式无效')
    }
    const bytes = Buffer.from(png.slice('data:image/png;base64,'.length), 'base64')
    const texture = skins.readBytes(bytes)
    const item = await skins.save(texture, { name: String(name || '自定义皮肤').trim() || '自定义皮肤', model, source: 'custom' })
    await commit((st) => {
      const library = new Map(st.skinLibrary.map((entry) => [entry.id, entry]))
      library.set(item.id, item)
      st.skinLibrary = [...library.values()]
    })
    return item
  },
  skinExport: async ({ png, name } = {}) => {
    if (typeof png !== 'string' || !png.startsWith('data:image/png;base64,')) {
      throw Error('皮肤图片格式无效')
    }
    const bytes = Buffer.from(png.slice('data:image/png;base64,'.length), 'base64')
    skins.readBytes(bytes)
    const base = filename(String(name || 'custom-skin').replace(/\.png$/i, '')) || 'custom-skin'
    const file = await saveFile(base + '.png', 'PNG 皮肤', 'png')
    if (file) await atomicWrite(file, bytes)
    return !!file
  },
  skinRemove: ({ id }) => commit((st) => {
    if (st.accounts.some((item) => item.localSkin?.id === id)) throw Error('请先为使用此皮肤的账号换肤')
    st.skinLibrary = st.skinLibrary.filter((item) => item.id !== id)
  }),
  skinApply: applyPlayerSkin,
  skinSite: ({ key }) => {
    const sites = { little: 'https://littleskin.cn/skinlib', ely: 'https://ely.by/skins',
      namemc: 'https://namemc.com/minecraft-skins/', skindex: 'https://www.minecraftskins.com/' }
    if (!Object.hasOwn(sites, key)) throw Error('未知皮肤站')
    return shell.openExternal(sites[key])
  },
  feedback: async ({ text }) => {
    const message = String(text || '').trim()
    if (!message) throw Error('请先填写问题或建议')
    const file = await saveFile('MC-启动器-反馈.txt', '文本', 'txt')
    if (file) await atomicWrite(file, `PIZZA ${app.getVersion()} · ${os.platform()} ${os.release()}\r\n\r\n${message}\r\n`)
    return !!file
  },
  update: updateCheck,
  updateDownload: () => appUpdater.download(),
  updateInstall: () => appUpdater.install(),
  open: ({ key }) => {
    const url = key === 'update'
      ? (updateInfo?.url || GITHUB_RELEASES_PAGE)
      : Object.hasOwn(links, key) ? links[key] : ''
    if (!url) throw Error('没有可打开的链接')
    return shell.openExternal(url)
  },
  licenses: () => openPath(path.join(__dirname, '第三方许可.txt')),
  windowControl: ({ command }) => {
    if (!customWindowControls) throw Error('当前平台使用系统窗口按钮')
    switch (command) {
      case 'minimize': win.minimize(); break
      case 'toggle-maximize':
        if (win.isMaximized()) win.unmaximize()
        else win.maximize()
        break
      case 'close': win.close(); break
      default: throw Error('未知窗口操作')
    }
  },
}

// 便携版解压到 8.3 短路径临时目录，pathToFileURL 会把 ~ 编码成 %7E 而 Chromium 保留原样，故按真实路径比较
const launcherFile = realpathSync.native(path.join(app.getAppPath(), launcherPage))
function fromLauncherPage(url) {
  if (!url?.startsWith('file:')) return false
  try { return realpathSync.native(fileURLToPath(url)) === launcherFile } catch { return false }
}

ipcMain.handle('launcher:call', async (event, action, payload) => {
  if (event.sender !== win?.webContents || !fromLauncherPage(event.senderFrame?.url)) {
    return { ok: false, error: '无法验证操作来源' }
  }
  if (!Object.hasOwn(actions, action)) return { ok: false, error: '未知操作' }
  try {
    return { ok: true, value: await actions[action](payload) }
  } catch (error) {
    return { ok: false, error: describe(error) }
  }
})

function isDarkTheme() {
  const theme = state.settings.theme
  return theme === 'dark' || (theme === 'system' && nativeTheme.shouldUseDarkColors)
}

async function checkPackUpdates(window) {
  const found = await content.findPackUpdates(state.instances,
    (platform, project, error) => log(`检查整合包更新失败（${platform}/${project}）：${describe(error)}`))
  if (win !== window || window.isDestroyed()) return
  packUpdates = new Map(found.map((entry) => [entry.id, entry]))
  push()
}

function createWindow() {
  Menu.setApplicationMenu(null)
  win = new BrowserWindow({
    title: 'PIZZA', width: 1100, height: 720, minWidth: 650, minHeight: 500,
    icon: path.join(__dirname, 'launcher.ico'),
    backgroundColor: isDarkTheme() ? '#171C25' : '#F3F4F6', autoHideMenuBar: true,
    ...(customWindowControls ? { titleBarStyle: 'hidden' } : {}),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true },
  })
  win.on('maximize', push)
  win.on('unmaximize', push)
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event) => event.preventDefault())
  void win.loadFile(launcherPage)
  void checkPackUpdates(win).catch((error) => log('检查整合包更新失败：' + describe(error)))
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => {
    if (!win || win.isDestroyed()) {
      createWindow()
      return
    }
    if (win?.isMinimized()) win.restore()
    win?.show()
    win?.focus()
  })
  app.whenReady().then(async () => {
    await fs.mkdir(logs, { recursive: true })
    const old = await exists(stateFile) ? await readJson(stateFile) : {}
    state = { instances: [], selected: null, accounts: [], account: null, skinLibrary: [],
      hiddenExternal: [], externalSettings: {}, ...old,
      settings: { ...defaults, ...migrateLaunchSettings(old.settings) } }
    try {
      if (await exists(queueFile)) jobs.restore(await readJson(queueFile), resolveJob)
    } catch (error) {
      log('恢复下载队列失败：' + describe(error))
      await fs.rename(queueFile, queueFile + '.broken-' + Date.now())
    }
    await localPacks.resetPreviews(jobs.items.filter((item) => isActiveJob(item.view))
      .filter((item) => item.descriptor.kind === 'local-pack').map((item) => item.descriptor.record.id))
    await localPacks.recoverUpdates((file, error) => log(`恢复整合包更新失败（${file}）：${describe(error)}`))
    const staged = path.join(root, 'pack-staging')
    if (await exists(staged)) {
      const active = new Set(jobs.items.filter((item) => isActiveJob(item.view) && item.descriptor?.target)
        .map((item) => item.descriptor.instanceId))
      for (const file of await fs.readdir(staged)) {
        const id = path.parse(file).name
        if (/^[a-f0-9-]{36}\.json$/i.test(file) && !active.has(id)) {
          await content.discardPackStage(game, id).catch((error) => log('清理整合包暂存失败：' + describe(error)))
        }
      }
    }
    for (const folder of new Set(state.instances.map((item) => game.gamePath(item)))) {
      await content.recoverResourceInstalls(folder).catch((error) => log('恢复资源安装失败：' + describe(error)))
    }
    log(`启动器 ${app.getVersion()} 已打开`)
    await scanGameDirs().catch((error) => log('扫描游戏目录失败：' + describe(error)))
    createWindow()
    if (!state.settings.gameDirHintsDismissed) {
      // 探测别的启动器的默认目录，结果只用于提示，不写入任何文件
      gameDirHints = await detectKnownGameDirs().catch(() => [])
      if (gameDirHints.length) push()
    }
    void jobs.pump()
    void syncMicrosoftSkins().catch((error) => log('同步正版皮肤失败：' + describe(error)))
    if (state.settings.checkUpdates) {
      setTimeout(() => {
        void updateCheck().catch((error) => log('检查更新失败：' + describe(error)))
      }, 2500)
    }
  }).catch((error) => {
    dialog.showErrorBox('启动器无法打开', describe(error))
    app.quit()
  })
  app.on('window-all-closed', quitWhenIdle)
}

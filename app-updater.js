const crypto = require('node:crypto')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')

const DEFAULT_REPO = 'yyy1441drq1/MyMCLauncher'
const GITHUB_REPO_URL = `https://github.com/${DEFAULT_REPO}`
const GITHUB_RELEASES_PAGE = `${GITHUB_REPO_URL}/releases/latest`
const GITHUB_FEED_BASE = `${GITHUB_RELEASES_PAGE}/download/`
const GITHUB_API_LATEST = `https://api.github.com/repos/${DEFAULT_REPO}/releases/latest`
const MANIFEST_NAME = 'update-portable.json'
const DEFAULT_MIRRORS = [
  { label: 'GitHub 国内加速 (ghfast)', prefix: 'https://ghfast.top/' },
  { label: 'GitHub 国内加速 (gh-proxy)', prefix: 'https://gh-proxy.com/' },
]

function parseSemver(version) {
  const match = String(version || '').trim().replace(/^v/i, '').match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/)
  if (!match) return null
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] || '',
  }
}

function compareSemver(left, right) {
  const a = parseSemver(left)
  const b = parseSemver(right)
  if (!a || !b) return 0
  if (a.major !== b.major) return a.major - b.major
  if (a.minor !== b.minor) return a.minor - b.minor
  if (a.patch !== b.patch) return a.patch - b.patch
  if (!a.prerelease && b.prerelease) return 1
  if (a.prerelease && !b.prerelease) return -1
  return a.prerelease.localeCompare(b.prerelease)
}

function normalizeFeedBase(url) {
  const parsed = new URL(url)
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw Error('更新源必须使用 HTTPS 链接')
  parsed.hash = ''
  parsed.search = ''
  parsed.pathname = parsed.pathname.replace(/\/(update-portable\.json|latest\.yml)$/i, '/')
  if (!parsed.pathname.endsWith('/')) parsed.pathname += '/'
  return parsed.toString()
}

function buildUpdateFeeds(customFeed, sourcePreference = 'official') {
  const trimmed = String(customFeed || '').trim()
  if (trimmed) {
    if (/\.json(?:$|\?)/i.test(trimmed)) {
      return [{ kind: 'manifest', label: '自定义更新源', manifestUrl: trimmed, baseUrl: trimmed.replace(/[^/]+(?:\?.*)?$/, '') }]
    }
    const baseUrl = normalizeFeedBase(trimmed)
    return [{ kind: 'manifest', label: '自定义更新源', manifestUrl: new URL(MANIFEST_NAME, baseUrl).toString(), baseUrl }]
  }
  const mirrors = DEFAULT_MIRRORS.map((item) => {
    const baseUrl = item.prefix + GITHUB_FEED_BASE
    return {
      kind: 'manifest',
      label: item.label,
      baseUrl,
      manifestUrl: new URL(MANIFEST_NAME, baseUrl).toString(),
    }
  })
  const direct = {
    kind: 'manifest',
    label: 'GitHub Releases',
    baseUrl: GITHUB_FEED_BASE,
    manifestUrl: new URL(MANIFEST_NAME, GITHUB_FEED_BASE).toString(),
  }
  return sourcePreference === 'mirror' ? [...mirrors, direct] : [direct, ...mirrors]
}

function parsePortableManifest(text, feed) {
  if (typeof text !== 'string' || !text.trim() || /^\s*</.test(text)) return null
  let data
  try {
    data = JSON.parse(text)
  } catch {
    return null
  }
  if (!data || typeof data !== 'object') return null
  const version = String(data.version || '').trim().replace(/^v/i, '')
  if (!parseSemver(version)) return null

  let file = ''
  let downloadUrl = ''
  if (typeof data.file === 'string' && /^[A-Za-z0-9._-]+\.exe$/i.test(data.file)) {
    file = data.file
    downloadUrl = new URL(encodeURIComponent(file), feed.baseUrl || feed.manifestUrl).toString()
  } else if (typeof data.url === 'string' && /^https?:\/\//i.test(data.url)) {
    downloadUrl = new URL(data.url).toString()
    const match = downloadUrl.match(/\/([^/?#]+\.exe)(?:$|\?)/i)
    if (match) file = decodeURIComponent(match[1])
  } else {
    return null
  }

  const sha256 = typeof data.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(data.sha256.trim())
    ? data.sha256.trim().toLowerCase()
    : ''
  const size = Number.isFinite(Number(data.size)) && Number(data.size) > 0 ? Math.round(Number(data.size)) : 0
  const releaseDate = typeof data.releaseDate === 'string' ? data.releaseDate.trim() : ''
  const releaseNotes = typeof data.releaseNotes === 'string'
    ? data.releaseNotes.trim().slice(0, 1200)
    : typeof data.notes === 'string'
      ? data.notes.trim().slice(0, 1200)
      : ''

  return {
    version,
    file,
    downloadUrl,
    sha256,
    size,
    releaseDate,
    releaseNotes,
    supportsSelfReplace: Boolean(file && /\.exe$/i.test(file)),
  }
}

async function fetchTextWithTimeout(url, timeoutMs = 6000, fetchImpl = fetch) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetchImpl(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'PIZZA-Launcher-Updater',
        'Cache-Control': 'no-cache',
      },
    })
    if (!response.ok) {
      const error = Error(`HTTP ${response.status}`)
      error.status = response.status
      throw error
    }
    return await response.text()
  } finally {
    clearTimeout(timer)
  }
}

async function probePortableFeeds(feeds, fetchImpl = fetch, timeoutMs = 6500) {
  let sawNotFound = false
  const attempts = feeds.map(async (feed) => {
    try {
      const text = await fetchTextWithTimeout(feed.manifestUrl, timeoutMs, fetchImpl)
      const manifest = parsePortableManifest(text, feed)
      if (!manifest) throw Error('更新清单格式无效')
      return { feed, manifest }
    } catch (error) {
      if (error?.status === 404) sawNotFound = true
      throw error
    }
  })

  try {
    return await Promise.any(attempts)
  } catch (aggregate) {
    if (sawNotFound) return { notPublished: true }
    const first = aggregate?.errors?.[0]
    throw Error(first?.message ? `无法连接更新服务器（${first.message}）` : '无法连接更新服务器，请稍后重试')
  }
}

async function fetchGithubReleaseNotes(expectedVersion, fetchImpl = fetch) {
  try {
    const text = await fetchTextWithTimeout(GITHUB_API_LATEST, 3500, fetchImpl)
    const data = JSON.parse(text)
    const tag = String(data.tag_name || '').replace(/^v/i, '')
    if (expectedVersion && tag && compareSemver(tag, expectedVersion) !== 0) return ''
    return String(data.body || '').trim().slice(0, 1200)
  } catch {
    return ''
  }
}

function psSingleQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`
}

function buildSelfReplacePowerShell(stagedPath, targetExe, { launchAfter = true, waitSeconds = 35 } = {}) {
  const lines = [
    "$ErrorActionPreference = 'Stop'",
    `$staged = ${psSingleQuote(stagedPath)}`,
    `$target = ${psSingleQuote(targetExe)}`,
    `$deadline = (Get-Date).AddSeconds(${Math.max(5, Math.min(120, Math.round(waitSeconds)))})`,
    'Start-Sleep -Milliseconds 350',
    'while ((Get-Date) -lt $deadline) {',
    '  try {',
    '    Move-Item -LiteralPath $staged -Destination $target -Force',
    launchAfter ? '    Start-Process -FilePath $target' : '',
    '    exit 0',
    '  } catch {',
    '    Start-Sleep -Milliseconds 350',
    '  }',
    '}',
    'exit 1',
  ].filter(Boolean)
  return lines.join('\r\n')
}

function encodePowerShellCommand(script) {
  return Buffer.from(script, 'utf16le').toString('base64')
}

async function downloadPortableBinary({
  url,
  destination,
  expectedSha256 = '',
  expectedSize = 0,
  requirePeHeader = true,
  fetchImpl = fetch,
  onProgress,
}) {
  const response = await fetchImpl(url, {
    headers: { 'User-Agent': 'PIZZA-Launcher-Updater' },
  })
  if (!response.ok || !response.body) {
    throw Error(`下载失败（HTTP ${response.status}）`)
  }
  const contentType = String(response.headers.get('content-type') || '')
  if (/text\/html/i.test(contentType)) {
    throw Error('镜像返回了无效页面')
  }

  const headerSize = Number(response.headers.get('content-length') || 0)
  const total = headerSize > 0 ? headerSize : expectedSize
  const hash = crypto.createHash('sha256')
  await fsp.mkdir(path.dirname(destination), { recursive: true })
  const out = fs.createWriteStream(destination)

  let transferred = 0
  let checkedHeader = false
  let lastTickAt = Date.now()
  let lastTickBytes = 0
  let speed = 0

  try {
    for await (const rawChunk of response.body) {
      const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk)
      if (!checkedHeader && chunk.length >= 2) {
        checkedHeader = true
        if (requirePeHeader && (chunk[0] !== 0x4d || chunk[1] !== 0x5a)) {
          throw Error('下载的文件不是有效的 Windows 程序')
        }
      }
      hash.update(chunk)
      transferred += chunk.length
      if (!out.write(chunk)) {
        await new Promise((resolve, reject) => {
          out.once('drain', resolve)
          out.once('error', reject)
        })
      }

      const now = Date.now()
      const elapsed = now - lastTickAt
      if (elapsed >= 180) {
        const instant = ((transferred - lastTickBytes) * 1000) / elapsed
        speed = speed > 0 ? Math.round(speed * 0.55 + instant * 0.45) : Math.round(instant)
        lastTickAt = now
        lastTickBytes = transferred
        const progress = total > 0 ? Math.min(99, Math.round((transferred / total) * 100)) : 0
        onProgress?.({ transferred, total, progress, bytesPerSecond: speed })
      }
    }

    await new Promise((resolve, reject) => {
      out.end((error) => (error ? reject(error) : resolve()))
    })

    if (transferred < 2) throw Error('下载的文件为空')
    const actualSha256 = hash.digest('hex').toLowerCase()
    if (expectedSha256 && actualSha256 !== expectedSha256.toLowerCase()) {
      throw Error('安装包 SHA-256 校验不匹配')
    }
    return { transferred, total: total || transferred, sha256: actualSha256 }
  } catch (error) {
    out.destroy()
    await fsp.unlink(destination).catch(() => {})
    throw error
  }
}

function friendlyUpdaterError(error) {
  const message = String(error?.message || error || '更新失败').split('\n')[0]
  if (/ERR_INTERNET_DISCONNECTED|ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|aborted/i.test(message)) {
    return '网络连接失败，请检查网络后重试'
  }
  if (/404/i.test(message)) {
    return '未找到可用版本，请稍后再试'
  }
  if (/SHA-256|checksum|校验/i.test(message)) {
    return '更新文件校验失败，请重新下载'
  }
  if (/EACCES|EPERM|只读/i.test(message)) {
    return '当前目录无写入权限，请将启动器移到桌面或普通文件夹后更新'
  }
  return message.slice(0, 180)
}

function createAppUpdater({
  app,
  getSettings,
  log,
  onChange,
  fetchImpl = fetch,
  getPortableExePath,
  spawnImpl = spawn,
  requirePeHeader = true,
}) {
  let checking = null
  let downloading = null
  let activeFeeds = []
  let activeManifest = null
  let stagedFile = ''
  let info = {
    configured: true,
    status: 'idle',
    available: false,
    canAutoInstall: false,
    feed: '',
    url: GITHUB_RELEASES_PAGE,
  }

  function detectPortableExe() {
    if (typeof getPortableExePath === 'function') {
      return getPortableExePath() || ''
    }
    if (process.platform !== 'win32') return ''
    const file = String(process.env.PORTABLE_EXECUTABLE_FILE || '').trim()
    if (!file || !/\.exe$/i.test(file)) return ''
    try {
      return fs.existsSync(file) ? file : ''
    } catch {
      return ''
    }
  }

  async function pickStagePath(targetExe, version) {
    const safeVersion = String(version || 'next').replace(/[^0-9A-Za-z._-]/g, '_')
    const nextToExe = path.join(path.dirname(targetExe), `.PIZZA-update-${safeVersion}.tmp`)
    try {
      await fsp.access(path.dirname(targetExe), fs.constants.W_OK)
      return nextToExe
    } catch {
      return path.join(os.tmpdir(), `PIZZA-update-${safeVersion}-${process.pid}.tmp`)
    }
  }

  async function cleanupStaleTemp() {
    const targetExe = detectPortableExe()
    if (!targetExe) return
    const dir = path.dirname(targetExe)
    try {
      const entries = await fsp.readdir(dir)
      for (const name of entries) {
        if (/^\.PIZZA-update-.+\.tmp$/i.test(name)) {
          await fsp.unlink(path.join(dir, name)).catch(() => {})
        }
      }
    } catch {}
  }

  function setInfo(patch) {
    info = { ...info, ...patch }
    onChange(getSnapshot())
    return getSnapshot()
  }

  function getSnapshot() {
    return { ...info }
  }

  function resetForFeedChange(newFeed) {
    if (info.status === 'downloading' || info.status === 'downloaded') return
    activeManifest = null
    activeFeeds = []
    info = {
      configured: true,
      status: 'idle',
      available: false,
      canAutoInstall: Boolean(detectPortableExe()),
      feed: String(newFeed || '').trim(),
      url: GITHUB_RELEASES_PAGE,
    }
    onChange(getSnapshot())
  }

  async function check() {
    if (downloading) return getSnapshot()
    if (checking) return checking

    checking = (async () => {
      const settings = getSettings() || {}
      const feedSetting = String(settings.updateFeed || '').trim()
      const portableExe = detectPortableExe()
      const currentVersion = app.getVersion()

      setInfo({
        configured: true,
        status: 'checking',
        canAutoInstall: Boolean(portableExe),
        feed: feedSetting,
        error: undefined,
      })

      try {
        const feeds = buildUpdateFeeds(feedSetting, settings.source || 'official')
        const probed = await probePortableFeeds(feeds, fetchImpl)
        if (feedSetting !== String(getSettings()?.updateFeed || '').trim()) {
          return { ...getSnapshot(), changed: true }
        }
        if (probed.notPublished) {
          return setInfo({
            configured: true,
            status: 'up-to-date',
            available: false,
            canAutoInstall: Boolean(portableExe),
            version: currentVersion,
            feed: feedSetting,
            activeSource: 'GitHub Releases',
            url: GITHUB_RELEASES_PAGE,
            error: undefined,
          })
        }

        const { feed: winner, manifest } = probed
        const ordered = [winner, ...feeds.filter((item) => item.manifestUrl !== winner.manifestUrl)]
        activeFeeds = ordered
        activeManifest = manifest

        const available = compareSemver(manifest.version, currentVersion) > 0
        if (!available) {
          return setInfo({
            configured: true,
            status: 'up-to-date',
            available: false,
            canAutoInstall: Boolean(portableExe),
            version: manifest.version,
            releaseDate: manifest.releaseDate || '',
            feed: feedSetting,
            activeSource: winner.label,
            url: GITHUB_RELEASES_PAGE,
            error: undefined,
          })
        }

        let releaseNotes = manifest.releaseNotes || ''
        if (!releaseNotes && !feedSetting) {
          releaseNotes = await fetchGithubReleaseNotes(manifest.version, fetchImpl)
        }

        const canAutoInstall = Boolean(portableExe && manifest.supportsSelfReplace)
        return setInfo({
          configured: true,
          status: 'available',
          available: true,
          canAutoInstall,
          version: manifest.version,
          releaseDate: manifest.releaseDate || '',
          releaseNotes,
          feed: feedSetting,
          activeSource: winner.label,
          url: feedSetting ? manifest.downloadUrl : GITHUB_RELEASES_PAGE,
          progress: 0,
          bytesPerSecond: 0,
          error: undefined,
        })
      } catch (error) {
        const message = friendlyUpdaterError(error)
        log('检查更新失败：' + (error?.message || String(error)))
        return setInfo({
          status: 'error',
          error: message,
        })
      } finally {
        checking = null
      }
    })()

    return checking
  }

  async function download() {
    if (downloading) return getSnapshot()
    const targetExe = detectPortableExe()
    if (!targetExe) {
      throw Error('当前为解压目录/开发运行模式，请点击前往下载新版单文件 EXE')
    }
    if (info.status === 'downloaded' && stagedFile && fs.existsSync(stagedFile)) {
      return getSnapshot()
    }
    if (!info.available || !activeManifest) {
      const checked = await check()
      if (!checked.available || !activeManifest) return checked
    }

    downloading = (async () => {
      const manifest = activeManifest
      const candidates = activeFeeds.length
        ? activeFeeds
        : buildUpdateFeeds(getSettings()?.updateFeed || '', getSettings()?.source || 'official')
      const destination = await pickStagePath(targetExe, manifest.version)

      let lastError = null
      for (const candidate of candidates) {
        const downloadUrl = manifest.file
          ? new URL(encodeURIComponent(manifest.file), candidate.baseUrl || candidate.manifestUrl).toString()
          : manifest.downloadUrl
        try {
          setInfo({
            status: 'downloading',
            activeSource: candidate.label,
            progress: 0,
            bytesPerSecond: 0,
            transferred: 0,
            total: manifest.size || 0,
            error: undefined,
          })
          const result = await downloadPortableBinary({
            url: downloadUrl,
            destination,
            expectedSha256: manifest.sha256,
            expectedSize: manifest.size,
            requirePeHeader,
            fetchImpl,
            onProgress: (metrics) => {
              setInfo({
                status: 'downloading',
                progress: metrics.progress,
                bytesPerSecond: metrics.bytesPerSecond,
                transferred: metrics.transferred,
                total: metrics.total,
                error: undefined,
              })
            },
          })
          stagedFile = destination
          return setInfo({
            status: 'downloaded',
            available: true,
            progress: 100,
            bytesPerSecond: 0,
            transferred: result.transferred,
            total: result.total,
            error: undefined,
          })
        } catch (error) {
          lastError = error
          log(`从 ${candidate.label} 下载更新失败，尝试备用源：${error?.message || String(error)}`)
        }
      }

      const message = friendlyUpdaterError(lastError)
      setInfo({
        status: 'error',
        progress: 0,
        bytesPerSecond: 0,
        error: message,
      })
      throw Error(message)
    })()

    try {
      return await downloading
    } finally {
      downloading = null
    }
  }

  function install({ launchAfter = true, quitApp = true } = {}) {
    const targetExe = detectPortableExe()
    if (!targetExe || info.status !== 'downloaded' || !stagedFile || !fs.existsSync(stagedFile)) {
      throw Error('更新文件尚未下载完成')
    }
    const script = buildSelfReplacePowerShell(stagedFile, targetExe, { launchAfter })
    const encoded = encodePowerShellCommand(script)
    const child = spawnImpl(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { detached: true, windowsHide: true, stdio: 'ignore' },
    )
    child.unref?.()
    if (quitApp) {
      setImmediate(() => app.quit())
    }
    return { installing: true }
  }

  void cleanupStaleTemp()

  return {
    check,
    download,
    install,
    getSnapshot,
    resetForFeedChange,
  }
}

module.exports = {
  DEFAULT_REPO,
  GITHUB_REPO_URL,
  GITHUB_RELEASES_PAGE,
  GITHUB_FEED_BASE,
  MANIFEST_NAME,
  parseSemver,
  compareSemver,
  normalizeFeedBase,
  buildUpdateFeeds,
  parsePortableManifest,
  probePortableFeeds,
  buildSelfReplacePowerShell,
  encodePowerShellCommand,
  downloadPortableBinary,
  createAppUpdater,
}

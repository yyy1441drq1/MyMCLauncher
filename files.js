const fs = require('node:fs/promises')
const { createReadStream, createWriteStream } = require('node:fs')
const { createHash, randomUUID } = require('node:crypto')
const path = require('node:path')
const { pipeline } = require('node:stream/promises')
const yauzl = require('yauzl')
const yazl = require('yazl')
const { withDownloadLimit, transferFile, downloadLayout } = require('./download-engine')

const { version } = require('./package.json')
const agent = `MC-Launcher/${version} (desktop Minecraft launcher)`
const exists = async (file) => fs.access(file).then(() => true, () => false)
const readJson = async (file) => JSON.parse(await fs.readFile(file, 'utf8'))
const pendingDownloads = new Map()

function filename(value) {
  if (typeof value !== 'string' || !value || value.length > 245 ||
      /[<>:"/\\|?*\x00-\x1f]/.test(value) || /[. ]$/.test(value) ||
      /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(value)) {
    throw Error('文件路径无效')
  }
  return value
}

function inside(root, relative) {
  if (typeof relative !== 'string') throw Error('文件路径无效')
  return path.join(root, ...relative.split('/').map(filename))
}

async function atomicWrite(file, data) {
  const temp = file + '.' + randomUUID() + '.tmp'
  await fs.mkdir(path.dirname(file), { recursive: true })
  try {
    await fs.writeFile(temp, data)
    await fs.rename(temp, file)
  } finally {
    await fs.rm(temp, { force: true })
  }
}

function httpsUrl(value) {
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.username || url.password) throw Error('请输入 HTTPS 地址')
  return url
}

async function request(url, options = {}) {
  const { headers, signal, timeout = 25000, ...rest } = options
  const signals = [AbortSignal.timeout(timeout)]
  if (signal) signals.push(signal)
  try {
    return await fetch(httpsUrl(url), {
      ...rest,
      signal: AbortSignal.any(signals),
      headers: { 'User-Agent': agent, ...headers },
    })
  } catch (error) {
    if (signal?.aborted) throw error
    throw Object.assign(Error(`无法连接 ${new URL(url).hostname}。请检查网络后重试。`, { cause: error }),
      { code: 'DOWNLOAD_CONNECTION' })
  }
}

async function checked(url, options) {
  const response = await request(url, options)
  if (!response.ok) {
    await response.body?.cancel()
    throw Object.assign(Error(`${new URL(url).hostname} 返回 HTTP ${response.status}`), { status: response.status })
  }
  return response
}

const json = async (url, options) => (await checked(url, options)).json()

async function hashFile(file, algorithm) {
  const hash = createHash(algorithm)
  for await (const buffer of createReadStream(file)) hash.update(buffer)
  return hash.digest('hex')
}

async function download(source, file, options) {
  const key = path.resolve(file).toLowerCase()
  const previous = pendingDownloads.get(key) ?? Promise.resolve()
  const next = previous.catch(() => {}).then(() => downloadFile(source, file, key, options))
  pendingDownloads.set(key, next)
  try {
    await next
  } finally {
    if (pendingDownloads.get(key) === next) pendingDownloads.delete(key)
  }
}

async function downloadFile(source, file, key, {
  algorithm = 'sha512', hash, size, signal = new AbortController().signal, onProgress,
  overwrite = true, verifyFile, skipExisting = false, rangeParts, stallTimeout,
} = {}) {
  signal.throwIfAborted()
  const entries = Array.isArray(source) ? source : [source]
  const urls = [...new Set(entries.map((url) => httpsUrl(url).href))]
  if (!urls.length) throw Error('没有可用的下载源')
  const knownSize = Number.isSafeInteger(size) && size > 0 ? size : undefined
  const digest = hash?.toLowerCase()
  if (!skipExisting && digest && await exists(file) && (!knownSize || (await fs.stat(file)).size === knownSize) &&
      await hashFile(file, algorithm) === digest) {
    await verifyFile?.(file)
    return
  }
  const resume = Boolean(digest)
  const layout = downloadLayout(knownSize, rangeParts)
  const partKey = resume
    ? createHash('sha256').update(JSON.stringify([key, algorithm, digest, knownSize, layout])).digest('hex').slice(0, 32)
    : randomUUID()
  await fs.mkdir(path.dirname(file), { recursive: true })
  const temporary = path.join(path.dirname(file), '.mc-download-' + partKey + '.part')
  const verify = async (received) => {
    signal.throwIfAborted()
    if ((knownSize && (await fs.stat(received)).size !== knownSize) ||
        (digest && await hashFile(received, algorithm) !== digest)) {
      throw Object.assign(Error('下载文件校验失败：' + path.basename(file)), { code: 'DOWNLOAD_VALIDATION' })
    }
    if (verifyFile) await Promise.resolve().then(() => verifyFile(received)).catch((error) => {
      signal.throwIfAborted()
      throw Object.assign(Error(error.message, { cause: error }), { code: 'DOWNLOAD_VALIDATION' })
    })
  }
  const received = await transferFile(request, urls, temporary, {
    size: knownSize, resume, signal, onProgress, verify, rangeParts, stallTimeout,
  })
  try {
    signal.throwIfAborted()
    if (overwrite) await fs.rename(received.file, file)
    else await fs.link(received.file, file)
  } finally {
    if (!resume || !signal.aborted || signal.reason?.status === 'cancelled') await received.clean().catch(() => {})
  }
}


async function openZip(file) {
  return yauzl.openPromise(file, { strictFileNames: true })
}

async function unpack(file, select, checkpoint = async () => {}) {
  const zip = await openZip(file)
  let unpacked = 0
  try {
    for await (const entry of zip.eachEntry()) {
      if (entry.fileName.endsWith('/')) continue
      const target = select(entry.fileName)
      if (!target) continue
      await checkpoint()
      unpacked += entry.uncompressedSize
      if (unpacked > 16 * 1024 ** 3) throw Error('解压内容超过 16 GB')
      await fs.mkdir(path.dirname(target), { recursive: true })
      await pipeline(await zip.openReadStreamPromise(entry), createWriteStream(target))
    }
  } finally {
    zip.close()
  }
}

async function zipJson(file, name) {
  const zip = await openZip(file)
  try {
    for await (const entry of zip.eachEntry()) {
      if (entry.fileName !== name) continue
      if (entry.uncompressedSize > 8 * 1024 * 1024) throw Error('整合包清单过大')
      const chunks = []
      for await (const chunk of await zip.openReadStreamPromise(entry)) chunks.push(chunk)
      return JSON.parse(Buffer.concat(chunks).toString())
    }
    return null
  } finally {
    zip.close()
  }
}

async function archive(output, folders, buffers = {}) {
  const zip = new yazl.ZipFile()
  async function add(source, prefix) {
    for (const entry of await fs.readdir(source, { withFileTypes: true })) {
      const fullPath = path.join(source, entry.name)
      const archivePath = `${prefix}/${entry.name}`
      if (entry.isDirectory()) await add(fullPath, archivePath)
      if (entry.isFile()) zip.addFile(fullPath, archivePath)
    }
  }
  for (const [prefix, source] of Object.entries(folders)) {
    if (await exists(source)) await add(source, prefix)
  }
  for (const [name, value] of Object.entries(buffers)) zip.addBuffer(Buffer.from(value), name)
  const temp = output + '.' + randomUUID() + '.tmp'
  try {
    const writing = pipeline(zip.outputStream, createWriteStream(temp, { flags: 'wx' }))
    zip.end()
    await writing
    await fs.rename(temp, output)
  } finally {
    await fs.rm(temp, { force: true })
  }
}

// 跨盘时 rename 会 EXDEV，退化为复制后删除源（源只能是启动器自己的暂存目录）
async function moveDir(source, destination) {
  try {
    await fs.rename(source, destination)
  } catch (error) {
    if (error?.code !== 'EXDEV') throw error
    await fs.cp(source, destination, { recursive: true })
    await fs.rm(source, { recursive: true, force: true })
  }
}

module.exports = { withDownloadLimit, exists, inside, filename, atomicWrite, readJson, httpsUrl, request, checked, json,
  download, unpack, zipJson, archive, hashFile, openZip, moveDir }

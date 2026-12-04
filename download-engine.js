const fs = require('node:fs/promises')
const { createReadStream, createWriteStream } = require('node:fs')
const { AsyncLocalStorage } = require('node:async_hooks')
const { pipeline } = require('node:stream/promises')

const limits = new AsyncLocalStorage()
const largeFile = 16 * 1024 ** 2
const parallelFile = 32 * 1024 ** 2
const rangeChunk = 2 * 1024 ** 2
const permanentStatuses = new Set([400, 401, 403, 404, 410])
const diskErrors = new Set(['ENOSPC', 'EACCES', 'EPERM', 'EROFS', 'EISDIR'])
const networkErrors = new Set(['ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'ENETUNREACH', 'EAI_AGAIN'])

function withDownloadLimit(limit, work) {
  return limits.getStore() ? work() : limits.run({
    limit: Math.max(1, Math.floor(Number(limit) || 1)), active: 0, waiting: [[], []],
  }, work)
}

async function withConnection(signal, work, extra) {
  const budget = limits.getStore()
  signal.throwIfAborted()
  if (!budget) return work()
  if (budget.active < budget.limit) budget.active++
  else await new Promise((resolve, reject) => {
    const queue = budget.waiting[extra ? 1 : 0]
    const waitSignal = AbortSignal.any([signal])
    const next = () => { waitSignal.removeEventListener('abort', abort); resolve() }
    const abort = () => {
      queue.splice(queue.indexOf(next), 1)
      reject(waitSignal.reason)
    }
    queue.push(next)
    waitSignal.addEventListener('abort', abort, { once: true })
  })
  try {
    signal.throwIfAborted()
    return await work()
  } finally {
    const next = budget.waiting[0].shift() || budget.waiting[1].shift()
    if (next) next()
    else budget.active--
  }
}

class RangeErrorFromSource extends Error {}
class TransferError extends Error {}

function retryableDownload(error) {
  if (!error) return false
  if (error instanceof AggregateError) return error.errors.some(retryableDownload)
  if (error.status !== undefined) return error.status === 408 || error.status === 429 || error.status >= 500
  return error instanceof TransferError || error.code === 'DOWNLOAD_CONNECTION' ||
    networkErrors.has(error.code) || (typeof error.code === 'string' && error.code.startsWith('UND_ERR_')) ||
    retryableDownload(error.cause)
}

async function lengthOf(file) {
  return (await fs.stat(file).catch((error) => {
    if (error.code !== 'ENOENT') throw error
  }))?.size || 0
}

function describeFailures(errors) {
  return new AggregateError(errors, [...new Set(errors.map((error) => error.message))].join(' · ') || '没有可用的下载源')
}

function downloadLayout(size, rangeParts) {
  return rangeParts ?? (size >= parallelFile ? Math.min(128, Math.ceil(size / rangeChunk)) : undefined)
}

async function transferFile(request, urls, temporary, {
  size, resume, signal, onProgress, verify, stallTimeout = 15000, rangeParts,
}) {
  const expectedSize = size
  const budget = limits.getStore()
  const lanes = resume && size
    ? Math.min(Math.max(1, Math.min(128, Math.floor(downloadLayout(size, rangeParts) ?? (size >= largeFile ? 4 : 1)))), size) : 1
  const chunkSize = lanes > 1 ? Math.ceil(size / lanes) : size
  const head = { from: 0, until: size ?? Infinity, file: temporary + '.head', offset: 0 }
  const full = { ...head, file: temporary + '.full' }
  const tails = lanes > 1 ? Array.from({ length: Math.ceil(size / chunkSize) - 1 }, (_, index) => ({
    from: (index + 1) * chunkSize,
    until: Math.min(size, (index + 2) * chunkSize),
    file: temporary + '.' + (index + 1),
    offset: 0,
  })) : []
  const clean = () => Promise.all([temporary, full.file, head.file, ...tails.map((part) => part.file)]
    .map((file) => fs.rm(file, { force: true })))
  let tailWork
  let activeTails = []
  let speedSample
  let succeeded = false

  const report = (part, received) => {
    const bytes = part === full ? full.offset : head.offset + (tailWork
      ? activeTails.reduce((total, part) => total + part.offset, 0) : 0)
    onProgress?.(bytes, size || 0, received)
  }
  const getOffset = async (part) => {
    part.offset = await lengthOf(part.file)
    if (part.offset > part.until - part.from) {
      await fs.rm(part.file, { force: true })
      part.offset = 0
    }
  }

  const receive = (url, part, useRange, { fullAllowed = false, onWrite, retry = false, window = Infinity } = {}) => withConnection(signal, async () => {
    const offset = part.from + part.offset
    if (offset >= part.until) return
    let requestedEnd = Math.min(part.until, offset + window)
    const end = () => Math.min(part.until, requestedEnd)
    const controller = new AbortController()
    const active = AbortSignal.any([signal, controller.signal])
    const host = new URL(url).hostname
    const hasAlternative = !retry && urls.length > 1 && url !== urls.at(-1)
    const effectiveTimeout = retry ? Math.max(stallTimeout, Math.min(stallTimeout * 2, 30000)) : stallTimeout
    let timer
    let reader
    let output
    const stalled = () => controller.abort(new TransferError(host + ' 下载响应停滞'))
    const cancelRead = () => { void reader.cancel(active.reason).catch(() => {}) }
    try {
      timer = setTimeout(stalled, effectiveTimeout)
      const rangeEnd = requestedEnd === Infinity ? '' : requestedEnd - 1
      const headers = useRange ? { Range: 'bytes=' + offset + '-' + rangeEnd, 'Accept-Encoding': 'identity' }
        : { 'Accept-Encoding': 'identity' }
      const response = await request(url, { signal: active, timeout: 20 * 60 * 1000, headers })
      const receivedRange = response.headers.get('content-range')
      const identity = [null, 'identity'].includes(response.headers.get('content-encoding'))
      const setSize = (total) => {
        size = total
        head.until = full.until = total ?? Infinity
      }
      if (!response.ok) {
        await response.body?.cancel()
        if (useRange && response.status === 416 && !size && receivedRange === 'bytes */' + offset) {
          setSize(offset)
          return
        }
        if (useRange && response.status === 416) throw new RangeErrorFromSource(host + ' 拒绝断点范围')
        throw Object.assign(new TransferError(host + ' 返回 HTTP ' + response.status), { status: response.status })
      }
      if (useRange && response.status === 206) {
        const total = !size && Number(/\/([1-9]\d*)$/.exec(receivedRange || '')?.[1])
        const known = size || total
        const endByte = requestedEnd === Infinity ? known - 1 : requestedEnd - 1
        const expected = 'bytes ' + offset + '-' + endByte + '/' + known
        if (!identity || !Number.isSafeInteger(known) || endByte < offset || receivedRange !== expected) {
          await response.body?.cancel()
          throw new RangeErrorFromSource(host + ' 返回了错误的分段范围')
        }
        if (!size) setSize(known)
      } else if (response.status === 200 && (!useRange || fullAllowed)) {
        const length = response.headers.get('content-length')
        const total = Number(length)
        if (expectedSize && identity && length !== null && total !== expectedSize) {
          await response.body?.cancel()
          throw new TransferError(host + ' 返回的文件大小与清单不一致')
        }
        if (!expectedSize && resume) setSize(identity && Number.isSafeInteger(total) && total > 0 ? total : undefined)
        requestedEnd = Infinity
        part.offset = 0
      } else {
        await response.body?.cancel()
        throw new RangeErrorFromSource(host + ' 不支持当前下载方式')
      }
      reader = response.body.getReader()
      active.addEventListener('abort', cancelRead, { once: true })
      active.throwIfAborted()
      output = await fs.open(part.file, part.offset ? 'a' : 'w')
      let sampleTime = Date.now()
      let sampleBytes = 0
      while (part.from + part.offset < end()) {
        const { done, value } = await reader.read()
        active.throwIfAborted()
        if (done) break
        const remaining = end() - part.from - part.offset
        if (value.length > remaining && (part !== head || !tailWork)) {
          throw new TransferError(host + ' 返回的数据超出预期大小')
        }
        const chunk = value.subarray(0, remaining)
        if (!chunk.length) continue
        clearTimeout(timer)
        timer = setTimeout(stalled, effectiveTimeout)
        await output.writeFile(chunk)
        part.offset += chunk.length
        report(part, chunk.length)
        onWrite?.()
        sampleBytes += chunk.length
        const elapsed = Date.now() - sampleTime
        if (elapsed >= 12000) {
          if (hasAlternative && !useRange && !tailWork && sampleBytes * 1000 < elapsed * 24 * 1024) {
            throw new TransferError(host + ' 持续传输过慢')
          }
          sampleTime = Date.now()
          sampleBytes = 0
        }
      }
      if (end() !== Infinity && part.from + part.offset !== end()) {
        throw new TransferError(host + ' 返回的文件不完整')
      }
    } catch (error) {
      if (controller.signal.aborted && !signal.aborted) throw controller.signal.reason
      throw error
    } finally {
      clearTimeout(timer)
      active.removeEventListener('abort', cancelRead)
      try { await reader?.cancel() } catch {}
      await output?.close()
    }
  }, part !== head && part !== full)

  const rangeBlocked = new Set()
  async function tryRanges(part, sources = urls) {
    const errors = new Map()
    let idleAttempts = 0
    let preferred = sources[0]
    let window = size > largeFile ? rangeChunk : Infinity
    while (part.from + part.offset < part.until && idleAttempts < 2) {
      const before = part.offset
      let tried = false
      let completedWindow = false
      for (const url of [preferred, ...sources.filter((url) => url !== preferred)]) {
        signal.throwIfAborted()
        if (rangeBlocked.has(url)) continue
        if (part.from + part.offset === part.until) return
        tried = true
        try {
          const started = Date.now()
          await receive(url, part, true, { retry: idleAttempts > 0, window })
          preferred = url
          completedWindow = true
          if (window < rangeChunk && Date.now() - started < 2200) window *= 2
          break
        } catch (error) {
          signal.throwIfAborted()
          if (diskErrors.has(error.code)) throw error
          errors.set(url, error)
          if (error instanceof RangeErrorFromSource || permanentStatuses.has(error.status)) rangeBlocked.add(url)
          else if (window !== Infinity) window = Math.max(256 * 1024, Math.floor(window / 2))
        }
      }
      if (!tried) break
      idleAttempts = completedWindow || part.offset > before ? 0 : idleAttempts + 1
    }
    if (part.from + part.offset !== part.until) throw describeFailures([...errors.values()])
  }

  function startTails(preferred, first = tails.findIndex((part) => part.from >= head.offset)) {
    if (first < 0) return
    activeTails = tails.slice(first)
    head.until = activeTails[0].from
    const sources = preferred ? [preferred, ...urls.filter((value) => value !== preferred)] : urls
    const parallel = expectedSize >= 64 * 1024 ** 2 ? 32 : 16
    const workers = Math.min(activeTails.length, parallel, Math.max(1, (budget?.limit ?? 9) - 1))
    let cursor = 0
    tailWork = Promise.allSettled(Array.from({ length: workers }, async () => {
      const errors = []
      while (!signal.aborted && cursor < activeTails.length) {
        try {
          await tryRanges(activeTails[cursor++], sources)
        } catch (error) {
          signal.throwIfAborted()
          if (diskErrors.has(error.code)) throw error
          errors.push(error)
        }
      }
      if (errors.length) throw describeFailures(errors)
    }))
  }

  async function finishParts() {
    const parts = await tailWork
    const failed = parts.find((result) => result.status === 'rejected')
    if (failed) throw failed.reason
    const merged = createWriteStream(temporary)
    async function* data() {
      for (const part of [head, ...activeTails]) yield* createReadStream(part.file)
    }
    await pipeline(data(), merged, { signal })
    await verify(temporary)
    return temporary
  }

  const failures = []
  let needsFullDownload = false
  try {
    if (resume) {
      for (const part of [head, ...tails]) await getOffset(part)
      const firstSavedTail = tails.findIndex((part) => part.offset > 0 && part.from >= head.offset)
      if (firstSavedTail >= 0) startTails(undefined, firstSavedTail)
    }

    if (!tailWork) {
      const attempts = [...urls]
      for (let index = 0; index < attempts.length; index++) {
        const url = attempts[index]
        const retry = index >= urls.length
        const hadPartial = head.offset > 0
        signal.throwIfAborted()
        try {
          speedSample = null
          if (!(head.offset && head.offset === head.until)) {
            await receive(url, head, Boolean(resume && head.offset), { fullAllowed: true, retry, onWrite: () => {
              if (!tails.length || tailWork) return
              speedSample ||= { at: Date.now(), bytes: head.offset }
              const duration = Date.now() - speedSample.at
              if (duration < 700) return
              const slow = (head.offset - speedSample.bytes) * 1000 < duration * 1024 * 1024
              speedSample = { at: Date.now(), bytes: head.offset }
              if (slow && (!budget || budget.active < budget.limit)) startTails(url)
            } })
          }
          if (tailWork) break
          await verify(head.file)
          succeeded = true
          return { file: head.file, clean }
        } catch (error) {
          signal.throwIfAborted()
          if (diskErrors.has(error.code)) throw error
          failures.push(error)
          if (!tailWork && head.offset && error.code !== 'DOWNLOAD_VALIDATION' &&
              !(error instanceof RangeErrorFromSource) && (!budget || budget.active < budget.limit)) startTails(url)
          if (tailWork) break
          if (error instanceof RangeErrorFromSource) needsFullDownload = true
          if (error.code === 'DOWNLOAD_VALIDATION') {
            needsFullDownload ||= hadPartial && resume
            head.offset = 0
            await fs.rm(head.file, { force: true })
          }
          if (resume && head.offset > 0 && error.code !== 'DOWNLOAD_VALIDATION') {
            try {
              await tryRanges(head, [url, ...urls.filter((source) => source !== url)])
              await verify(head.file)
              succeeded = true
              return { file: head.file, clean }
            } catch (resumeError) {
              signal.throwIfAborted()
              if (diskErrors.has(resumeError.code)) throw resumeError
              failures.push(resumeError)
              if (resumeError.code === 'DOWNLOAD_VALIDATION') {
                await fs.rm(head.file, { force: true })
                head.offset = 0
              }
              needsFullDownload = true
              break
            }
          }
          if (!retry && !(error instanceof RangeErrorFromSource) && error.code !== 'DOWNLOAD_VALIDATION' &&
              !permanentStatuses.has(error.status)) attempts.push(url)
        }
      }
    }
    if (tailWork) {
      try {
        if (head.offset < head.until) await tryRanges(head)
        const file = await finishParts()
        succeeded = true
        return { file, clean }
      } catch (error) {
        await tailWork
        signal.throwIfAborted()
        if (diskErrors.has(error.code)) throw error
        failures.push(error)
        if (error.code === 'DOWNLOAD_VALIDATION') {
          await clean()
          for (const part of [head, ...tails]) part.offset = 0
        }
      }
      tailWork = null
      needsFullDownload = true
    }
    if (needsFullDownload) {
      for (const url of urls) {
        signal.throwIfAborted()
        try {
          full.offset = 0
          await receive(url, full, false, { retry: true })
          await verify(full.file)
          succeeded = true
          return { file: full.file, clean }
        } catch (error) {
          signal.throwIfAborted()
          if (diskErrors.has(error.code)) throw error
          failures.push(error)
          await fs.rm(full.file, { force: true })
        }
      }
    }
    throw describeFailures(failures)
  } finally {
    if (!succeeded && tailWork) await tailWork
    const keep = resume && signal.reason?.status !== 'cancelled'
    if (!succeeded && !keep) await clean()
  }
}

module.exports = { withDownloadLimit, transferFile, retryableDownload, downloadLayout }

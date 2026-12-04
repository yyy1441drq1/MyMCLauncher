const fs = require('node:fs/promises')
const path = require('node:path')
const { AsyncLocalStorage } = require('node:async_hooks')
const { download } = require('./files')

const installerSignals = new AsyncLocalStorage()
const entry = require.resolve('@xmcl/installer')
const transferPath = require.resolve('@xmcl/file-transfer', { paths: [path.dirname(entry)] })
const transfer = require(transferPath)

async function installDownload(options) {
  const source = Array.isArray(options.url) ? options.url : [options.url]
  const active = [installerSignals.getStore(), options.abortSignal].filter(Boolean)
  const signal = AbortSignal.any(active)
  const validator = transfer.resolveValidator(options.validator)
  const checksum = options.validator && !transfer.isValidator(options.validator) ? options.validator : undefined
  const verifyFile = validator && !options.skipRevalidate
    ? (file) => validator.validate(file, source[0]) : undefined
  const progress = (bytes, total, received) => options.progressController?.(source[0], received, bytes, total)
  try {
    signal.throwIfAborted()
    if (!options.skipPrevalidate && validator) {
      const stat = await fs.stat(options.destination).catch(() => null)
      if (stat?.isFile() && (!options.expectedTotal || stat.size === options.expectedTotal) &&
          await validator.validate(options.destination, source[0]).then(() => true, () => false)) {
        signal.throwIfAborted()
        progress(stat.size, stat.size, 0)
        return
      }
    }
    await download(source, options.destination, {
      signal, size: options.expectedTotal, algorithm: checksum?.algorithm, hash: checksum?.hash,
      onProgress: progress, verifyFile, skipExisting: options.skipPrevalidate,
    })
  } catch (error) {
    if (signal.aborted) {
      throw Object.assign(Error('安装文件下载已中止', { cause: error }), { code: 'UND_ERR_ABORTED' })
    }
    throw error
  }
}

// Route @xmcl/installer downloads through the launcher's transfer engine during initialization.
const dependency = require.cache[transferPath]
dependency.exports = { ...transfer, download: installDownload }
try {
  module.exports = { installer: require(entry), withInstallerSignal: (signal, work) => installerSignals.run(signal, work) }
} finally {
  dependency.exports = transfer
}

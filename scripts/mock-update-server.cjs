const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')

const root = path.resolve(__dirname, '..')
const debugExe = path.join(root, 'src-tauri', 'target', 'debug', 'PIZZA.exe')
const port = Number(process.env.PIZZA_MOCK_UPDATE_PORT || 18420)
const host = '127.0.0.1'
const mockVersion = process.env.PIZZA_MOCK_VERSION || '0.4.1'
const durationMs = Number(process.env.PIZZA_MOCK_DURATION_MS || 3600)

if (!fs.existsSync(debugExe)) {
  console.error(`[mock-update] Missing debug EXE: ${debugExe}`)
  process.exit(1)
}

const payload = fs.readFileSync(debugExe)
const sha256 = crypto.createHash('sha256').update(payload).digest('hex')
let completedAt = 0

const server = http.createServer((req, res) => {
  const reqUrl = new URL(req.url || '/', `http://${host}:${port}`)
  const pathname = reqUrl.pathname

  if (pathname === '/reset') {
    completedAt = 0
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('reset ok\n')
    return
  }

  if (pathname === '/update-portable.json') {
    const alreadyApplied = completedAt > 0 && Date.now() - completedAt > 1500
    const version = alreadyApplied ? '0.4.0' : mockVersion
    const manifest = {
      version,
      file: 'PIZZA-Windows-x64.exe',
      sha256,
      size: payload.length,
      releaseDate: '2026-12-06',
      releaseNotes:
        '模拟更新测试版 v' +
        mockVersion +
        '\n- 点击右上角提示直接开始更新\n- 下载完成后显示「立即重启」一键替换并重启',
    }
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    })
    res.end(JSON.stringify(manifest, null, 2))
    console.log(`[mock-update] Served manifest version=${version} (size=${payload.length})`)
    return
  }

  if (pathname === '/PIZZA-Windows-x64.exe') {
    console.log(`[mock-update] Streaming ${payload.length} bytes over ~${durationMs}ms...`)
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(payload.length),
      'Cache-Control': 'no-store',
    })

    const steps = 40
    const chunkSize = Math.ceil(payload.length / steps)
    const intervalMs = Math.max(25, Math.floor(durationMs / steps))
    let offset = 0

    const timer = setInterval(() => {
      if (res.destroyed) {
        clearInterval(timer)
        return
      }
      const end = Math.min(payload.length, offset + chunkSize)
      res.write(payload.subarray(offset, end))
      offset = end
      if (offset >= payload.length) {
        clearInterval(timer)
        res.end()
        completedAt = Date.now()
        console.log('[mock-update] Download stream complete!')
      }
    }, intervalMs)

    req.on('close', () => clearInterval(timer))
    return
  }

  res.writeHead(404)
  res.end('Not Found')
})

server.listen(port, host, () => {
  console.log(`[mock-update] Ready at http://${host}:${port}/update-portable.json`)
  console.log(`[mock-update] Serving debug EXE (${payload.length} bytes, sha256=${sha256.slice(0, 12)}...) as v${mockVersion}`)
})

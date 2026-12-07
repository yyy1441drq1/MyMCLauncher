const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { spawn, execFileSync } = require('node:child_process')

const root = path.resolve(__dirname, '..')
const tauriDir = path.join(root, 'src-tauri')
const viteBin = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js')
const port = Number(process.env.PIZZA_DEV_PORT || 1420)
const host = '127.0.0.1'

const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
}

const sseClients = new Set()
let reloadTimer = null

function broadcast(event) {
  for (const res of sseClients) {
    try {
      res.write(`event: ${event}\ndata: ${Date.now()}\n\n`)
    } catch {
      sseClients.delete(res)
    }
  }
}

function scheduleBroadcast(event, delay = 80) {
  clearTimeout(reloadTimer)
  reloadTimer = setTimeout(() => broadcast(event), delay)
}

const reloadClientJs = `(() => {
  try {
    const es = new EventSource('/__dev/events')
    es.addEventListener('css', () => {
      for (const link of document.querySelectorAll('link[rel="stylesheet"]')) {
        const url = new URL(link.getAttribute('href') || '', location.href)
        url.searchParams.set('_t', String(Date.now()))
        link.href = url.pathname + url.search
      }
    })
    es.addEventListener('reload', () => location.reload())
  } catch {}
})()
`

function serveIndexHtml(res) {
  let html = fs.readFileSync(path.join(root, 'index.html'), 'utf8')
  // Relax connect-src only for local SSE live-reload + Tauri IPC in dev preview
  html = html.replace(
    "default-src 'none';",
    "default-src 'none'; connect-src 'self' http://ipc.localhost ipc: http://tauri.localhost https://ipc.localhost;",
  )
  html = html.replace(
    '</body>',
    '  <script defer src="/__dev/reload.js"></script>\n</body>',
  )
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
  })
  res.end(html)
}

const server = http.createServer((req, res) => {
  const reqUrl = new URL(req.url || '/', `http://${host}:${port}`)
  const pathname = decodeURIComponent(reqUrl.pathname)

  if (pathname === '/__dev/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    })
    res.write('retry: 1000\n\n')
    sseClients.add(res)
    req.on('close', () => sseClients.delete(res))
    return
  }

  if (pathname === '/__dev/reload.js') {
    res.writeHead(200, {
      'Content-Type': 'application/javascript; charset=utf-8',
      'Cache-Control': 'no-store',
    })
    res.end(reloadClientJs)
    return
  }

  if (pathname === '/' || pathname === '/index.html') {
    try {
      serveIndexHtml(res)
    } catch (err) {
      res.writeHead(500)
      res.end(String(err))
    }
    return
  }

  const rel = pathname.replace(/^\/+/, '')
  const fullPath = path.resolve(root, rel)
  if (!fullPath.startsWith(root + path.sep) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
    res.writeHead(404)
    res.end('Not Found')
    return
  }

  const ext = path.extname(fullPath).toLowerCase()
  res.writeHead(200, {
    'Content-Type': mimeTypes[ext] || 'application/octet-stream',
    'Cache-Control': 'no-store',
  })
  fs.createReadStream(fullPath).pipe(res)
})

const watchers = []
const watchedTargets = new Map()
function watchFile(relPath, eventName) {
  const full = path.join(root, relPath)
  const dir = path.dirname(full)
  const base = path.basename(full).toLowerCase()
  if (!fs.existsSync(dir)) return
  if (!watchedTargets.has(dir)) {
    const entries = new Map()
    watchedTargets.set(dir, entries)
    try {
      const w = fs.watch(dir, (_, filename) => {
        if (!filename) return
        const evt = entries.get(String(filename).toLowerCase())
        if (evt) scheduleBroadcast(evt)
      })
      watchers.push(w)
    } catch {}
  }
  watchedTargets.get(dir).set(base, eventName)
}

let viteProc = null
let cargoProc = null
let shuttingDown = false

function cleanup(code = 0) {
  if (shuttingDown) return
  shuttingDown = true
  clearTimeout(reloadTimer)
  for (const w of watchers) {
    try { w.close() } catch {}
  }
  for (const res of sseClients) {
    try { res.end() } catch {}
  }
  try { server.close() } catch {}
  if (viteProc && !viteProc.killed) {
    try { viteProc.kill() } catch {}
  }
  if (cargoProc && !cargoProc.killed) {
    try { cargoProc.kill() } catch {}
  }
  process.exit(code)
}

process.on('SIGINT', () => cleanup(0))
process.on('SIGTERM', () => cleanup(0))

server.listen(port, host, () => {
  console.log(`[dev] Preview server listening on http://${host}:${port}`)

  watchFile('style.css', 'css')
  watchFile('glass.css', 'css')
  watchFile('index.html', 'reload')

  let tauriStarted = false
  const probeMockUpdate = () =>
    new Promise((resolve) => {
      const req = http.get(
        { host: '127.0.0.1', port: Number(process.env.PIZZA_MOCK_UPDATE_PORT || 18420), path: '/update-portable.json', timeout: 250 },
        (res) => {
          res.resume()
          resolve(res.statusCode === 200)
        },
      )
      req.on('error', () => resolve(false))
      req.on('timeout', () => {
        req.destroy()
        resolve(false)
      })
    })

  const isDebugPizzaRunning = () => {
    try {
      const out = execFileSync('tasklist', ['/FI', 'IMAGENAME eq PIZZA.exe', '/NH'], { encoding: 'utf8' })
      return /PIZZA\.exe/i.test(out)
    } catch {
      return false
    }
  }

  const startTauri = async () => {
    if (tauriStarted) return
    tauriStarted = true

    const cargoBin = path.join(os.homedir(), '.cargo', 'bin')
    const devWebviewDir = path.join(root, '.tauri-dev-webview')
    fs.mkdirSync(devWebviewDir, { recursive: true })

    const env = {
      ...process.env,
      PATH: `${cargoBin}${path.delimiter}${process.env.PATH || ''}`,
      WEBVIEW2_USER_DATA_FOLDER: process.env.WEBVIEW2_USER_DATA_FOLDER || devWebviewDir,
    }

    if (!env.MC_LAUNCHER_DATA) {
      const desktopData = path.join(os.homedir(), 'Desktop', 'MC Launcher')
      if (fs.existsSync(desktopData)) {
        env.MC_LAUNCHER_DATA = desktopData
        console.log(`[dev] Using data dir: ${desktopData}`)
      }
    }

    if (!env.PIZZA_UPDATE_FEED && (await probeMockUpdate())) {
      const mockPort = Number(process.env.PIZZA_MOCK_UPDATE_PORT || 18420)
      env.PIZZA_UPDATE_FEED = `http://127.0.0.1:${mockPort}/`
      console.log(`[dev] Detected mock update server: ${env.PIZZA_UPDATE_FEED}`)
    }

    console.log('[dev] Launching Tauri debug preview window...')
    cargoProc = spawn('cargo', ['run'], {
      cwd: tauriDir,
      stdio: 'inherit',
      env,
    })
    cargoProc.on('exit', (code) => {
      if (code === 0) {
        // If PIZZA self-restarted after an update, keep the preview server alive until the new window closes
        const waitRestart = setInterval(() => {
          if (!isDebugPizzaRunning()) {
            clearInterval(waitRestart)
            cleanup(0)
          }
        }, 1200)
        setTimeout(() => {
          if (!isDebugPizzaRunning()) {
            clearInterval(waitRestart)
            cleanup(0)
          } else {
            console.log('[dev] Detected self-restarted PIZZA preview window; keeping dev server alive...')
          }
        }, 900)
        return
      }
      cleanup(code ?? 0)
    })
  }

  console.log('[dev] Starting Vite watch...')
  viteProc = spawn(process.execPath, [viteBin, 'build', '--watch'], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  const handleViteOutput = (stream, chunk) => {
    const text = chunk.toString()
    stream.write(text)
    if (/built in/i.test(text)) {
      if (!tauriStarted) startTauri()
      else scheduleBroadcast('reload', 120)
    }
  }
  viteProc.stdout.on('data', (chunk) => handleViteOutput(process.stdout, chunk))
  viteProc.stderr.on('data', (chunk) => handleViteOutput(process.stderr, chunk))
  viteProc.on('exit', (code) => {
    if (!shuttingDown) cleanup(code ?? 1)
  })
})

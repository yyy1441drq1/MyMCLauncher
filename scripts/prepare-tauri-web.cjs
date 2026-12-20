const fs = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const outDir = path.join(root, 'tauri-dist')

fs.rmSync(outDir, { recursive: true, force: true })
fs.mkdirSync(outDir, { recursive: true })

const files = [
  'index.html',
  'style.css',
  'glass.css',
  'steve.png',
  'launcher.ico',
  'inter-latin.woff2',
  'Inter-OFL.txt',
  '第三方许可.txt',
]

const dirs = [
  'frontend-dist',
  'loaders',
  'game-blocks',
  'skin-sites',
  'wallpapers',
]

for (const rel of files) {
  const src = path.join(root, rel)
  if (fs.existsSync(src)) {
    fs.copyFileSync(src, path.join(outDir, rel))
  }
}

for (const rel of dirs) {
  const src = path.join(root, rel)
  if (fs.existsSync(src)) {
    fs.cpSync(src, path.join(outDir, rel), { recursive: true })
  }
}

console.log(`Staged Tauri frontend assets in ${outDir}`)

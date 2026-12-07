const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const yazl = require('yazl')

const root = path.resolve(__dirname, '..')
const tauriDir = path.join(root, 'src-tauri')
const distDir = path.join(root, 'dist')
const cargoBin = process.platform === 'win32'
  ? path.join(process.env.USERPROFILE || '', '.cargo', 'bin')
  : path.join(process.env.HOME || '', '.cargo', 'bin')

const env = {
  ...process.env,
  PATH: `${cargoBin}${path.delimiter}${process.env.PATH || ''}`,
}

function createZip(sourceExe, zipPath, entryName) {
  return new Promise((resolve, reject) => {
    const zipfile = new yazl.ZipFile()
    zipfile.addFile(sourceExe, entryName)
    const out = fs.createWriteStream(zipPath)
    out.on('close', resolve)
    out.on('error', reject)
    zipfile.outputStream.on('error', reject)
    zipfile.outputStream.pipe(out)
    zipfile.end()
  })
}

async function main() {
  console.log('[tauri] Building release single-EXE...')
  execFileSync('cargo', ['build', '--release', '--features', 'custom-protocol'], { cwd: tauriDir, stdio: 'inherit', env })

  const builtExe = path.join(tauriDir, 'target', 'release', 'PIZZA.exe')
  if (!fs.existsSync(builtExe)) {
    throw new Error(`Missing built binary: ${builtExe}`)
  }

  fs.mkdirSync(distDir, { recursive: true })
  const targetExe = path.join(distDir, 'PIZZA-Windows-x64.exe')
  fs.copyFileSync(builtExe, targetExe)
  console.log(`[tauri] Copied ${builtExe} -> ${targetExe}`)

  const targetZip = path.join(distDir, 'PIZZA-Windows-x64.zip')
  await createZip(targetExe, targetZip, 'PIZZA-Windows-x64.exe')
  const zipSize = fs.statSync(targetZip).size
  console.log(`[tauri] Packaged ${targetZip} (${zipSize} bytes)`)

  execFileSync(process.execPath, [path.join(__dirname, 'build-portable-manifest.cjs')], {
    cwd: root,
    stdio: 'inherit',
    env,
  })
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})

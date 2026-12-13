const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
const distDir = path.join(root, 'dist')
const exeName = 'Pizza.exe'
const exePath = path.join(distDir, exeName)

if (!fs.existsSync(exePath)) {
  console.error(`Missing portable executable: ${exePath}`)
  process.exit(1)
}

function hashAndStat(filePath) {
  const hash = crypto.createHash('sha256')
  const stat = fs.statSync(filePath)
  const fd = fs.openSync(filePath, 'r')
  const buffer = Buffer.alloc(1024 * 1024)
  try {
    let bytesRead = 0
    while ((bytesRead = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      hash.update(bytesRead === buffer.length ? buffer : buffer.subarray(0, bytesRead))
    }
  } finally {
    fs.closeSync(fd)
  }
  return { sha256: hash.digest('hex'), size: stat.size }
}

const exeInfo = hashAndStat(exePath)
const manifest = {
  version: pkg.version,
  file: exeName,
  sha256: exeInfo.sha256,
  size: exeInfo.size,
  releaseDate: new Date().toISOString(),
}

const zipName = 'Pizza-Windows-x64.zip'
const zipPath = path.join(distDir, zipName)
if (fs.existsSync(zipPath)) {
  const zipInfo = hashAndStat(zipPath)
  manifest.zipFile = zipName
  manifest.zipSha256 = zipInfo.sha256
  manifest.zipSize = zipInfo.size
}

const outPath = path.join(distDir, 'update-portable.json')
fs.writeFileSync(outPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8')
console.log(
  `Generated ${outPath}: v${manifest.version} (exe=${manifest.size}B${manifest.zipSize ? `, zip=${manifest.zipSize}B` : ''}, sha256=${manifest.sha256})`,
)

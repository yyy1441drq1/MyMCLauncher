const fs = require('node:fs')
const path = require('node:path')

// 便携版默认把数据放在 exe 同级目录（PCL/HMCL 习惯）；目录不可写、开发模式或
// 老用户在 AppData 已有数据时回退/沿用 AppData，避免搬迁意外
function resolveDataRoot({ override, packaged, portableExeFile, execPath, appData }) {
  const legacy = path.join(appData, 'MC Launcher')
  if (override) return override
  if (!packaged) return legacy
  const exeDir = path.dirname(portableExeFile || execPath || '')
  if (!exeDir || exeDir === '.') return legacy
  try { fs.accessSync(exeDir, fs.constants.W_OK) } catch { return legacy }
  const candidate = path.join(exeDir, 'MC Launcher')
  if (!fs.existsSync(candidate) && fs.existsSync(path.join(legacy, 'launcher.json'))) return legacy
  return candidate
}

module.exports = { resolveDataRoot }
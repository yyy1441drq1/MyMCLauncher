const os = require('node:os')

const launchDefaults = {
  memoryMode: 'auto', memory: 4, windowMode: 'default', windowWidth: 854, windowHeight: 480,
  launchVisibility: 'keep', defaultIsolation: 'all', launchPriority: 'normal', jvm: '', gameArgs: '',
}
const launchChoices = {
  memoryMode: ['auto', 'manual'],
  windowMode: ['default', 'custom', 'launcher', 'fullscreen'],
  launchVisibility: ['keep', 'minimize', 'hide'],
  defaultIsolation: ['all', 'modded', 'preview', 'modded-preview', 'shared'],
  launchPriority: ['low', 'normal', 'high'],
}
const priorityValues = {
  low: os.constants.priority.PRIORITY_BELOW_NORMAL,
  normal: os.constants.priority.PRIORITY_NORMAL,
  high: os.constants.priority.PRIORITY_ABOVE_NORMAL,
}
const mib = 1024 ** 2

function migrateLaunchSettings(old) {
  old ??= {}
  return {
    ...old,
    memoryMode: old.memoryMode ?? (Object.hasOwn(old, 'memory') ? 'manual' : 'auto'),
    windowMode: old.windowMode ?? (old.fullscreen ? 'fullscreen' : 'default'),
    launchVisibility: old.launchVisibility ?? (old.closeAfterLaunch ? 'hide' : 'keep'),
  }
}

function automaticMemory(instance, totalMiB, availableMiB) {
  const recommended = (instance.loader || 'vanilla') !== 'vanilla' || instance.pack ? 6144 : 3072
  const ceiling = Math.min(recommended, Math.max(512, totalMiB - 1024), availableMiB * .75)
  return Math.max(512, Math.floor(ceiling / 256) * 256)
}

function memoryLimit(totalMiB = Math.floor(os.totalmem() / mib)) {
  return Math.max(1, Math.min(128, Math.floor((totalMiB - 1024) / 1024)))
}

function memoryInfo(instance = {}) {
  const total = Math.floor(os.totalmem() / mib)
  const available = Math.floor(os.freemem() / mib)
  return { total, available, limit: memoryLimit(total), recommended: automaticMemory(instance, total, available) }
}

function launchMemory(settings, instance) {
  if (instance.memory > 0) return instance.memory * 1024
  return settings.memoryMode === 'auto' ? memoryInfo(instance).recommended : (settings.memory || 4) * 1024
}

function launchResolution(settings, launcherSize) {
  const mode = settings.windowMode ?? (settings.fullscreen ? 'fullscreen' : 'default')
  if (mode === 'fullscreen') return { fullscreen: true }
  if (mode === 'custom') return { width: settings.windowWidth, height: settings.windowHeight }
  if (mode === 'launcher' && launcherSize?.length === 2 &&
      launcherSize.every((side) => Number.isInteger(side) && side > 0)) {
    return { width: launcherSize[0], height: launcherSize[1] }
  }
}

function defaultIsolation(mode, loader, versionType) {
  if (!mode || mode === 'all') return true
  const modded = ['fabric', 'forge', 'neoforge', 'quilt'].includes(loader)
  const preview = ['snapshot', 'old_beta', 'old_alpha'].includes(versionType)
  return (modded && ['modded', 'modded-preview'].includes(mode)) ||
    (preview && ['preview', 'modded-preview'].includes(mode))
}

module.exports = {
  launchDefaults, launchChoices, priorityValues, migrateLaunchSettings, automaticMemory, memoryLimit, memoryInfo,
  launchMemory, launchResolution, defaultIsolation,
}

const { contextBridge, ipcRenderer, webUtils } = require('electron')

async function call(action, payload) {
  const response = await ipcRenderer.invoke('launcher:call', action, payload)
  if (!response.ok) throw new Error(response.error)
  return response.value
}

contextBridge.exposeInMainWorld('launcher', {
  call,
  importDroppedSkins(files) {
    const paths = files.map((file) => webUtils.getPathForFile(file)).filter(Boolean)
    if (!paths.length) throw new Error('请从文件管理器拖入 PNG 皮肤')
    return call('skinImport', { paths })
  },
  inspectDroppedPacks(files) {
    const paths = files.map((file) => webUtils.getPathForFile(file)).filter(Boolean)
    if (!paths.length) throw new Error('请从文件管理器拖入本地整合包')
    return call('inspectPacks', { paths })
  },
  onState(callback) { ipcRenderer.on('launcher:state', (_event, state) => callback(state)) },
  onJobProgress(callback) { ipcRenderer.on('launcher:job-progress', (_event, progress) => callback(progress)) },
  onNotice(callback) { ipcRenderer.on('launcher:notice', (_event, message) => callback(message)) },
})

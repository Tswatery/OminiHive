const { contextBridge, ipcRenderer } = require('electron')
const api = {}
for (const key of [
  'tree', 'messages', 'messagesDelta', 'syncRoom', 'add', 'room', 'directRoom', 'refreshDirectBackground', 'renameProject', 'reorderProjects', 'listSubdirs', 'setRoomSubdir', 'renameRoom', 'externalSessions', 'searchCodexSessions', 'searchAntigravitySessions', 'importSharedChat', 'importSession',
  'send', 'resume', 'stop', 'remove',
  'cachedModels', 'models', 'clients', 'ccSwitch', 'updates', 'upgrade', 'appVersion', 'checkAppUpdate', 'downloadAppUpdate', 'installAppUpdate', 'appUpdateState', 'openExternal', 'openPath', 'revealPath', 'resolvePath', 'copyImage', 'copyText',
  'volcQuota', 'volcLogin', 'agentQuota', 'agentQuotaCached', 'getClaudeQuotaConfig', 'setClaudeQuotaConfig', 'clearClaudeQuotaConfig', 'contextUsage', 'files', 'gitStatus', 'fileDiff', 'previewFile', 'agentSkills',
  'boardGet', 'boardSetScope', 'boardImportProject', 'boardSetEnabled', 'boardAddItem', 'boardUpdateItem', 'boardRemoveItem', 'boardDistill', 'roomFacts',
  'respondInteraction', 'focusAntigravity', 'setTheme', 'getProxyConfig', 'setProxyConfig'
]) {
  api[key] = (...args) => ipcRenderer.invoke(key, ...args)
}
api.onUpgrade = fn => {
  const listener = (_event, row) => fn(row)
  ipcRenderer.on('upgrade-state', listener)
  return () => ipcRenderer.removeListener('upgrade-state', listener)
}
api.onAppUpdateProgress = fn => {
  const listener = (_event, progress) => fn(progress)
  ipcRenderer.on('app-update-progress', listener)
  return () => ipcRenderer.removeListener('app-update-progress', listener)
}
api.listen = fn => {
  const update = (_event, scope) => fn(scope)
  ipcRenderer.on('changed', update)
  return () => ipcRenderer.removeListener('changed', update)
}
api.platform = process.platform
contextBridge.exposeInMainWorld('hive', api)

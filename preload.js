const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('electronAPI', {
  onBackendStatus: (cb) => ipcRenderer.on('backend-status', (_, v) => cb(v)),
  onBackendLog:    (cb) => ipcRenderer.on('backend-log',    (_, v) => cb(v)),
  loadSessions:    () => ipcRenderer.invoke('storage:load-sessions'),
  saveSessions:    (state) => ipcRenderer.invoke('storage:save-sessions', state),
  loadProviderKey: (providerId) => ipcRenderer.invoke('secrets:load-provider-key', providerId),
  saveProviderKey: (providerId, apiKey) => ipcRenderer.invoke('secrets:save-provider-key', providerId, apiKey),
  loadAppSecret:   (key) => ipcRenderer.invoke('secrets:load-app-secret', key),
  saveAppSecret:   (key, value) => ipcRenderer.invoke('secrets:save-app-secret', key, value),
  loadMcpConfig:   () => ipcRenderer.invoke('mcp:load-config'),
  saveMcpConfig:   (config) => ipcRenderer.invoke('mcp:save-config', config),
  getMcpOAuthStatus: (serverName) => ipcRenderer.invoke('mcp:oauth-status', serverName),
  connectMcpOAuth: (serverName) => ipcRenderer.invoke('mcp:connect-oauth', serverName),
  disconnectMcpOAuth: (serverName) => ipcRenderer.invoke('mcp:disconnect-oauth', serverName),
  restartBackend:  () => ipcRenderer.invoke('backend:restart'),
  notify:          (payload) => ipcRenderer.invoke('system:notify', payload),
  pickPromptFiles: () => ipcRenderer.invoke('dialog:pick-prompt-files'),
})

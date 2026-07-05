const { app, BrowserWindow, Notification, ipcMain, safeStorage } = require('electron')
const fs = require('node:fs/promises')
const fsSync = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')

const API_HOST    = '127.0.0.1'
const API_PORT    = 8765
const API_BASE    = `http://${API_HOST}:${API_PORT}`

let mainWindow    = null
let apiProcess    = null
let pollTimer     = null
let backendOnline = false
let storageFile   = null
let secretsFile   = null
let mcpConfigFile = null

const DEFAULT_MCP_CONFIG = {
  servers: {
    planmanager: {
      enabled: false,
      url: 'https://plans.turtlez.au/api/mcp',
      token_env: 'PLANMANAGER_MCP_TOKEN',
    },
  },
}

const DEFAULT_PERSISTED_STATE = {
  sessions: [],
  currentId: null,
}

function resolveAppPath (...parts) {
  if (!app.isPackaged) return path.join(__dirname, ...parts)
  return path.join(process.resourcesPath, ...parts)
}

function resolvePythonBin () {
  const candidates = [
    process.env.AGENTDESK_PYTHON_BIN,
    '/opt/homebrew/bin/python3.11',
    '/opt/homebrew/bin/python3',
    '/usr/local/bin/python3.11',
    '/usr/local/bin/python3',
    '/usr/bin/python3',
  ].filter(Boolean)

  return candidates.find(candidate => fsSync.existsSync(candidate)) || 'python3'
}

function resolveApiScript () {
  const packagedPath = resolveAppPath('python', 'homelab_api.py')
  if (fsSync.existsSync(packagedPath)) return packagedPath
  return resolveAppPath('homelab_api.py')
}

function resolveHomelabConfig () {
  const userConfig = path.join(app.getPath('userData'), 'homelab_config.json')
  if (fsSync.existsSync(userConfig)) return userConfig

  const packagedConfig = resolveAppPath('python', 'homelab_config.json')
  if (fsSync.existsSync(packagedConfig)) return packagedConfig

  return resolveAppPath('homelab_config.json')
}

function getStorageFilePath () {
  return path.join(app.getPath('userData'), 'agentdesk-sessions.json')
}

function getSecretsFilePath () {
  return path.join(app.getPath('userData'), 'agentdesk-secrets.json')
}

function getMcpConfigFilePath () {
  return path.join(app.getPath('userData'), 'agentdesk-mcp.json')
}

function normalizeMcpConfig (rawConfig) {
  const rawPlanManager = rawConfig?.servers?.planmanager || {}
  const rawUrl = String(rawPlanManager.url || DEFAULT_MCP_CONFIG.servers.planmanager.url).trim()
  let parsedUrl
  try {
    parsedUrl = new URL(rawUrl)
  } catch {
    throw new Error('PlanManager MCP URL must be an absolute HTTP or HTTPS URL.')
  }
  if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
    throw new Error('PlanManager MCP URL must use HTTP or HTTPS.')
  }

  return {
    servers: {
      planmanager: {
        enabled: Boolean(rawPlanManager.enabled),
        url: rawUrl.replace(/\/+$/, ''),
        token_env: 'PLANMANAGER_MCP_TOKEN',
      },
    },
  }
}

async function loadMcpConfig () {
  try {
    const raw = await fs.readFile(mcpConfigFile, 'utf8')
    return normalizeMcpConfig(JSON.parse(raw))
  } catch (err) {
    if (err.code !== 'ENOENT') throw err
    return { ...DEFAULT_MCP_CONFIG }
  }
}

async function saveMcpConfig (config) {
  const normalized = normalizeMcpConfig(config)
  await fs.mkdir(path.dirname(mcpConfigFile), { recursive: true })
  const tmpFile = `${mcpConfigFile}.tmp`
  await fs.writeFile(tmpFile, JSON.stringify(normalized, null, 2), { encoding: 'utf8', mode: 0o600 })
  await fs.rename(tmpFile, mcpConfigFile)
  await fs.chmod(mcpConfigFile, 0o600)
  return normalized
}

async function loadPersistedState () {
  try {
    const raw = await fs.readFile(storageFile, 'utf8')
    const parsed = JSON.parse(raw)
    return {
      sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
      currentId: typeof parsed.currentId === 'string' ? parsed.currentId : null,
    }
  } catch (err) {
    if (err.code === 'ENOENT') return { ...DEFAULT_PERSISTED_STATE }
    if (err instanceof SyntaxError) {
      const corruptFile = `${storageFile}.corrupt-${Date.now()}`
      await fs.rename(storageFile, corruptFile).catch(() => {})
      return { ...DEFAULT_PERSISTED_STATE }
    }
    throw err
  }
}

async function savePersistedState (state) {
  const nextState = {
    sessions: Array.isArray(state?.sessions) ? state.sessions : [],
    currentId: typeof state?.currentId === 'string' ? state.currentId : null,
  }

  await fs.mkdir(path.dirname(storageFile), { recursive: true })

  const tmpFile = `${storageFile}.tmp`
  await fs.writeFile(tmpFile, JSON.stringify(nextState, null, 2), 'utf8')
  await fs.rename(tmpFile, storageFile)

  return nextState
}

async function loadSecretsState () {
  try {
    const raw = await fs.readFile(secretsFile, 'utf8')
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch (err) {
    if (err.code === 'ENOENT') return {}
    if (err instanceof SyntaxError) {
      const corruptFile = `${secretsFile}.corrupt-${Date.now()}`
      await fs.rename(secretsFile, corruptFile).catch(() => {})
      return {}
    }
    throw err
  }
}

async function saveSecretsState (state) {
  await fs.mkdir(path.dirname(secretsFile), { recursive: true })

  const tmpFile = `${secretsFile}.tmp`
  await fs.writeFile(tmpFile, JSON.stringify(state, null, 2), 'utf8')
  await fs.rename(tmpFile, secretsFile)
}

function encryptSecret (value) {
  if (!value) return null
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Secure storage is unavailable on this Mac.')
  }
  return safeStorage.encryptString(value).toString('base64')
}

function decryptSecret (value) {
  if (!value) return ''
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Secure storage is unavailable on this Mac.')
  }
  return safeStorage.decryptString(Buffer.from(value, 'base64'))
}

async function loadProviderSecret (providerId) {
  const secrets = await loadSecretsState()
  return decryptSecret(secrets?.providers?.[providerId]?.apiKey)
}

async function saveProviderSecret (providerId, apiKey) {
  const secrets = await loadSecretsState()
  const nextSecrets = {
    ...secrets,
    providers: {
      ...(secrets.providers || {}),
      [providerId]: {
        apiKey: encryptSecret(apiKey),
      },
    },
  }

  await saveSecretsState(nextSecrets)
  return { ok: true }
}

async function loadAppSecret (key) {
  const secrets = await loadSecretsState()
  return decryptSecret(secrets?.app?.[key])
}

async function saveAppSecret (key, value) {
  const secrets = await loadSecretsState()
  const nextSecrets = {
    ...secrets,
    app: {
      ...(secrets.app || {}),
      [key]: encryptSecret(value),
    },
  }

  await saveSecretsState(nextSecrets)
  return { ok: true }
}

// ── Window ────────────────────────────────────────────────────────────────────

function createWindow () {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 860,
    minHeight: 560,
    backgroundColor: '#0d0f14',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  })

  mainWindow.loadFile('index.html')
  mainWindow.on('closed', () => { mainWindow = null })
}

function showSystemNotification ({ title, body }) {
  if (!Notification.isSupported()) return

  new Notification({
    title: title || 'AgentDesk',
    body: body || 'A background task finished.',
    silent: false,
  }).show()
}

// ── Python API spawn ──────────────────────────────────────────────────────────

async function spawnApi () {
  const pythonBin = resolvePythonBin()
  const apiScript = resolveApiScript()
  const homelabConfig = resolveHomelabConfig()
  const reflectionWebhookUrl = await loadAppSecret('daily_reflection_webhook_url')
  const reflectionToken = await loadAppSecret('daily_reflection_token')
  const planManagerToken = await loadAppSecret('planmanager_mcp_token')
  const mcpConfig = await loadMcpConfig()
  await saveMcpConfig(mcpConfig)

  apiProcess = spawn(pythonBin, [
    apiScript,
    '--host', API_HOST,
    '--port', String(API_PORT),
  ], {
    env: {
      ...process.env,
      HOMELAB_CONFIG: homelabConfig,
      DAILY_REFLECTION_WEBHOOK_URL: reflectionWebhookUrl || process.env.DAILY_REFLECTION_WEBHOOK_URL || '',
      DAILY_REFLECTION_TOKEN: reflectionToken || process.env.DAILY_REFLECTION_TOKEN || '',
      AGENTDESK_MCP_CONFIG: mcpConfigFile,
      PLANMANAGER_MCP_TOKEN: planManagerToken || process.env.PLANMANAGER_MCP_TOKEN || '',
    },
  })

  const fwd = (data) => {
    if (mainWindow) mainWindow.webContents.send('backend-log', data.toString())
  }
  apiProcess.stdout.on('data', fwd)
  apiProcess.stderr.on('data', fwd)

  apiProcess.on('error', (err) => {
    backendOnline = false
    if (mainWindow) {
      mainWindow.webContents.send('backend-log', `Failed to start backend: ${err.message}\n`)
      mainWindow.webContents.send('backend-status', { status: 'offline', error: err.message })
    }
  })

  apiProcess.on('exit', (code) => {
    backendOnline = false
    if (mainWindow) mainWindow.webContents.send('backend-status', { status: 'offline', code })
  })
}

async function restartApi () {
  if (apiProcess) {
    apiProcess.kill()
    apiProcess = null
  }
  backendOnline = false
  if (mainWindow) mainWindow.webContents.send('backend-status', { status: 'connecting' })
  await spawnApi()
}

// ── Health polling ────────────────────────────────────────────────────────────

async function pollHealth () {
  try {
    const res = await fetch(`${API_BASE}/health`, {
      signal: AbortSignal.timeout(2000),
    })
    const data = await res.json()
    if (data.ok) {
      if (!backendOnline) {
        backendOnline = true
        if (mainWindow) mainWindow.webContents.send('backend-status', { status: 'online' })
      }
    }
  } catch {
    if (backendOnline) {
      backendOnline = false
      if (mainWindow) mainWindow.webContents.send('backend-status', { status: 'connecting' })
    }
  }
}

// ── App lifecycle ─────────────────────────────────────────────────────────────

app.whenReady().then(() => {
  storageFile = getStorageFilePath()
  secretsFile = getSecretsFilePath()
  mcpConfigFile = getMcpConfigFilePath()

  ipcMain.handle('storage:load-sessions', async () => loadPersistedState())
  ipcMain.handle('storage:save-sessions', async (_, state) => savePersistedState(state))
  ipcMain.handle('secrets:load-provider-key', async (_, providerId) => loadProviderSecret(String(providerId || '')))
  ipcMain.handle('secrets:save-provider-key', async (_, providerId, apiKey) => (
    saveProviderSecret(String(providerId || ''), String(apiKey || ''))
  ))
  ipcMain.handle('secrets:load-app-secret', async (_, key) => loadAppSecret(String(key || '')))
  ipcMain.handle('secrets:save-app-secret', async (_, key, value) => (
    saveAppSecret(String(key || ''), String(value || ''))
  ))
  ipcMain.handle('mcp:load-config', async () => loadMcpConfig())
  ipcMain.handle('mcp:save-config', async (_, config) => saveMcpConfig(config))
  ipcMain.handle('backend:restart', async () => {
    await restartApi()
    return { ok: true }
  })
  ipcMain.handle('system:notify', async (_, payload) => showSystemNotification(payload || {}))

  createWindow()
  void spawnApi()

  // Give the API a moment to bind its port before first poll
  setTimeout(() => {
    pollHealth()
    pollTimer = setInterval(pollHealth, 4000)
  }, 1800)

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (pollTimer) clearInterval(pollTimer)
  if (apiProcess) apiProcess.kill()
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  if (apiProcess) apiProcess.kill()
})

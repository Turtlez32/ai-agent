const { app, BrowserWindow, Notification, ipcMain, safeStorage, dialog, shell } = require('electron')
const fs = require('node:fs/promises')
const fsSync = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')
const crypto = require('node:crypto')
const http = require('node:http')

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
      profiles: ['ollama-local', 'ollama-cloud', 'reflection'],
    },
    homelab: {
      enabled: false,
      url: 'http://10.3.40.23:8000/mcp',
      profiles: ['ollama-local', 'ollama-cloud', 'reflection'],
    },
    notion: {
      enabled: false,
      url: 'https://mcp.notion.com/mcp',
      auth: 'oauth',
      profiles: ['ollama-local', 'ollama-cloud', 'reflection'],
    },
  },
}

const DEFAULT_PERSISTED_STATE = {
  sessions: [],
  currentId: null,
}
const MAX_PROMPT_ATTACHMENT_BYTES = 64 * 1024
const DEFAULT_ATTACHMENT_FILTERS = [
  { name: 'Text files', extensions: ['txt', 'md', 'markdown', 'json', 'csv', 'tsv', 'js', 'ts', 'jsx', 'tsx', 'py', 'sh', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'html', 'css', 'xml', 'log', 'sql'] },
]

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
  const rawServers = rawConfig?.servers && typeof rawConfig.servers === 'object'
    ? rawConfig.servers
    : {}
  const servers = {}

  const mergedServers = {
    ...DEFAULT_MCP_CONFIG.servers,
    ...rawServers,
  }

  Object.entries(mergedServers).forEach(([rawName, rawServer]) => {
    const name = String(rawName || '').trim().toLowerCase()
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(name)) {
      throw new Error('MCP server names must use lowercase letters, numbers, underscores, or hyphens.')
    }

    const defaults = DEFAULT_MCP_CONFIG.servers[name] || {}
    const rawUrl = String(rawServer?.url || defaults.url || '').trim()
    let parsedUrl
    try {
      parsedUrl = new URL(rawUrl)
    } catch {
      throw new Error(`MCP server "${name}" must use an absolute HTTP or HTTPS URL.`)
    }
    if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
      throw new Error(`MCP server "${name}" must use HTTP or HTTPS.`)
    }

    const defaultProfiles = Array.isArray(defaults.profiles) ? defaults.profiles : []
    const savedProfiles = Array.isArray(rawServer?.profiles) ? rawServer.profiles : []
    const rawProfiles = [...defaultProfiles, ...savedProfiles]
    const profiles = [...new Set(rawProfiles.map(profile => String(profile || '').trim().toLowerCase()).filter(Boolean))]
    if (!profiles.length) {
      throw new Error(`MCP server "${name}" must have at least one profile.`)
    }

    const auth = String(rawServer?.auth || defaults.auth || 'bearer').trim().toLowerCase()
    if (!['bearer', 'oauth'].includes(auth)) {
      throw new Error(`MCP server "${name}" must use bearer or oauth authentication.`)
    }

    servers[name] = {
      enabled: Boolean(rawServer?.enabled),
      url: rawUrl.replace(/\/+$/, ''),
      profiles,
      auth,
    }
  })

  return { servers }
}

function mergeDefaultMcpServers (config) {
  return normalizeMcpConfig(config)
}

async function loadMcpSecrets (config) {
  const secrets = {}
  for (const [name, server] of Object.entries(config.servers)) {
    if (server.auth === 'oauth') {
      let oauth = null
      try {
        oauth = await refreshMcpOAuthCredential(name, server)
      } catch (error) {
        console.warn(`Could not refresh OAuth credential for MCP server ${name}:`, error.message)
      }
      secrets[name] = oauth?.access_token || ''
      continue
    }
    let token = await loadAppSecret(`mcp_server_${name}_token`)
    if (!token && name === 'planmanager') {
      token = await loadAppSecret('planmanager_mcp_token')
    }
    secrets[name] = token || ''
  }
  return secrets
}

function base64Url (value) {
  return Buffer.from(value).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_')
}

function makePkceChallenge (verifier) {
  return base64Url(crypto.createHash('sha256').update(verifier).digest())
}

async function fetchJson (url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { Accept: 'application/json', ...(options.headers || {}) },
  })
  if (!response.ok) throw new Error(`OAuth request failed (${response.status}).`)
  const payload = await response.json()
  if (!payload || typeof payload !== 'object') throw new Error('OAuth server returned an invalid response.')
  return payload
}

async function discoverMcpOAuth (resourceUrl) {
  const resource = new URL(resourceUrl)
  const candidates = [
    `${resource.toString().replace(/\/$/, '')}/.well-known/oauth-protected-resource`,
    `${resource.origin}/.well-known/oauth-protected-resource`,
  ]
  let protectedResource
  let lastError
  for (const url of candidates) {
    try {
      protectedResource = await fetchJson(url)
      break
    } catch (error) {
      lastError = error
    }
  }
  if (!protectedResource) throw lastError || new Error('Could not discover MCP OAuth metadata.')
  const authorizationServer = protectedResource.authorization_servers?.[0]
  if (!authorizationServer) throw new Error('MCP OAuth metadata did not specify an authorization server.')
  const issuer = new URL(authorizationServer)
  const metadata = await fetchJson(`${issuer.origin}/.well-known/oauth-authorization-server`)
  if (!metadata.authorization_endpoint || !metadata.token_endpoint) {
    throw new Error('OAuth authorization server metadata is incomplete.')
  }
  return { protectedResource, metadata }
}

async function loadMcpOAuthCredential (serverName) {
  const raw = await loadAppSecret(`mcp_server_${serverName}_oauth`)
  if (!raw) return null
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

async function saveMcpOAuthCredential (serverName, credential) {
  await saveAppSecret(`mcp_server_${serverName}_oauth`, JSON.stringify(credential))
}

async function refreshMcpOAuthCredential (serverName, server) {
  const credential = await loadMcpOAuthCredential(serverName)
  if (!credential?.access_token) return null
  if (!credential.refresh_token || !credential.expires_at || credential.expires_at > Date.now() + 60_000) return credential
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: credential.refresh_token,
    client_id: credential.client_id,
  })
  const token = await fetchJson(credential.token_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  })
  const next = {
    ...credential,
    access_token: token.access_token,
    refresh_token: token.refresh_token || credential.refresh_token,
    expires_at: token.expires_in ? Date.now() + Number(token.expires_in) * 1000 : null,
    resource: server.url,
  }
  await saveMcpOAuthCredential(serverName, next)
  return next
}

function startOAuthCallbackServer (expectedState) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((request, response) => {
      const callback = new URL(request.url, 'http://127.0.0.1')
      if (callback.pathname !== '/oauth/callback') {
        response.writeHead(404).end('Not found')
        return
      }
      if (callback.searchParams.get('state') !== expectedState || !callback.searchParams.get('code')) {
        response.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' })
        response.end('<h2>Notion connection failed</h2><p>You can close this window and try again in AgentDesk.</p>')
        server.emit('oauth-error', new Error('OAuth callback validation failed.'))
        return
      }
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      response.end('<h2>Notion connected</h2><p>You can close this window and return to AgentDesk.</p>')
      server.emit('oauth-code', callback.searchParams.get('code'))
    })
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') return reject(new Error('Could not start OAuth callback listener.'))
      resolve({ server, redirectUri: `http://127.0.0.1:${address.port}/oauth/callback` })
    })
  })
}

async function connectMcpOAuthServer (serverName) {
  const config = await loadMcpConfig()
  const server = config.servers[serverName]
  if (!server || server.auth !== 'oauth') throw new Error(`MCP server "${serverName}" does not use OAuth.`)

  const state = base64Url(crypto.randomBytes(32))
  const verifier = base64Url(crypto.randomBytes(48))
  const { server: callbackServer, redirectUri } = await startOAuthCallbackServer(state)
  try {
    const { metadata } = await discoverMcpOAuth(server.url)
    const registration = await fetchJson(metadata.registration_endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_name: 'AgentDesk',
        redirect_uris: [redirectUri],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      }),
    })
    if (!registration.client_id) throw new Error('OAuth client registration did not return a client ID.')
    const authorizeUrl = new URL(metadata.authorization_endpoint)
    authorizeUrl.searchParams.set('response_type', 'code')
    authorizeUrl.searchParams.set('client_id', registration.client_id)
    authorizeUrl.searchParams.set('redirect_uri', redirectUri)
    authorizeUrl.searchParams.set('state', state)
    authorizeUrl.searchParams.set('code_challenge', makePkceChallenge(verifier))
    authorizeUrl.searchParams.set('code_challenge_method', 'S256')
    authorizeUrl.searchParams.set('prompt', 'consent')

    const code = await new Promise(async (resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Notion authorization timed out.')), 5 * 60_000)
      callbackServer.once('oauth-code', code => { clearTimeout(timeout); resolve(code) })
      callbackServer.once('oauth-error', error => { clearTimeout(timeout); reject(error) })
      try {
        await shell.openExternal(authorizeUrl.toString())
      } catch (error) {
        clearTimeout(timeout)
        reject(error)
      }
    })
    const token = await fetchJson(metadata.token_endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code', code, redirect_uri: redirectUri,
        client_id: registration.client_id, code_verifier: verifier,
      }),
    })
    if (!token.access_token) throw new Error('OAuth token exchange did not return an access token.')
    await saveMcpOAuthCredential(serverName, {
      access_token: token.access_token,
      refresh_token: token.refresh_token || null,
      expires_at: token.expires_in ? Date.now() + Number(token.expires_in) * 1000 : null,
      client_id: registration.client_id,
      token_endpoint: metadata.token_endpoint,
      resource: server.url,
    })
    return { ok: true }
  } finally {
    callbackServer.close()
  }
}

async function disconnectMcpOAuthServer (serverName) {
  await saveAppSecret(`mcp_server_${serverName}_oauth`, '')
  return { ok: true }
}

async function loadMcpConfig () {
  try {
    const raw = await fs.readFile(mcpConfigFile, 'utf8')
    return mergeDefaultMcpServers(JSON.parse(raw))
  } catch (err) {
    if (err.code !== 'ENOENT') throw err
    return mergeDefaultMcpServers(DEFAULT_MCP_CONFIG)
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

function isProbablyBinary(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return false
  const sample = buffer.subarray(0, Math.min(buffer.length, 4096))
  for (const byte of sample) {
    if (byte === 0) return true
  }
  return false
}

async function readPromptAttachment(filePath) {
  const resolvedPath = path.resolve(String(filePath || ''))
  const stats = await fs.stat(resolvedPath)
  const fullBuffer = await fs.readFile(resolvedPath)
  if (isProbablyBinary(fullBuffer)) {
    throw new Error('This file looks binary and cannot be added as prompt text.')
  }

  const truncated = fullBuffer.length > MAX_PROMPT_ATTACHMENT_BYTES
  const buffer = truncated ? fullBuffer.subarray(0, MAX_PROMPT_ATTACHMENT_BYTES) : fullBuffer

  return {
    id: `${stats.mtimeMs}-${stats.size}-${path.basename(resolvedPath)}`,
    name: path.basename(resolvedPath),
    path: resolvedPath,
    size: stats.size,
    truncated,
    content: buffer.toString('utf8'),
  }
}

async function pickPromptFiles() {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile', 'multiSelections'],
    filters: DEFAULT_ATTACHMENT_FILTERS,
  })

  if (result.canceled || !Array.isArray(result.filePaths) || result.filePaths.length === 0) {
    return { canceled: true, files: [] }
  }

  const files = []
  const rejected = []

  for (const filePath of result.filePaths) {
    try {
      files.push(await readPromptAttachment(filePath))
    } catch (err) {
      rejected.push({
        path: path.resolve(String(filePath || '')),
        message: err instanceof Error ? err.message : String(err),
      })
    }
  }

  return { canceled: false, files, rejected }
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
  const mcpConfig = await loadMcpConfig()
  const mcpSecrets = await loadMcpSecrets(mcpConfig)
  await saveMcpConfig(mcpConfig)

  apiProcess = spawn(pythonBin, [
    apiScript,
    '--host', API_HOST,
    '--port', String(API_PORT),
  ], {
    env: {
      ...process.env,
      AGENTDESK_MCP_CONFIG: mcpConfigFile,
      AGENTDESK_MCP_SECRETS: JSON.stringify(mcpSecrets),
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
  ipcMain.handle('mcp:oauth-status', async (_, serverName) => {
    const credential = await loadMcpOAuthCredential(String(serverName || ''))
    return { connected: Boolean(credential?.access_token), expiresAt: credential?.expires_at || null }
  })
  ipcMain.handle('mcp:connect-oauth', async (_, serverName) => connectMcpOAuthServer(String(serverName || '')))
  ipcMain.handle('mcp:disconnect-oauth', async (_, serverName) => disconnectMcpOAuthServer(String(serverName || '')))
  ipcMain.handle('dialog:pick-prompt-files', async () => pickPromptFiles())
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

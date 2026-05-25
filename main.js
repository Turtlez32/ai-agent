const { app, BrowserWindow, ipcMain } = require('electron')
const path = require('node:path')
const { spawn } = require('node:child_process')

const PYTHON_BIN  = '/opt/homebrew/bin/python3.11'
const API_SCRIPT  = path.join(__dirname, 'homelab_api.py')
const API_HOST    = '127.0.0.1'
const API_PORT    = 8765
const API_BASE    = `http://${API_HOST}:${API_PORT}`

let mainWindow    = null
let apiProcess    = null
let pollTimer     = null
let backendOnline = false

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

// ── Python API spawn ──────────────────────────────────────────────────────────

function spawnApi () {
  apiProcess = spawn(PYTHON_BIN, [
    API_SCRIPT,
    '--host', API_HOST,
    '--port', String(API_PORT),
  ])

  const fwd = (data) => {
    if (mainWindow) mainWindow.webContents.send('backend-log', data.toString())
  }
  apiProcess.stdout.on('data', fwd)
  apiProcess.stderr.on('data', fwd)

  apiProcess.on('exit', (code) => {
    backendOnline = false
    if (mainWindow) mainWindow.webContents.send('backend-status', { status: 'offline', code })
  })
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
  createWindow()
  spawnApi()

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

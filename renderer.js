/* ── Constants ────────────────────────────────────────────────────────────── */

const API_BASE = 'http://127.0.0.1:8765'

const PROVIDER_PRESETS = {
  local: {
    label: 'Local OpenAI-compatible',
    model: 'gemma4:e4b',
    baseUrl: 'http://ai.turtleware.au:11434',
    apiKey: '',
    think: true,
  },
  openai: {
    label: 'OpenAI / Codex API',
    model: 'gpt-5.2-codex',
    baseUrl: 'https://api.openai.com/v1',
    apiKey: '',
    think: false,
  },
}

const DEFAULT_CONFIG = {
  provider: 'local',
  model: PROVIDER_PRESETS.local.model,
  baseUrl: PROVIDER_PRESETS.local.baseUrl,
  apiKey: '',
  maxIterations: 8,
  think: false,
}

/* ── State ────────────────────────────────────────────────────────────────── */

let sessions        = JSON.parse(localStorage.getItem('agentdesk-sessions') || '[]')
let currentId       = localStorage.getItem('agentdesk-current') || null
let config          = JSON.parse(localStorage.getItem('agentdesk-config') || JSON.stringify(DEFAULT_CONFIG))
let abortController = null
let isLoading       = false

/* ── DOM refs ─────────────────────────────────────────────────────────────── */

const sessionsList    = document.getElementById('sessions-list')
const chatArea        = document.getElementById('chat-area')
const userInput       = document.getElementById('user-input')
const sendBtn         = document.getElementById('send-btn')
const stopBtn         = document.getElementById('stop-btn')
const newSessionBtn   = document.getElementById('new-session-btn')
const agentStatusEl   = document.getElementById('agent-status-value')
const toolsCountEl    = document.getElementById('tools-count')
const modelBadgeEl    = document.getElementById('model-badge')
const modelDisplayEl  = document.getElementById('model-display')
const sessionTitleEl  = document.getElementById('session-title')
const settingsToggle  = document.getElementById('settings-toggle')
const settingsPanel   = document.getElementById('settings-panel')
const providerInput   = document.getElementById('cfg-provider')
const modelInput      = document.getElementById('cfg-model')
const baseUrlInput    = document.getElementById('cfg-baseurl')
const apiKeyInput     = document.getElementById('cfg-api-key')
const apiKeyHelpEl    = document.getElementById('cfg-api-key-help')
const thinkInput      = document.getElementById('cfg-think')
const maxIterInput    = document.getElementById('cfg-max-iter')
const welcomeMsg      = document.getElementById('welcome-msg')

/* ── Session helpers ──────────────────────────────────────────────────────── */

function getSession (id) { return sessions.find(s => s.id === id) }

function normalizeConfig (raw = {}) {
  const provider = raw.provider in PROVIDER_PRESETS ? raw.provider : DEFAULT_CONFIG.provider
  const preset = PROVIDER_PRESETS[provider]
  return {
    provider,
    model: String(raw.model || preset.model || DEFAULT_CONFIG.model),
    baseUrl: String(raw.baseUrl || preset.baseUrl || DEFAULT_CONFIG.baseUrl),
    apiKey: String(raw.apiKey || ''),
    maxIterations: Number.parseInt(raw.maxIterations, 10) || DEFAULT_CONFIG.maxIterations,
    think: Boolean(raw.think),
  }
}

function ensureSessionConfig (session) {
  if (!session) return DEFAULT_CONFIG
  session.config = normalizeConfig(session.config || config)
  return session.config
}

function getCurrentSession () {
  return getSession(currentId)
}

function getSessionConfig (session = getCurrentSession()) {
  return ensureSessionConfig(session)
}

function createSession () {
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
  const s  = {
    id,
    title: 'New Session',
    createdAt: new Date().toISOString(),
    messages: [],
    config: normalizeConfig(config),
  }
  sessions.unshift(s)
  return s
}

function persistSessions () {
  localStorage.setItem('agentdesk-sessions', JSON.stringify(sessions))
  localStorage.setItem('agentdesk-current', currentId)
}

function persistConfig () {
  localStorage.setItem('agentdesk-config', JSON.stringify(config))
}

function switchSession (id) {
  currentId = id
  persistSessions()
  syncSettingsFromSession()
  renderSessions()
  renderChat()
}

function updateCurrentSessionConfig ({ persistAsDefault = true } = {}) {
  const session = getCurrentSession()
  if (!session) return

  const nextConfig = normalizeConfig({
    provider: providerInput.value,
    model: modelInput.value.trim(),
    baseUrl: baseUrlInput.value.trim(),
    apiKey: apiKeyInput.value.trim(),
    maxIterations: maxIterInput.value,
    think: thinkInput.checked,
  })

  session.config = nextConfig
  if (persistAsDefault) {
    config = { ...nextConfig }
    persistConfig()
  }

  persistSessions()
  syncSettingsFromSession()
  renderSessions()
  renderSessionStatus()
}

/* ── Render sessions ──────────────────────────────────────────────────────── */

function renderSessions () {
  sessionsList.innerHTML = ''
  sessions.forEach(s => {
    const el  = document.createElement('div')
    el.className = 'history-item' + (s.id === currentId ? ' active' : '')
    const dot = s.id === currentId ? 'green' : 'muted'
    const cfg = getSessionConfig(s)
    el.innerHTML = `
      <div class="history-item-title">${esc(s.title)}</div>
      <div class="history-item-meta">
        <span class="status-dot ${dot}"></span>
        ${esc(cfg.provider === 'openai' ? 'OpenAI' : 'Local')} · ${relativeDate(s.createdAt)}
      </div>`
    el.addEventListener('click', () => switchSession(s.id))
    sessionsList.appendChild(el)
  })
}

/* ── Render chat ──────────────────────────────────────────────────────────── */

function renderChat () {
  chatArea.innerHTML = ''
  const s = getSession(currentId)
  if (!s) return

  sessionTitleEl.textContent = s.title
  renderSessionStatus()

  if (s.messages.length === 0) {
    chatArea.appendChild(welcomeMsg.cloneNode(true))
    return
  }

  s.messages.forEach(m => addBubble(m.role, m.content, m.toolEvents || []))
  scrollBottom()
}

function renderSessionStatus () {
  const sessionConfig = getSessionConfig()
  const providerLabel = sessionConfig.provider === 'openai' ? 'OpenAI' : 'Local'
  const modelLabel = `${providerLabel} · ${sessionConfig.model}`
  modelBadgeEl.textContent = modelLabel
  modelDisplayEl.textContent = modelLabel
}

function syncSettingsFromSession () {
  const sessionConfig = getSessionConfig()
  providerInput.value = sessionConfig.provider
  modelInput.value = sessionConfig.model
  baseUrlInput.value = sessionConfig.baseUrl
  apiKeyInput.value = sessionConfig.apiKey
  maxIterInput.value = sessionConfig.maxIterations
  thinkInput.checked = sessionConfig.think
  thinkInput.disabled = sessionConfig.provider !== 'local'
  apiKeyInput.required = sessionConfig.provider === 'openai'
  apiKeyHelpEl.textContent = sessionConfig.provider === 'openai'
    ? 'Use an OpenAI API key here. A ChatGPT/Codex subscription alone is not an API credential.'
    : 'First pass only: this is stored in local browser storage for the app, not the macOS keychain.'
  renderSessionStatus()
}

/* ── Message bubble ───────────────────────────────────────────────────────── */

function addBubble (role, content, toolEvents = []) {
  const wrap = document.createElement('div')
  wrap.className = `msg ${role}`

  if (role === 'user') {
    wrap.innerHTML = `
      <div class="msg-header"><div class="avatar user-av">U</div>You</div>
      <div class="msg-bubble">${esc(content)}</div>`
  } else {
    const toolHtml = toolEvents.map(te => `
      <div class="tool-block">
        <div class="tool-block-label">
          <span class="tool-tick ${te.ok ? 'ok' : 'err'}">${te.ok ? '✓' : '✗'}</span>
          Tool · ${esc(te.display_name || te.tool_name)}
        </div>
      </div>`).join('')

    wrap.innerHTML = `
      <div class="msg-header"><div class="avatar agent-av">A</div>Agent</div>
      ${toolHtml}
      <div class="msg-bubble">${esc(content)}</div>`
  }

  chatArea.appendChild(wrap)
  scrollBottom()
  return wrap
}

function showTyping () {
  const el = document.createElement('div')
  el.id = 'typing-wrap'
  el.className = 'msg agent'
  el.innerHTML = `
    <div class="msg-header"><div class="avatar agent-av">A</div>Agent</div>
    <div class="tool-block loading">
      <div class="tool-block-label">
        <span class="tool-spinner"></span>
        Tool · Working…
      </div>
      <div class="tool-block-note">Running the next check or tool call.</div>
    </div>
    <div class="typing-indicator">
      <div class="dot"></div><div class="dot"></div><div class="dot"></div>
    </div>`
  chatArea.appendChild(el)
  scrollBottom()
}

function removeTyping () {
  document.getElementById('typing-wrap')?.remove()
}

/* ── Send / Stop ──────────────────────────────────────────────────────────── */

async function handleSend () {
  const prompt = userInput.value.trim()
  if (!prompt || isLoading) return

  if (!currentId || !getSession(currentId)) {
    const s = createSession()
    currentId = s.id
  }
  const session = getSession(currentId)
  const sessionConfig = getSessionConfig(session)

  if (session.messages.length === 0) {
    session.title = prompt.length > 46 ? prompt.slice(0, 45) + '…' : prompt
    renderSessions()
  }

  document.getElementById('welcome-msg')?.remove()

  session.messages.push({ role: 'user', content: prompt, toolEvents: [], ts: new Date().toISOString() })
  persistSessions()
  addBubble('user', prompt)
  userInput.value = ''
  resizeTextarea()

  setLoading(true)
  showTyping()

  abortController = new AbortController()

  try {
    const res = await fetch(`${API_BASE}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt,
        provider: sessionConfig.provider,
        model: sessionConfig.model,
        base_url: sessionConfig.baseUrl,
        api_key: sessionConfig.apiKey,
        max_iterations: sessionConfig.maxIterations,
        think: sessionConfig.think,
      }),
      signal: abortController.signal,
    })

    removeTyping()

    if (!res.ok) {
      const text = await res.text()
      pushAgentMsg(session, `API error ${res.status}: ${text}`, [])
      return
    }

    const data       = await res.json()
    const answer     = data.answer || '(no answer)'
    const toolEvents = data.tool_events || []

    pushAgentMsg(session, answer, toolEvents)

  } catch (err) {
    removeTyping()
    if (err.name === 'AbortError') return
    pushAgentMsg(session, `Connection error: ${err.message}`, [])
  } finally {
    setLoading(false)
    abortController = null
  }
}

function pushAgentMsg (session, content, toolEvents) {
  session.messages.push({ role: 'agent', content, toolEvents, ts: new Date().toISOString() })
  persistSessions()
  addBubble('agent', content, toolEvents)
}

function setLoading (val) {
  isLoading = val
  userInput.disabled = val
  sendBtn.style.display = val ? 'none' : 'flex'
  stopBtn.style.display = val ? 'flex' : 'none'
}

/* ── Event listeners ──────────────────────────────────────────────────────── */

sendBtn.addEventListener('click', handleSend)

stopBtn.addEventListener('click', () => {
  abortController?.abort()
})

userInput.addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    handleSend()
  }
})

userInput.addEventListener('input', resizeTextarea)

newSessionBtn.addEventListener('click', () => {
  const s = createSession()
  currentId = s.id
  persistSessions()
  syncSettingsFromSession()
  renderSessions()
  renderChat()
  userInput.focus()
})

/* ── Settings panel ───────────────────────────────────────────────────────── */

settingsToggle.addEventListener('click', () => {
  settingsPanel.classList.toggle('open')
})

providerInput.addEventListener('change', () => {
  const preset = PROVIDER_PRESETS[providerInput.value] || PROVIDER_PRESETS.local
  modelInput.value = preset.model
  baseUrlInput.value = preset.baseUrl
  if (providerInput.value !== 'local') {
    thinkInput.checked = false
  }
  updateCurrentSessionConfig()
})

modelInput.addEventListener('change', () => updateCurrentSessionConfig())
baseUrlInput.addEventListener('change', () => updateCurrentSessionConfig())
apiKeyInput.addEventListener('change', () => updateCurrentSessionConfig())
maxIterInput.addEventListener('change', () => updateCurrentSessionConfig())
thinkInput.addEventListener('change', () => updateCurrentSessionConfig())

/* ── Backend status ───────────────────────────────────────────────────────── */

window.electronAPI.onBackendStatus(({ status }) => {
  if (status === 'online') {
    agentStatusEl.textContent  = '● Connected'
    agentStatusEl.className    = 'agent-status-value live'
    loadToolsCount()
  } else if (status === 'connecting') {
    agentStatusEl.textContent  = '◌ Connecting…'
    agentStatusEl.className    = 'agent-status-value warn'
  } else {
    agentStatusEl.textContent  = '○ Offline'
    agentStatusEl.className    = 'agent-status-value dead'
  }
})

async function loadToolsCount () {
  try {
    const res  = await fetch(`${API_BASE}/tools`)
    const data = await res.json()
    const n    = Array.isArray(data) ? data.length : (data.tools ? data.tools.length : '?')
    toolsCountEl.textContent = `${n} active`
  } catch {
    toolsCountEl.textContent = 'unavailable'
  }
}

/* ── Helpers ──────────────────────────────────────────────────────────────── */

function esc (str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function relativeDate (iso) {
  const diff = Date.now() - new Date(iso).getTime()
  if (diff < 60_000) return 'Just now'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`
  return new Date(iso).toLocaleDateString()
}

function scrollBottom () {
  chatArea.scrollTop = chatArea.scrollHeight
}

function resizeTextarea () {
  userInput.style.height = 'auto'
  userInput.style.height = Math.min(userInput.scrollHeight, 200) + 'px'
}

function migrateState () {
  config = normalizeConfig(config)
  sessions = sessions.map(session => ({
    ...session,
    config: normalizeConfig(session.config || config),
    messages: Array.isArray(session.messages) ? session.messages : [],
  }))
  persistConfig()
  persistSessions()
}

/* ── Init ─────────────────────────────────────────────────────────────────── */

;(function init () {
  migrateState()

  if (sessions.length === 0) {
    const s = createSession()
    currentId = s.id
  } else if (!currentId || !getSession(currentId)) {
    currentId = sessions[0].id
  }

  persistSessions()
  syncSettingsFromSession()
  renderSessions()
  renderChat()
  setLoading(false)
}())

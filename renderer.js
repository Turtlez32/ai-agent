/* ── Constants ────────────────────────────────────────────────────────────── */

const API_BASE = 'http://127.0.0.1:8765'

/* ── Markdown ─────────────────────────────────────────────────────────────── */

marked.use({ breaks: true, gfm: true })

const DEFAULT_CONFIG = {
  model:         'gemma4:e4b',
  baseUrl:       'http://ai.turtleware.au:11434',
  maxIterations: 8,
  think:         false,
}

const LONG_RUNNING_NOTIFICATION_MS = 15_000

/* ── State ────────────────────────────────────────────────────────────────── */

let sessions        = []
let currentId       = null
let config          = JSON.parse(localStorage.getItem('agentdesk-config')   || JSON.stringify(DEFAULT_CONFIG))
let abortController = null
let isLoading       = false

function readLegacySessionState () {
  return {
    sessions: JSON.parse(localStorage.getItem('agentdesk-sessions') || '[]'),
    currentId: localStorage.getItem('agentdesk-current') || null,
  }
}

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
const sessionTitleEl  = document.getElementById('session-title')
const settingsToggle  = document.getElementById('settings-toggle')
const settingsPanel   = document.getElementById('settings-panel')
const modelInput      = document.getElementById('cfg-model')
const baseUrlInput    = document.getElementById('cfg-baseurl')
const thinkInput      = document.getElementById('cfg-think')
const maxIterInput    = document.getElementById('cfg-max-iter')
const welcomeMsg      = document.getElementById('welcome-msg')

/* ── Session helpers ──────────────────────────────────────────────────────── */

function getSession (id) { return sessions.find(s => s.id === id) }

function createSession () {
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
  const s  = { id, title: 'New Session', createdAt: new Date().toISOString(), messages: [] }
  sessions.unshift(s)
  return s
}

async function persistSessions () {
  const nextState = {
    sessions,
    currentId,
  }

  await window.electronAPI.saveSessions(nextState)

  // Keep legacy storage aligned so existing installs can still downgrade safely.
  localStorage.setItem('agentdesk-sessions', JSON.stringify(sessions))
  if (currentId) localStorage.setItem('agentdesk-current', currentId)
  else localStorage.removeItem('agentdesk-current')
}

async function persistSessionsSafely () {
  try {
    await persistSessions()
  } catch (err) {
    console.error('Failed to persist sessions', err)
  }
}

function persistConfig () {
  localStorage.setItem('agentdesk-config', JSON.stringify(config))
}

async function switchSession (id) {
  currentId = id
  await persistSessionsSafely()
  renderSessions()
  renderChat()
}

/* ── Render sessions ──────────────────────────────────────────────────────── */

function renderSessions () {
  sessionsList.innerHTML = ''
  sessions.forEach(s => {
    const el  = document.createElement('div')
    el.className = 'history-item' + (s.id === currentId ? ' active' : '')
    const dot = s.id === currentId ? 'green' : 'muted'
    el.innerHTML = `
      <div class="history-item-title">${esc(s.title)}</div>
      <div class="history-item-meta">
        <span class="status-dot ${dot}"></span>
        ${relativeDate(s.createdAt)}
      </div>`
    el.addEventListener('click', () => { void switchSession(s.id) })
    sessionsList.appendChild(el)
  })
}

/* ── Render chat ──────────────────────────────────────────────────────────── */

function renderChat () {
  chatArea.innerHTML = ''
  const s = getSession(currentId)
  if (!s) return

  sessionTitleEl.textContent = s.title

  if (s.messages.length === 0) {
    chatArea.appendChild(welcomeMsg.cloneNode(true))
    return
  }

  s.messages.forEach(m => addBubble(m.role, m.content, m.toolEvents || []))
  scrollBottom()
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
      <div class="msg-bubble">${marked.parse(content)}</div>`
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
  const startedAt = Date.now()

  // Ensure active session
  if (!currentId || !getSession(currentId)) {
    const s = createSession()
    currentId = s.id
  }
  const session = getSession(currentId)

  // Auto-title on first message
  if (session.messages.length === 0) {
    session.title = prompt.length > 46 ? prompt.slice(0, 45) + '…' : prompt
    renderSessions()
  }

  // Clear welcome card if present
  document.getElementById('welcome-msg')?.remove()

  // Persist user message
  session.messages.push({ role: 'user', content: prompt, toolEvents: [], ts: new Date().toISOString() })
  await persistSessionsSafely()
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
        model:          config.model,
        base_url:       config.baseUrl,
        max_iterations: config.maxIterations,
        think:          config.think,
      }),
      signal: abortController.signal,
    })

    removeTyping()

    if (!res.ok) {
      const text = await res.text()
      pushAgentMsg(session, `API error ${res.status}: ${text}`, [])
      await notifyIfLongRunning({
        prompt,
        content: `API error ${res.status}: ${text}`,
        startedAt,
        ok: false,
      })
      return
    }

    const data       = await res.json()
    const answer     = data.answer || '(no answer)'
    const toolEvents = data.tool_events || []

    pushAgentMsg(session, answer, toolEvents)
    await notifyIfLongRunning({
      prompt,
      content: answer,
      startedAt,
      ok: true,
    })

  } catch (err) {
    removeTyping()
    if (err.name === 'AbortError') return
    pushAgentMsg(session, `Connection error: ${err.message}`, [])
    await notifyIfLongRunning({
      prompt,
      content: `Connection error: ${err.message}`,
      startedAt,
      ok: false,
    })
  } finally {
    setLoading(false)
    abortController = null
  }
}

function pushAgentMsg (session, content, toolEvents) {
  session.messages.push({ role: 'agent', content, toolEvents, ts: new Date().toISOString() })
  void persistSessionsSafely()
  addBubble('agent', content, toolEvents)
}

function setLoading (val) {
  isLoading = val
  userInput.disabled = val
  sendBtn.style.display = val ? 'none' : 'flex'
  stopBtn.style.display = val ? 'flex' : 'none'
}

async function notifyIfLongRunning ({ prompt, content, startedAt, ok }) {
  if (Date.now() - startedAt < LONG_RUNNING_NOTIFICATION_MS) return
  if (document.hasFocus()) return

  const title = ok ? 'Agent task finished' : 'Agent task needs attention'
  const trimmedPrompt = prompt.length > 60 ? `${prompt.slice(0, 57)}...` : prompt
  const summary = String(content || '').replace(/\s+/g, ' ').trim().slice(0, 140)
  const body = [
    trimmedPrompt ? `Prompt: ${trimmedPrompt}` : null,
    summary ? `${ok ? 'Result' : 'Details'}: ${summary}` : null,
  ].filter(Boolean).join('\n')

  try {
    await window.electronAPI.notify({ title, body })
  } catch (err) {
    console.error('Failed to show system notification', err)
  }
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
  void persistSessionsSafely()
  renderSessions()
  renderChat()
  userInput.focus()
})

/* ── Settings panel ───────────────────────────────────────────────────────── */

settingsToggle.addEventListener('click', () => {
  settingsPanel.classList.toggle('open')
})

function applyConfig () {
  config.model         = modelInput.value.trim()   || DEFAULT_CONFIG.model
  config.baseUrl       = baseUrlInput.value.trim() || DEFAULT_CONFIG.baseUrl
  config.maxIterations = parseInt(maxIterInput.value, 10) || DEFAULT_CONFIG.maxIterations
  config.think         = thinkInput.checked
  modelBadgeEl.textContent = config.model
  persistConfig()
}

modelInput.addEventListener('change',   applyConfig)
baseUrlInput.addEventListener('change', applyConfig)
maxIterInput.addEventListener('change', applyConfig)
thinkInput.addEventListener('change',   applyConfig)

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
    const n    = Array.isArray(data) ? data.length
               : (data.tools ? data.tools.length : '?')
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
  if (diff < 60_000)       return 'Just now'
  if (diff < 3_600_000)    return `${Math.floor(diff / 60_000)}m ago`
  if (diff < 86_400_000)   return `${Math.floor(diff / 3_600_000)}h ago`
  return new Date(iso).toLocaleDateString()
}

function scrollBottom () {
  chatArea.scrollTop = chatArea.scrollHeight
}

function resizeTextarea () {
  userInput.style.height = 'auto'
  userInput.style.height = Math.min(userInput.scrollHeight, 200) + 'px'
}

/* ── Init ─────────────────────────────────────────────────────────────────── */

async function init () {
  const diskState = await window.electronAPI.loadSessions()
  const legacyState = readLegacySessionState()

  sessions = Array.isArray(diskState?.sessions) ? diskState.sessions : []
  currentId = typeof diskState?.currentId === 'string' ? diskState.currentId : null

  if (sessions.length === 0 && legacyState.sessions.length > 0) {
    sessions = legacyState.sessions
    currentId = legacyState.currentId
  }

  // Seed settings inputs from stored config
  modelInput.value    = config.model
  baseUrlInput.value  = config.baseUrl
  maxIterInput.value  = config.maxIterations
  thinkInput.checked  = config.think
  modelBadgeEl.textContent = config.model

  // Ensure there is at least one session
  if (sessions.length === 0) {
    const s = createSession()
    currentId = s.id
  } else if (!currentId || !getSession(currentId)) {
    currentId = sessions[0].id
  }

  await persistSessions()
  renderSessions()
  renderChat()
  setLoading(false)
}

init().catch(err => {
  console.error('Failed to initialize session storage', err)

  const legacyState = readLegacySessionState()
  sessions = legacyState.sessions
  currentId = legacyState.currentId

  if (sessions.length === 0) {
    const s = createSession()
    currentId = s.id
  } else if (!currentId || !getSession(currentId)) {
    currentId = sessions[0].id
  }

  modelInput.value    = config.model
  baseUrlInput.value  = config.baseUrl
  maxIterInput.value  = config.maxIterations
  thinkInput.checked  = config.think
  modelBadgeEl.textContent = config.model

  renderSessions()
  renderChat()
  setLoading(false)
})

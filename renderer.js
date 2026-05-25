/* ── Constants ────────────────────────────────────────────────────────────── */

const API_BASE = 'http://127.0.0.1:8765'

const DEFAULT_CONFIG = {
  model:         'gemma4:e4b',
  baseUrl:       'http://ai.turtleware.au:11434',
  maxIterations: 8,
  think:         false,
}

/* ── State ────────────────────────────────────────────────────────────────── */

let sessions        = JSON.parse(localStorage.getItem('agentdesk-sessions') || '[]')
let currentId       = localStorage.getItem('agentdesk-current') || null
let config          = JSON.parse(localStorage.getItem('agentdesk-config')   || JSON.stringify(DEFAULT_CONFIG))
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

function persistSessions () {
  localStorage.setItem('agentdesk-sessions', JSON.stringify(sessions))
  localStorage.setItem('agentdesk-current',  currentId)
}

function persistConfig () {
  localStorage.setItem('agentdesk-config', JSON.stringify(config))
}

function switchSession (id) {
  currentId = id
  persistSessions()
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

;(function init () {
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

  persistSessions()
  renderSessions()
  renderChat()
  setLoading(false)
}())

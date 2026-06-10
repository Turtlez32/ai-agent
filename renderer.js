/* ── Constants ────────────────────────────────────────────────────────────── */

const API_BASE = 'http://127.0.0.1:8765'

/* ── Markdown ─────────────────────────────────────────────────────────────── */

marked.use({ breaks: true, gfm: true })

const PROVIDERS = {
  'ai-homelab': {
    name: 'AI Homelab',
    baseUrl: 'http://ai.turtleware.au:11434',
    model: 'gemma4:e4b',
    requiresApiKey: false,
  },
  'hermes-homelab': {
    name: 'Hermes Homelab',
    baseUrl: 'http://hermes.turtleware.au:8642/v1',
    model: 'hermes-agent',
    requiresApiKey: true,
  },
}

const SESSION_PROFILES = {
  chat: {
    name: 'Chat',
    placeholder: 'Ask anything or just chat…',
    welcomeTitle: 'General Chat',
    welcomeText: 'Use this profile for normal conversation, quick questions, and general help without tool calls.',
  },
  reflection: {
    name: 'Reflection',
    placeholder: 'Start your daily reflection, then save it when you are ready…',
    welcomeTitle: 'Daily Reflection',
    welcomeText: 'Use this profile for a guided reflection conversation. The save tool is available when your final entry is ready.',
  },
  homelab: {
    name: 'Homelab',
    placeholder: 'Ask the agent to inspect, run, or reason about your homelab…',
    welcomeTitle: 'Homelab Agent',
    welcomeText: 'Connected to your homelab MCP agent. Ask it to run checks, inspect services, or perform tasks on your cluster.',
  },
}

const DEFAULT_PROFILE_PROMPTS = {
  chat: [
    'You are a clear, helpful assistant.',
    'Answer directly and concisely.',
    'Do not expose your hidden reasoning.',
  ].join(' '),
  reflection: [
    'You are a thoughtful reflection assistant.',
    'Help the user explore ideas, patterns, tradeoffs, and next steps with clarity and empathy.',
    'Ask only when needed, and do not expose your hidden reasoning.',
  ].join(' '),
  homelab: [
    'You are a concise homelab assistant.',
    'Use homelab tools whenever they help answer accurately.',
    'Do not expose your reasoning.',
    'After tool results arrive, answer in 1-3 short sentences.',
    "Prefer the 'summary' field from tool results when it is present.",
  ].join(' '),
}

const DEFAULT_CONFIG = {
  providerId:    'ai-homelab',
  providerConfigs: Object.fromEntries(
    Object.entries(PROVIDERS).map(([id, provider]) => [
      id,
      { baseUrl: provider.baseUrl, model: provider.model },
    ])
  ),
  maxIterations: 8,
  think:         false,
}

function buildDefaultProfileConfig (profileId = 'chat') {
  return {
    providerId: DEFAULT_CONFIG.providerId,
    providerConfigs: Object.fromEntries(
      Object.entries(PROVIDERS).map(([id, provider]) => [
        id,
        { baseUrl: provider.baseUrl, model: provider.model },
      ])
    ),
    maxIterations: DEFAULT_CONFIG.maxIterations,
    think: DEFAULT_CONFIG.think,
    systemPrompt: DEFAULT_PROFILE_PROMPTS[profileId] || DEFAULT_PROFILE_PROMPTS.chat,
  }
}

DEFAULT_CONFIG.profiles = Object.fromEntries(
  Object.keys(SESSION_PROFILES).map(profileId => [profileId, buildDefaultProfileConfig(profileId)])
)

const DEFAULT_SESSION_PROFILE = 'homelab'

const LONG_RUNNING_NOTIFICATION_MS = 15_000

/* ── State ────────────────────────────────────────────────────────────────── */

let sessions        = []
let currentId       = null
let config          = normalizeConfig(
  JSON.parse(localStorage.getItem('agentdesk-config') || JSON.stringify(DEFAULT_CONFIG))
)
let abortController = null
let isLoading       = false
let providerSecrets = {}
let isEditingSessionTitle = false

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
const newSessionBtns  = Array.from(document.querySelectorAll('.new-session-btn'))
const agentStatusEl   = document.getElementById('agent-status-value')
const toolsCountEl    = document.getElementById('tools-count')
const modelBadgeEl    = document.getElementById('model-badge')
const modelDisplayEl  = document.getElementById('model-display')
const providerDisplayEl = document.getElementById('provider-display')
const sessionTitleEl  = document.getElementById('session-title')
const sessionTitleInputEl = document.getElementById('session-title-input')
const sessionTitleEditBtnEl = document.getElementById('session-title-edit-btn')
const sessionProfileEl = document.getElementById('session-profile')
const settingsToggle  = document.getElementById('settings-toggle')
const settingsPanel   = document.getElementById('settings-panel')
const providerInput   = document.getElementById('cfg-provider')
const modelInput      = document.getElementById('cfg-model')
const systemPromptInput = document.getElementById('cfg-system-prompt')
const baseUrlInput    = document.getElementById('cfg-baseurl')
const apiKeyInput     = document.getElementById('cfg-apikey')
const testConnectionBtn = document.getElementById('test-connection-btn')
const testConnectionStatusEl = document.getElementById('test-connection-status')
const thinkInput      = document.getElementById('cfg-think')
const maxIterInput    = document.getElementById('cfg-max-iter')
const welcomeMsg      = document.getElementById('welcome-msg')
const inputProgressEl = document.getElementById('input-progress')
const inputProgressLabelEl = document.getElementById('input-progress-label')
const inputProgressBoxes = Array.from(document.querySelectorAll('.input-progress-box'))

const inputProgressState = {
  timerId: null,
  active: false,
  index: 0,
  direction: 1,
  accentFrames: 0,
  label: 'Waiting for stream…',
  speedMs: 120,
}

function normalizeConfig (rawConfig) {
  const legacyProviderId = rawConfig?.providerId || DEFAULT_CONFIG.providerId
  const legacyProfileSeed = {
    providerId: legacyProviderId,
    providerConfigs: {},
    maxIterations: parseInt(rawConfig?.maxIterations, 10) || DEFAULT_CONFIG.maxIterations,
    think: Boolean(rawConfig?.think),
  }

  Object.entries(PROVIDERS).forEach(([id, provider]) => {
    const legacyBaseUrl = rawConfig?.baseUrl
    const legacyModel = rawConfig?.model
    const rawProviderConfig = rawConfig?.providerConfigs?.[id] || {}

    legacyProfileSeed.providerConfigs[id] = {
      baseUrl: rawProviderConfig.baseUrl || (id === legacyProviderId && legacyBaseUrl) || provider.baseUrl,
      model: rawProviderConfig.model || (id === legacyProviderId && legacyModel) || provider.model,
    }
  })

  const nextConfig = {
    providerId: legacyProviderId,
    providerConfigs: {},
    maxIterations: legacyProfileSeed.maxIterations,
    think: legacyProfileSeed.think,
    profiles: {},
  }

  Object.entries(PROVIDERS).forEach(([id, provider]) => {
    const legacyBaseUrl = rawConfig?.baseUrl
    const legacyModel = rawConfig?.model
    const rawProviderConfig = rawConfig?.providerConfigs?.[id] || {}

    nextConfig.providerConfigs[id] = {
      baseUrl: rawProviderConfig.baseUrl || (id === nextConfig.providerId && legacyBaseUrl) || provider.baseUrl,
      model: rawProviderConfig.model || (id === nextConfig.providerId && legacyModel) || provider.model,
    }
  })

  if (!PROVIDERS[nextConfig.providerId]) {
    nextConfig.providerId = DEFAULT_CONFIG.providerId
  }

  Object.keys(SESSION_PROFILES).forEach(profileId => {
    const rawProfile = rawConfig?.profiles?.[profileId] || legacyProfileSeed
    const normalizedProfile = {
      providerId: rawProfile?.providerId || legacyProfileSeed.providerId,
      providerConfigs: {},
      maxIterations: parseInt(rawProfile?.maxIterations, 10) || legacyProfileSeed.maxIterations,
      think: typeof rawProfile?.think === 'boolean' ? rawProfile.think : legacyProfileSeed.think,
      systemPrompt: typeof rawProfile?.systemPrompt === 'string'
        ? rawProfile.systemPrompt
        : (DEFAULT_PROFILE_PROMPTS[profileId] || DEFAULT_PROFILE_PROMPTS.chat),
    }

    Object.entries(PROVIDERS).forEach(([providerId, provider]) => {
      const rawProviderConfig = rawProfile?.providerConfigs?.[providerId] || {}
      const legacyProviderConfig = legacyProfileSeed.providerConfigs[providerId]

      normalizedProfile.providerConfigs[providerId] = {
        baseUrl: rawProviderConfig.baseUrl || legacyProviderConfig.baseUrl || provider.baseUrl,
        model: rawProviderConfig.model || legacyProviderConfig.model || provider.model,
      }
    })

    if (!PROVIDERS[normalizedProfile.providerId]) {
      normalizedProfile.providerId = legacyProfileSeed.providerId
    }

    nextConfig.profiles[profileId] = normalizedProfile
  })

  return nextConfig
}

function normalizeSessionProfile (profile) {
  const key = String(profile || DEFAULT_SESSION_PROFILE).trim().toLowerCase()
  if (key === 'general') return 'chat'
  return SESSION_PROFILES[key] ? key : DEFAULT_SESSION_PROFILE
}

function getSessionProfileId (session = getSession(currentId)) {
  return normalizeSessionProfile(session?.profileId || session?.profile)
}

function getCurrentProfileConfig () {
  return config.profiles[getSessionProfileId()] || config.profiles.chat || buildDefaultProfileConfig(getSessionProfileId())
}

function getActiveProviderId () {
  return getCurrentProfileConfig().providerId
}

function getProviderDefinition (providerId = getActiveProviderId()) {
  return PROVIDERS[providerId] || PROVIDERS[DEFAULT_CONFIG.providerId]
}

function getActiveProviderConfig () {
  const profileConfig = getCurrentProfileConfig()
  return profileConfig.providerConfigs[getActiveProviderId()] || DEFAULT_CONFIG.providerConfigs[DEFAULT_CONFIG.providerId]
}

function getSecretScopeKey (profileId, providerId) {
  return `profile:${profileId}:provider:${providerId}`
}

function getProfileSystemPrompt(profileId = getSessionProfileId()) {
  const savedPrompt = getCurrentProfileConfig().systemPrompt || ''
  return savedPrompt.trim() || DEFAULT_PROFILE_PROMPTS[profileId] || DEFAULT_PROFILE_PROMPTS.chat
}

async function loadScopedProviderKey (profileId, providerId) {
  const scopedKey = getSecretScopeKey(profileId, providerId)
  const scopedValue = await window.electronAPI.loadProviderKey(scopedKey)
  if (scopedValue) return scopedValue

  // Migrate older installs that stored one key per provider before profiles existed.
  return window.electronAPI.loadProviderKey(providerId)
}

function normalizeSession (session) {
  return {
    ...session,
    title: typeof session?.title === 'string' && session.title ? session.title : 'New Session',
    createdAt: typeof session?.createdAt === 'string' ? session.createdAt : new Date().toISOString(),
    messages: Array.isArray(session?.messages) ? session.messages : [],
    profileId: normalizeSessionProfile(session?.profileId || session?.profile),
  }
}

function getProfileDefinition (profile) {
  return SESSION_PROFILES[normalizeSessionProfile(profile)]
}

function renderInputProgress () {
  inputProgressEl.classList.toggle('active', inputProgressState.active)
  inputProgressLabelEl.textContent = inputProgressState.label

  inputProgressBoxes.forEach((box, idx) => {
    const distance = Math.abs(idx - inputProgressState.index)
    box.classList.toggle('active', inputProgressState.active && idx === inputProgressState.index)
    box.classList.toggle('trailing', inputProgressState.active && distance === 1)
    box.classList.toggle('accent', inputProgressState.active && inputProgressState.accentFrames > 0 && idx === inputProgressState.index)
  })
}

function scheduleInputProgressTick () {
  if (inputProgressState.timerId) {
    clearTimeout(inputProgressState.timerId)
  }
  if (!inputProgressState.active) return

  inputProgressState.timerId = setTimeout(() => {
    if (!inputProgressState.active) return

    const nextIndex = inputProgressState.index + inputProgressState.direction
    if (nextIndex > inputProgressBoxes.length - 1 || nextIndex < 0) {
      inputProgressState.direction *= -1
    }

    inputProgressState.index += inputProgressState.direction
    if (inputProgressState.index < 0) inputProgressState.index = 0
    if (inputProgressState.index > inputProgressBoxes.length - 1) inputProgressState.index = inputProgressBoxes.length - 1
    if (inputProgressState.accentFrames > 0) {
      inputProgressState.accentFrames -= 1
    }

    renderInputProgress()
    scheduleInputProgressTick()
  }, inputProgressState.speedMs)
}

function startInputProgress (label = 'Opening stream…') {
  inputProgressState.active = true
  inputProgressState.index = 0
  inputProgressState.direction = 1
  inputProgressState.accentFrames = 2
  inputProgressState.speedMs = 120
  inputProgressState.label = label
  renderInputProgress()
  scheduleInputProgressTick()
}

function stopInputProgress (label = 'Ready') {
  inputProgressState.active = false
  inputProgressState.label = label
  inputProgressState.accentFrames = 0
  if (inputProgressState.timerId) {
    clearTimeout(inputProgressState.timerId)
    inputProgressState.timerId = null
  }
  renderInputProgress()
}

function pulseInputProgress ({ label, speedMs, accent = true } = {}) {
  if (label) inputProgressState.label = label
  if (speedMs) inputProgressState.speedMs = speedMs
  if (accent) inputProgressState.accentFrames = 3
  if (inputProgressState.active) {
    renderInputProgress()
    scheduleInputProgressTick()
  }
}

/* ── Session helpers ──────────────────────────────────────────────────────── */

function getSession (id) { return sessions.find(s => s.id === id) }

function createSession (profileId = getSessionProfileId()) {
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
  const s  = normalizeSession({ id, title: 'New Session', createdAt: new Date().toISOString(), messages: [], profileId })
  sessions.unshift(s)
  return s
}

async function deleteSession (id) {
  const index = sessions.findIndex(s => s.id === id)
  if (index === -1) return

  const wasActive = currentId === id
  sessions.splice(index, 1)

  if (sessions.length === 0) {
    const nextSession = createSession()
    currentId = nextSession.id
  } else if (wasActive) {
    const fallback = sessions[Math.min(index, sessions.length - 1)]
    currentId = fallback.id
  }

  await persistSessionsSafely()
  renderSessions()
  renderChat()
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
  if (isEditingSessionTitle) {
    await stopSessionTitleEditing({ save: false })
  }
  const profileId = getSessionProfileId()
  const profileConfig = getCurrentProfileConfig()
  const providerId = profileConfig.providerId || DEFAULT_CONFIG.providerId
  const secretScopeKey = getSecretScopeKey(profileId, providerId)

  if (!Object.prototype.hasOwnProperty.call(providerSecrets, secretScopeKey)) {
    try {
      providerSecrets[secretScopeKey] = await loadScopedProviderKey(profileId, providerId) || ''
    } catch (err) {
      console.error('Failed to load provider API key', err)
      providerSecrets[secretScopeKey] = ''
      setConnectivityStatus(err.message, 'err')
    }
  }

  await persistSessionsSafely()
  maxIterInput.value = profileConfig.maxIterations || DEFAULT_CONFIG.maxIterations
  thinkInput.checked = Boolean(profileConfig.think)
  refreshProviderSettingsUI()
  refreshProviderBadges()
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
      <div class="history-item-main">
        <div class="history-item-title">${esc(s.title)}</div>
        <div class="history-item-meta">
          <span class="status-dot ${dot}"></span>
          ${esc(SESSION_PROFILES[getSessionProfileId(s)]?.name || 'Chat')} · ${relativeDate(s.createdAt)}
        </div>
      </div>
      <button class="history-delete-btn" type="button" aria-label="Delete conversation" title="Delete conversation">×</button>`
    el.addEventListener('click', () => { void switchSession(s.id) })
    el.querySelector('.history-delete-btn')?.addEventListener('click', event => {
      event.stopPropagation()
      void deleteSession(s.id)
    })
    sessionsList.appendChild(el)
  })
}

/* ── Render chat ──────────────────────────────────────────────────────────── */

function renderChat () {
  chatArea.innerHTML = ''
  const s = getSession(currentId)
  if (!s) return

  sessionTitleEl.textContent = s.title
  if (!isEditingSessionTitle) {
    sessionTitleInputEl.value = s.title
  }
  sessionProfileEl.value = getSessionProfileId(s)
  userInput.placeholder = getProfileDefinition(s.profileId).placeholder
  void loadToolsCount()

  if (s.messages.length === 0) {
    chatArea.appendChild(buildWelcomeCard(getSessionProfileId(s)))
    return
  }

  s.messages.forEach(m => addBubble(m.role, m.content, m.toolEvents || [], m.modelEvents || []))
  scrollBottom()
}

function startSessionTitleEditing () {
  const session = getSession(currentId)
  if (!session) return

  isEditingSessionTitle = true
  sessionTitleEl.classList.add('hidden')
  sessionTitleInputEl.classList.add('editing')
  sessionTitleInputEl.value = session.title || 'New Session'
  sessionTitleInputEl.focus()
  sessionTitleInputEl.select()
}

async function stopSessionTitleEditing ({ save = true } = {}) {
  const session = getSession(currentId)
  if (!session) return

  if (save) {
    const nextTitle = sessionTitleInputEl.value.trim() || 'New Session'
    session.title = nextTitle
    sessionTitleEl.textContent = nextTitle
    await persistSessionsSafely()
    renderSessions()
  } else {
    sessionTitleInputEl.value = session.title || 'New Session'
    sessionTitleEl.textContent = session.title || 'New Session'
  }

  isEditingSessionTitle = false
  sessionTitleEl.classList.remove('hidden')
  sessionTitleInputEl.classList.remove('editing')
}

function buildWelcomeCard (profile) {
  const profileDef = getProfileDefinition(profile)
  const card = welcomeMsg.cloneNode(true)
  const title = card.querySelector('h2')
  const body = card.querySelector('p')
  if (title) title.textContent = profileDef.welcomeTitle
  if (body) body.textContent = profileDef.welcomeText
  return card
}

/* ── Message bubble ───────────────────────────────────────────────────────── */

function renderModelEventsHtml (modelEvents = []) {
  return modelEvents.map(event => {
    const label = event.label || event.tool_name || event.type || 'Progress'
    const status = event.status ? ` · ${esc(event.status)}` : ''

    return `
      <div class="tool-block progress">
        <div class="tool-block-label">Stream · ${esc(label)}${status}</div>
      </div>`
  }).join('')
}

function renderToolEventsHtml (toolEvents = []) {
  return toolEvents.map(te => `
    <div class="tool-block">
      <div class="tool-block-label">
        <span class="tool-tick ${te.ok ? 'ok' : 'err'}">${te.ok ? '✓' : '✗'}</span>
        Tool · ${esc(te.display_name || te.tool_name)}
      </div>
    </div>`).join('')
}

function renderAgentBubbleInnerHtml (content, toolEvents = [], modelEvents = []) {
  return `
    <div class="msg-header"><div class="avatar agent-av">A</div>Agent</div>
    ${renderModelEventsHtml(modelEvents)}
    ${renderToolEventsHtml(toolEvents)}
    <div class="msg-bubble">${marked.parse(content || '')}</div>`
}

function addBubble (role, content, toolEvents = [], modelEvents = []) {
  const wrap = document.createElement('div')
  wrap.className = `msg ${role}`

  if (role === 'user') {
    wrap.innerHTML = `
      <div class="msg-header"><div class="avatar user-av">U</div>You</div>
      <div class="msg-bubble">${esc(content)}</div>`
  } else {
    wrap.innerHTML = renderAgentBubbleInnerHtml(content, toolEvents, modelEvents)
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
    <div class="typing-indicator">
      <div class="dot"></div><div class="dot"></div><div class="dot"></div>
    </div>`
  chatArea.appendChild(el)
  scrollBottom()
}

function removeTyping () {
  document.getElementById('typing-wrap')?.remove()
}

function createStreamingAgentBubble () {
  const wrap = addBubble('agent', '', [], [])
  const state = {
    content: '',
    toolEvents: [],
    modelEvents: [],
  }

  const render = () => {
    wrap.innerHTML = renderAgentBubbleInnerHtml(state.content, state.toolEvents, state.modelEvents)
    scrollBottom()
  }

  return {
    appendContent (delta) {
      state.content += String(delta || '')
      render()
    },
    setContent (content) {
      state.content = String(content || '')
      render()
    },
    addToolEvent (event) {
      state.toolEvents.push(event)
      render()
    },
    addModelEvent (event) {
      state.modelEvents.push(event)
      render()
    },
    syncFinalState ({ content, toolEvents, modelEvents }) {
      state.content = String(content || '')
      state.toolEvents = Array.isArray(toolEvents) ? [...toolEvents] : []
      state.modelEvents = Array.isArray(modelEvents) ? [...modelEvents] : []
      render()
    },
    getState () {
      return {
        content: state.content,
        toolEvents: [...state.toolEvents],
        modelEvents: [...state.modelEvents],
      }
    },
    remove () {
      wrap.remove()
    },
  }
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
  const profileId = getSessionProfileId(session)
  const activeProviderId = getActiveProviderId()
  const activeProviderConfig = getActiveProviderConfig()
  const currentProfileConfig = getCurrentProfileConfig()
  const apiKey = providerSecrets[getSecretScopeKey(profileId, activeProviderId)] || ''
  const systemPrompt = getProfileSystemPrompt(profileId)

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
  const streamBubble = createStreamingAgentBubble()
  let completed = false

  try {
    const res = await fetch(`${API_BASE}/chat/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt,
        model:          activeProviderConfig.model,
        base_url:       activeProviderConfig.baseUrl,
        profile:        profileId,
        api_key:        apiKey,
        system_prompt:  systemPrompt,
        max_iterations: currentProfileConfig.maxIterations,
        think:          currentProfileConfig.think,
      }),
      signal: abortController.signal,
    })

    removeTyping()

    if (!res.ok) {
      streamBubble.remove()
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

    const data = await consumeChatStream(res, streamBubble)
    const answer = data.answer || streamBubble.getState().content || '(no answer)'
    const toolEvents = data.tool_events || streamBubble.getState().toolEvents || []
    const modelEvents = data.model_events || streamBubble.getState().modelEvents || []

    streamBubble.syncFinalState({ content: answer, toolEvents, modelEvents })
    finalizeAgentMsg(session, answer, toolEvents, modelEvents)
    completed = true
    await notifyIfLongRunning({
      prompt,
      content: answer,
      startedAt,
      ok: true,
    })

  } catch (err) {
    removeTyping()
    if (err.name === 'AbortError') return
    streamBubble.remove()
    pushAgentMsg(session, `Connection error: ${err.message}`, [], [])
    await notifyIfLongRunning({
      prompt,
      content: `Connection error: ${err.message}`,
      startedAt,
      ok: false,
    })
  } finally {
    if (!completed && abortController?.signal.aborted) {
      streamBubble.remove()
    }
    setLoading(false)
    abortController = null
  }
}

async function consumeChatStream (res, streamBubble) {
  if (!res.body) {
    throw new Error('Streaming response body is unavailable.')
  }

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let finalData = null

  while (true) {
    const { value, done } = await reader.read()
    if (done) break

    buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n')
    const parts = buffer.split('\n\n')
    buffer = parts.pop() || ''

    for (const part of parts) {
      const event = parseSSEBlock(part)
      if (!event) continue

      if (event.event === 'content.delta') {
        pulseInputProgress({ label: 'Streaming answer…', speedMs: 90 })
        streamBubble.appendContent(event.data?.delta || '')
      } else if (event.event === 'model.progress') {
        const progressLabel = [event.data?.label || event.data?.tool_name || 'Provider progress', event.data?.status].filter(Boolean).join(' · ')
        pulseInputProgress({ label: progressLabel, speedMs: 82 })
        streamBubble.addModelEvent(event.data || {})
      } else if (event.event === 'tool.event') {
        const toolLabel = event.data?.display_name
          ? `Tool · ${event.data.display_name}`
          : (event.data?.tool_name ? `Tool · ${event.data.tool_name}` : 'Tool result received')
        pulseInputProgress({ label: toolLabel, speedMs: 76 })
        streamBubble.addToolEvent(event.data || {})
      } else if (event.event === 'done') {
        pulseInputProgress({ label: 'Finalizing response…', speedMs: 105 })
        finalData = event.data || {}
      } else if (event.event === 'error') {
        pulseInputProgress({ label: 'Stream error', speedMs: 130 })
        throw new Error(event.data?.error?.message || 'Streaming request failed.')
      }
    }
  }

  if (buffer.trim()) {
    const trailingEvent = parseSSEBlock(buffer)
    if (trailingEvent?.event === 'done') {
      finalData = trailingEvent.data || {}
    }
  }

  if (!finalData) {
    throw new Error('Streaming response finished without a final payload.')
  }
  return finalData
}

function parseSSEBlock (block) {
  const lines = String(block || '').split('\n')
  let eventName = 'message'
  const dataLines = []

  for (const line of lines) {
    if (line.startsWith('event:')) {
      eventName = line.slice(6).trim() || 'message'
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trimStart())
    }
  }

  if (dataLines.length === 0) return null

  return {
    event: eventName,
    data: JSON.parse(dataLines.join('\n')),
  }
}

function finalizeAgentMsg (session, content, toolEvents, modelEvents) {
  session.messages.push({ role: 'agent', content, toolEvents, modelEvents, ts: new Date().toISOString() })
  void persistSessionsSafely()
}

function pushAgentMsg (session, content, toolEvents, modelEvents = []) {
  session.messages.push({ role: 'agent', content, toolEvents, modelEvents, ts: new Date().toISOString() })
  void persistSessionsSafely()
  addBubble('agent', content, toolEvents, modelEvents)
}

function setLoading (val) {
  isLoading = val
  userInput.disabled = val
  sendBtn.style.display = val ? 'none' : 'flex'
  stopBtn.style.display = val ? 'flex' : 'none'
  if (val) startInputProgress('Opening stream…')
  else stopInputProgress('Ready')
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
  pulseInputProgress({ label: 'Aborting…', speedMs: 140 })
  abortController?.abort()
})

userInput.addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    handleSend()
  }
})

userInput.addEventListener('input', resizeTextarea)

sessionTitleEditBtnEl.addEventListener('click', () => {
  if (isEditingSessionTitle) {
    void stopSessionTitleEditing({ save: true })
    return
  }
  startSessionTitleEditing()
})

sessionTitleEl.addEventListener('dblclick', () => {
  startSessionTitleEditing()
})

sessionTitleInputEl.addEventListener('keydown', event => {
  if (event.key === 'Enter') {
    event.preventDefault()
    void stopSessionTitleEditing({ save: true })
  } else if (event.key === 'Escape') {
    event.preventDefault()
    void stopSessionTitleEditing({ save: false })
  }
})

sessionTitleInputEl.addEventListener('blur', () => {
  if (!isEditingSessionTitle) return
  void stopSessionTitleEditing({ save: true })
})

newSessionBtns.forEach(btn => {
  btn.addEventListener('click', async () => {
    const profileId = btn.dataset.profile || 'chat'
    const s = createSession(profileId)
    currentId = s.id
    const profileConfig = config.profiles[profileId] || buildDefaultProfileConfig(profileId)

    if (!config.profiles[profileId]) {
      config.profiles[profileId] = profileConfig
    }

    maxIterInput.value = profileConfig.maxIterations || DEFAULT_CONFIG.maxIterations
    thinkInput.checked = Boolean(profileConfig.think)
    systemPromptInput.value = profileConfig.systemPrompt || ''
    await persistSessionsSafely()
    renderSessions()
    renderChat()
    refreshProviderSettingsUI()
    refreshProviderBadges()
    userInput.focus()
  })
})

/* ── Settings panel ───────────────────────────────────────────────────────── */

settingsToggle.addEventListener('click', () => {
  settingsPanel.classList.toggle('open')
})

function populateProviderOptions () {
  providerInput.innerHTML = ''

  Object.entries(PROVIDERS).forEach(([id, provider]) => {
    const option = document.createElement('option')
    option.value = id
    option.textContent = provider.name
    providerInput.appendChild(option)
  })
}

function populateProfileOptions () {
  sessionProfileEl.innerHTML = ''

  Object.entries(SESSION_PROFILES).forEach(([id, profile]) => {
    const option = document.createElement('option')
    option.value = id
    option.textContent = profile.name
    sessionProfileEl.appendChild(option)
  })
}

function setConnectivityStatus (message = '', status = '') {
  testConnectionStatusEl.textContent = message
  testConnectionStatusEl.className = `settings-note${status ? ` ${status}` : ''}`
}

function refreshProviderSettingsUI () {
  const profileId = getSessionProfileId()
  const profileConfig = getCurrentProfileConfig()
  const providerId = profileConfig.providerId
  const provider = getProviderDefinition(providerId)
  const providerConfig = profileConfig.providerConfigs[providerId] || DEFAULT_CONFIG.providerConfigs[DEFAULT_CONFIG.providerId]

  providerInput.value = providerId
  modelInput.value = providerConfig.model
  systemPromptInput.value = profileConfig.systemPrompt || ''
  baseUrlInput.value = providerConfig.baseUrl
  apiKeyInput.value = providerSecrets[getSecretScopeKey(profileId, providerId)] || ''
  apiKeyInput.placeholder = provider.requiresApiKey
    ? 'Required for this provider'
    : 'Optional unless required by provider'
}

function refreshProviderBadges () {
  const provider = getProviderDefinition()
  const providerConfig = getActiveProviderConfig()

  providerDisplayEl.textContent = provider.name
  modelDisplayEl.textContent = providerConfig.model
  modelBadgeEl.textContent = providerConfig.model
}

function applyConfig () {
  const profileId = getSessionProfileId()
  const profileConfig = getCurrentProfileConfig()
  const providerId = providerInput.value || DEFAULT_CONFIG.providerId
  const providerDefaults = getProviderDefinition(providerId)

  profileConfig.providerId = providerId
  profileConfig.providerConfigs[providerId] = {
    model: modelInput.value.trim() || providerDefaults.model,
    baseUrl: baseUrlInput.value.trim() || providerDefaults.baseUrl,
  }
  profileConfig.maxIterations = parseInt(maxIterInput.value, 10) || DEFAULT_CONFIG.maxIterations
  profileConfig.think = thinkInput.checked
  profileConfig.systemPrompt = systemPromptInput.value

  const secretScopeKey = getSecretScopeKey(profileId, providerId)
  providerSecrets[secretScopeKey] = apiKeyInput.value.trim()
  void window.electronAPI.saveProviderKey(secretScopeKey, providerSecrets[secretScopeKey]).catch(err => {
    console.error('Failed to save provider API key', err)
    setConnectivityStatus(err.message, 'err')
  })

  refreshProviderBadges()
  persistConfig()
}

async function handleProviderChange () {
  const profileId = getSessionProfileId()
  const profileConfig = getCurrentProfileConfig()
  const previousProviderId = profileConfig.providerId
  const previousDefaults = getProviderDefinition(previousProviderId)

  profileConfig.providerConfigs[previousProviderId] = {
    model: modelInput.value.trim() || previousDefaults.model,
    baseUrl: baseUrlInput.value.trim() || previousDefaults.baseUrl,
  }
  profileConfig.maxIterations = parseInt(maxIterInput.value, 10) || DEFAULT_CONFIG.maxIterations
  profileConfig.think = thinkInput.checked
  const previousSecretScopeKey = getSecretScopeKey(profileId, previousProviderId)
  providerSecrets[previousSecretScopeKey] = apiKeyInput.value.trim()
  void window.electronAPI.saveProviderKey(previousSecretScopeKey, providerSecrets[previousSecretScopeKey]).catch(err => {
    console.error('Failed to save provider API key', err)
    setConnectivityStatus(err.message, 'err')
  })

  const nextProviderId = providerInput.value || DEFAULT_CONFIG.providerId
  const nextSecretScopeKey = getSecretScopeKey(profileId, nextProviderId)

  if (!Object.prototype.hasOwnProperty.call(providerSecrets, nextSecretScopeKey)) {
    try {
      providerSecrets[nextSecretScopeKey] = await loadScopedProviderKey(profileId, nextProviderId) || ''
    } catch (err) {
      console.error('Failed to load provider API key', err)
      providerSecrets[nextSecretScopeKey] = ''
      setConnectivityStatus(err.message, 'err')
    }
  }

  profileConfig.providerId = nextProviderId
  refreshProviderSettingsUI()
  refreshProviderBadges()
  persistConfig()
  setConnectivityStatus('')
}

async function testConnection () {
  applyConfig()

  const profileId = getSessionProfileId()
  const providerId = getActiveProviderId()
  const providerConfig = getActiveProviderConfig()
  const provider = getProviderDefinition(providerId)
  const secretScopeKey = getSecretScopeKey(profileId, providerId)

  if (provider.requiresApiKey && !providerSecrets[secretScopeKey]) {
    setConnectivityStatus('API key required', 'err')
    return
  }

  testConnectionBtn.disabled = true
  setConnectivityStatus('Testing…')

  try {
    const res = await fetch(`${API_BASE}/test-connection`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        base_url: providerConfig.baseUrl,
        api_key: providerSecrets[secretScopeKey] || '',
      }),
    })
    const data = await res.json()

    if (data.ok) {
      const count = Number.isFinite(data.models_count) ? `${data.models_count} model(s)` : 'success'
      setConnectivityStatus(`Connected · ${count}`, 'ok')
      return
    }

    const message = data?.error?.message || 'Connection failed'
    setConnectivityStatus(message, 'err')
  } catch (err) {
    setConnectivityStatus(err.message, 'err')
  } finally {
    testConnectionBtn.disabled = false
  }
}

providerInput.addEventListener('change', handleProviderChange)
sessionProfileEl.addEventListener('change', () => {
  void updateSessionProfile(sessionProfileEl.value)
})
modelInput.addEventListener('change', applyConfig)
systemPromptInput.addEventListener('input', applyConfig)
baseUrlInput.addEventListener('change', applyConfig)
apiKeyInput.addEventListener('change', applyConfig)
maxIterInput.addEventListener('change', applyConfig)
thinkInput.addEventListener('change', applyConfig)
testConnectionBtn.addEventListener('click', () => { void testConnection() })

/* ── Backend status ───────────────────────────────────────────────────────── */

window.electronAPI.onBackendStatus(({ status }) => {
  if (status === 'online') {
    agentStatusEl.textContent  = '● Connected'
    agentStatusEl.className    = 'agent-status-value live'
    void loadToolsCount()
  } else if (status === 'connecting') {
    agentStatusEl.textContent  = '◌ Connecting…'
    agentStatusEl.className    = 'agent-status-value warn'
  } else {
    agentStatusEl.textContent  = '○ Offline'
    agentStatusEl.className    = 'agent-status-value dead'
  }
})

async function loadToolsCount () {
  const session = getSession(currentId)
  const profile = getSessionProfileId(session)
  try {
    const res  = await fetch(`${API_BASE}/tools?profile=${encodeURIComponent(profile)}`)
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

async function updateSessionProfile (profile) {
  const session = getSession(currentId)
  if (!session) return

  session.profileId = normalizeSessionProfile(profile)
  const profileId = session.profileId
  const profileConfig = config.profiles[profileId] || buildDefaultProfileConfig(profileId)
  const providerId = profileConfig.providerId || DEFAULT_CONFIG.providerId
  const secretScopeKey = getSecretScopeKey(profileId, providerId)

  if (!config.profiles[profileId]) {
    config.profiles[profileId] = profileConfig
  }

  if (!Object.prototype.hasOwnProperty.call(providerSecrets, secretScopeKey)) {
    try {
      providerSecrets[secretScopeKey] = await loadScopedProviderKey(profileId, providerId) || ''
    } catch (err) {
      console.error('Failed to load provider API key', err)
      providerSecrets[secretScopeKey] = ''
      setConnectivityStatus(err.message, 'err')
    }
  }

  maxIterInput.value = profileConfig.maxIterations || DEFAULT_CONFIG.maxIterations
  thinkInput.checked = Boolean(profileConfig.think)
  systemPromptInput.value = profileConfig.systemPrompt || ''
  await persistSessionsSafely()
  renderSessions()
  renderChat()
  refreshProviderSettingsUI()
  refreshProviderBadges()
}

function resizeTextarea () {
  userInput.style.height = 'auto'
  userInput.style.height = Math.min(userInput.scrollHeight, 200) + 'px'
}

/* ── Init ─────────────────────────────────────────────────────────────────── */

async function init () {
  const diskState = await window.electronAPI.loadSessions()
  const legacyState = readLegacySessionState()

  sessions = Array.isArray(diskState?.sessions) ? diskState.sessions.map(normalizeSession) : []
  currentId = typeof diskState?.currentId === 'string' ? diskState.currentId : null

  if (sessions.length === 0 && legacyState.sessions.length > 0) {
    sessions = legacyState.sessions.map(normalizeSession)
    currentId = legacyState.currentId
  }

  populateProviderOptions()
  populateProfileOptions()

  // Ensure there is at least one session
  if (sessions.length === 0) {
    const s = createSession()
    currentId = s.id
  } else if (!currentId || !getSession(currentId)) {
    currentId = sessions[0].id
  }

  for (const profileId of Object.keys(SESSION_PROFILES)) {
    const profileConfig = config.profiles[profileId] || buildDefaultProfileConfig(profileId)
    config.profiles[profileId] = profileConfig

    Object.keys(PROVIDERS).forEach(providerId => {
      profileConfig.providerConfigs[providerId] = profileConfig.providerConfigs[providerId] || {
        baseUrl: PROVIDERS[providerId].baseUrl,
        model: PROVIDERS[providerId].model,
      }
    })

    const providerId = profileConfig.providerId || DEFAULT_CONFIG.providerId
    const secretScopeKey = getSecretScopeKey(profileId, providerId)
    providerSecrets[secretScopeKey] = await loadScopedProviderKey(profileId, providerId) || ''
  }

  const currentProfileConfig = getCurrentProfileConfig()
  maxIterInput.value = currentProfileConfig.maxIterations
  thinkInput.checked = currentProfileConfig.think
  refreshProviderSettingsUI()
  refreshProviderBadges()

  await persistSessions()
  renderSessions()
  renderChat()
  setLoading(false)
}

init().catch(err => {
  console.error('Failed to initialize session storage', err)

  const legacyState = readLegacySessionState()
  sessions = legacyState.sessions.map(normalizeSession)
  currentId = legacyState.currentId

  if (sessions.length === 0) {
    const s = createSession()
    currentId = s.id
  } else if (!currentId || !getSession(currentId)) {
    currentId = sessions[0].id
  }

  populateProviderOptions()
  populateProfileOptions()
  const currentProfileConfig = getCurrentProfileConfig()
  maxIterInput.value = currentProfileConfig.maxIterations
  thinkInput.checked = currentProfileConfig.think
  refreshProviderSettingsUI()
  refreshProviderBadges()

  renderSessions()
  renderChat()
  setLoading(false)
})

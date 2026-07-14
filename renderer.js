/* ── Constants ────────────────────────────────────────────────────────────── */

const API_BASE = 'http://127.0.0.1:8765'

/* ── Markdown ─────────────────────────────────────────────────────────────── */

marked.use({ breaks: true, gfm: true })

const PROVIDERS = {
  'ollama-local': {
    name: 'Ollama Local',
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: '',
    requiresApiKey: false,
  },
  'ollama-cloud': {
    name: 'Ollama Cloud',
    baseUrl: '',
    model: '',
    requiresApiKey: true,
  },
}

const SESSION_PROFILES = {
  'ollama-local': {
    name: 'Ollama Local',
    placeholder: 'Chat with your local Ollama server and attached MCP tools…',
    welcomeTitle: 'Ollama Local',
    welcomeText: 'Use this profile for your local Ollama-compatible server. Configure its own endpoint, model, and MCP tool access separately from cloud.',
  },
  'ollama-cloud': {
    name: 'Ollama Cloud',
    placeholder: 'Chat with Ollama Cloud and attached MCP tools…',
    welcomeTitle: 'Ollama Cloud',
    welcomeText: 'Use this profile for Ollama Cloud. It keeps its own endpoint, API key, model, and MCP tool access separate from local.',
  },
  reflection: {
    name: 'Reflection',
    placeholder: 'Start a guided reflection interview with Ollama Cloud…',
    welcomeTitle: 'Reflection',
    welcomeText: 'Use this profile for guided reflection sessions. It keeps its own Ollama Cloud endpoint, credentials, system prompt, and tool access separate from general chat.',
  },
}

const DEFAULT_PROFILE_PROMPTS = {
  'ollama-local': [
    'You are a clear, helpful assistant.',
    'This profile is used with a local Ollama-compatible server.',
    'Use available MCP tools when they help answer accurately.',
    'Answer directly and concisely.',
    'Do not expose your hidden reasoning.',
  ].join(' '),
  'ollama-cloud': [
    'You are a clear, helpful assistant.',
    'This profile is used with Ollama Cloud.',
    'Use available MCP tools when they help answer accurately.',
    'Answer directly and concisely.',
    'Do not expose your hidden reasoning.',
  ].join(' '),
  reflection: [
    'You are a calm, structured reflection interviewer.',
    'This profile is used with Ollama Cloud for guided interview-style reflection sessions.',
    'Ask one question at a time, listen to the user answer, and use prior answers as context for the next question.',
    'Guide the conversation with concise, supportive questions instead of long explanations.',
    'Use available MCP tools only when they help complete the workflow accurately.',
    'Do not expose your hidden reasoning.',
  ].join(' '),
}

const PROFILE_PROVIDER_DEFAULTS = {
  'ollama-local': 'ollama-local',
  'ollama-cloud': 'ollama-cloud',
  reflection: 'ollama-cloud',
}

const DEFAULT_CONFIG = {
  providerId:    'ollama-local',
  providerConfigs: Object.fromEntries(
    Object.entries(PROVIDERS).map(([id, provider]) => [
      id,
      { baseUrl: provider.baseUrl, model: provider.model },
    ])
  ),
  maxIterations: 8,
  think:         false,
}

function buildDefaultProfileConfig (profileId) {
  const normalizedProfileId = profileId || 'ollama-local'
  const defaultProviderId = PROFILE_PROVIDER_DEFAULTS[normalizedProfileId] || DEFAULT_CONFIG.providerId
  return {
    providerId: defaultProviderId,
    providerConfigs: Object.fromEntries(
      Object.entries(PROVIDERS).map(([id, provider]) => [
        id,
        { baseUrl: provider.baseUrl, model: provider.model },
      ])
    ),
    maxIterations: DEFAULT_CONFIG.maxIterations,
    think: DEFAULT_CONFIG.think,
    systemPrompt: DEFAULT_PROFILE_PROMPTS[normalizedProfileId] || DEFAULT_PROFILE_PROMPTS['ollama-local'],
  }
}

DEFAULT_CONFIG.profiles = Object.fromEntries(
  Object.keys(SESSION_PROFILES).map(profileId => [profileId, buildDefaultProfileConfig(profileId)])
)

const DEFAULT_SESSION_PROFILE = 'ollama-local'

const LONG_RUNNING_NOTIFICATION_MS = 15_000
const STREAM_CONNECT_TIMEOUT_MS = 30_000
const STREAM_ACTIVITY_TIMEOUT_MS = 30_000
const STREAM_MAX_RETRIES = 1
const PROMPT_HISTORY_STORAGE_KEY = 'agentdesk-prompt-history'
const PROMPT_HISTORY_LIMIT = 100
const MAX_ATTACHMENT_COUNT = 6
const MCP_CONTEXT_PER_RESULT_LIMIT = 4_000
const MCP_CONTEXT_PER_MESSAGE_LIMIT = 4_000
const MAX_API_HISTORY_MESSAGES = 16
const MAX_API_HISTORY_CHARACTERS = 20_000
const MAX_REFLECTION_API_HISTORY_MESSAGES = 80
const MAX_REFLECTION_API_HISTORY_CHARACTERS = 60_000

function toApiMessageRole (role) {
  if (role === 'agent') return 'assistant'
  return role
}

function buildApiConversationMessages (session) {
  if (!Array.isArray(session?.messages)) return []
  const isReflection = getSessionProfileId(session) === 'reflection'
  const historyMessageLimit = isReflection ? MAX_REFLECTION_API_HISTORY_MESSAGES : MAX_API_HISTORY_MESSAGES
  const historyCharacterLimit = isReflection ? MAX_REFLECTION_API_HISTORY_CHARACTERS : MAX_API_HISTORY_CHARACTERS

  const recentMessages = session.messages
    .filter(message => ['user', 'agent', 'assistant'].includes(message?.role))
    .map(message => ({
      role: toApiMessageRole(message.role),
      // Older sessions may contain large raw tool payloads. Tool output is data, not durable chat history.
      content: String(message.apiContent || message.content || '')
        .replace(/\n*<MCP_TOOL_CONTEXT[\s\S]*?<\/MCP_TOOL_CONTEXT>/g, '')
        .trim(),
    }))
    .filter(message => message.content)

  const selected = []
  let remaining = historyCharacterLimit
  for (const message of recentMessages.slice(-historyMessageLimit).reverse()) {
    if (message.content.length > remaining && selected.length > 0) continue
    selected.push({
      ...message,
      content: message.content.slice(Math.max(0, message.content.length - remaining)),
    })
    remaining -= message.content.length
    if (remaining <= 0) break
  }
  return selected.reverse()
}

function buildMcpContext (toolEvents = []) {
  const entries = []
  let remaining = MCP_CONTEXT_PER_MESSAGE_LIMIT
  for (const event of toolEvents) {
    // Only a successful Notion fetch carries durable schema information useful on a later turn.
    if (event?.tool_name !== 'mcp__notion__notion-fetch' || event?.result?.ok !== true || remaining <= 0) continue
    const result = event?.result
    let serialized = ''
    try {
      serialized = JSON.stringify(result)
    } catch {
      serialized = String(result || '')
    }
    const clipped = serialized.slice(0, Math.min(MCP_CONTEXT_PER_RESULT_LIMIT, remaining))
    entries.push(`${event.tool_name}: ${clipped}${clipped.length < serialized.length ? '…' : ''}`)
    remaining -= clipped.length
  }
  return entries.length
    ? `\n\n<MCP_TOOL_CONTEXT data_only="true">\n${entries.join('\n')}\n</MCP_TOOL_CONTEXT>`
    : ''
}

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
let currentView = 'chat'
let profileSaveStatusTimer = null
let mcpSaveStatusTimer = null
let promptHistory = loadPromptHistory()
let promptHistoryIndex = -1
let promptHistoryDraft = ''
let pendingAttachments = []
let toolbarStatusTimeout = null
let toolsPopoverOpen = false
let availableToolsState = {
  profile: null,
  tools: [],
  status: 'idle',
  error: '',
}
let appSecrets = {
  mcpTokens: {
    planmanager: '',
    homelab: '',
  },
}
let mcpConfig = {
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
const diagnosticsState = {
  provider: {
    status: 'Not tested',
    detail: 'Run a connection test to verify the selected provider profile.',
    tone: '',
  },
  backend: {
    status: 'Connecting…',
    detail: 'Waiting for the local AgentDesk bridge status.',
    tone: 'warn',
  },
  mcp: {
    status: 'Checking…',
    detail: 'Waiting for remote MCP server discovery status.',
    tone: '',
  },
  tools: {
    status: 'Checking…',
    detail: 'Waiting for profile-scoped tool discovery.',
    tone: '',
  },
}

class StreamInterruptedError extends Error {
  constructor (message, options = {}) {
    super(message)
    this.name = 'StreamInterruptedError'
    this.code = options.code || 'stream_interrupted'
    this.retryable = Boolean(options.retryable)
    this.hasVisibleContent = Boolean(options.hasVisibleContent)
    this.hasToolActivity = Boolean(options.hasToolActivity)
  }
}

/* ── DOM refs ─────────────────────────────────────────────────────────────── */

const sessionsList    = document.getElementById('sessions-list')
const chatArea        = document.getElementById('chat-area')
const userInput       = document.getElementById('user-input')
const sendBtn         = document.getElementById('send-btn')
const stopBtn         = document.getElementById('stop-btn')
const filePillBtn     = document.getElementById('file-pill')
const toolsPillBtn    = document.getElementById('tools-pill')
const toolbarStatusEl = document.getElementById('toolbar-status')
const attachmentStripEl = document.getElementById('attachment-strip')
const toolsPopoverEl = document.getElementById('tools-popover')
const toolsPopoverSubtitleEl = document.getElementById('tools-popover-subtitle')
const toolsPopoverBodyEl = document.getElementById('tools-popover-body')
const newSessionBtns  = Array.from(document.querySelectorAll('.new-session-btn'))
const agentStatusEl   = document.getElementById('agent-status-value')
const toolsCountEl    = document.getElementById('tools-count')
const mcpServersStatusEl = document.getElementById('mcp-servers-status')
const notionStatusValueEl = document.getElementById('notion-status-value')
const notionLastSaveValueEl = document.getElementById('notion-last-save-value')
const modelBadgeEl    = document.getElementById('model-badge')
const modelDisplayEl  = document.getElementById('model-display')
const providerDisplayEl = document.getElementById('provider-display')
const sessionTitleEl  = document.getElementById('session-title')
const reflectionProgressEl = document.getElementById('reflection-progress')
const chatWorkingEl = document.getElementById('chat-working')
const sessionTitleInputEl = document.getElementById('session-title-input')
const sessionTitleEditBtnEl = document.getElementById('session-title-edit-btn')
const sessionProfileEl = document.getElementById('session-profile')
const settingsProfileEl = document.getElementById('settings-profile')
const settingsProfilePills = Array.from(document.querySelectorAll('.settings-profile-pill'))
const settingsToggle  = document.getElementById('settings-toggle')
const settingsBackBtn = document.getElementById('settings-back-btn')
const chatView        = document.getElementById('chat-view')
const settingsView    = document.getElementById('settings-view')
const providerInput   = document.getElementById('cfg-provider')
const modelInput      = document.getElementById('cfg-model')
const systemPromptInput = document.getElementById('cfg-system-prompt')
const baseUrlInput    = document.getElementById('cfg-baseurl')
const apiKeyInput     = document.getElementById('cfg-apikey')
const planManagerEnabledInput = document.getElementById('cfg-planmanager-enabled')
const planManagerUrlInput = document.getElementById('cfg-planmanager-url')
const planManagerTokenInput = document.getElementById('cfg-planmanager-token')
const homelabMcpEnabledInput = document.getElementById('cfg-homelab-mcp-enabled')
const homelabMcpUrlInput = document.getElementById('cfg-homelab-mcp-url')
const homelabMcpTokenInput = document.getElementById('cfg-homelab-mcp-token')
const notionMcpEnabledInput = document.getElementById('cfg-notion-mcp-enabled')
const notionMcpUrlInput = document.getElementById('cfg-notion-mcp-url')
const notionMcpStatusEl = document.getElementById('cfg-notion-mcp-status')
const notionMcpConnectBtn = document.getElementById('cfg-notion-mcp-connect')
const notionMcpDisconnectBtn = document.getElementById('cfg-notion-mcp-disconnect')
const testConnectionBtn = document.getElementById('test-connection-btn')
const testConnectionStatusEl = document.getElementById('test-connection-status')
const profileSaveStatusEl = document.getElementById('profile-save-status')
const mcpSaveStatusEl = document.getElementById('mcp-save-status')
const providerDiagnosticStatusEl = document.getElementById('provider-diagnostic-status')
const providerDiagnosticDetailEl = document.getElementById('provider-diagnostic-detail')
const backendDiagnosticStatusEl = document.getElementById('backend-diagnostic-status')
const backendDiagnosticDetailEl = document.getElementById('backend-diagnostic-detail')
const mcpDiagnosticStatusEl = document.getElementById('mcp-diagnostic-status')
const mcpDiagnosticDetailEl = document.getElementById('mcp-diagnostic-detail')
const toolsDiagnosticStatusEl = document.getElementById('tools-diagnostic-status')
const toolsDiagnosticDetailEl = document.getElementById('tools-diagnostic-detail')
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

function getProviderConfigCandidates (providerId) {
  return [providerId]
}

function pickLegacyProviderConfig (rawProfile, providerId, fallbackProviderId, providerDefaults) {
  const providerConfigs = rawProfile?.providerConfigs && typeof rawProfile.providerConfigs === 'object'
    ? rawProfile.providerConfigs
    : {}
  const candidateIds = [
    ...getProviderConfigCandidates(providerId),
    ...getProviderConfigCandidates(fallbackProviderId),
  ]

  for (const candidateId of candidateIds) {
    const rawProviderConfig = providerConfigs?.[candidateId]
    if (rawProviderConfig && typeof rawProviderConfig === 'object') {
      return {
        baseUrl: String(rawProviderConfig.baseUrl || '').trim() || providerDefaults.baseUrl,
        model: String(rawProviderConfig.model || '').trim() || providerDefaults.model,
      }
    }
  }

  const legacyBaseUrl = String(rawProfile?.baseUrl || '').trim()
  const legacyModel = String(rawProfile?.model || '').trim()
  if (legacyBaseUrl || legacyModel) {
    return {
      baseUrl: legacyBaseUrl || providerDefaults.baseUrl,
      model: legacyModel || providerDefaults.model,
    }
  }

  return {
    baseUrl: providerDefaults.baseUrl,
    model: providerDefaults.model,
  }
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
    legacyProfileSeed.providerConfigs[id] = pickLegacyProviderConfig(rawConfig, id, legacyProviderId, provider)
  })

  const nextConfig = {
    providerId: legacyProviderId,
    providerConfigs: {},
    maxIterations: legacyProfileSeed.maxIterations,
    think: legacyProfileSeed.think,
    profiles: {},
  }

  Object.entries(PROVIDERS).forEach(([id, provider]) => {
    nextConfig.providerConfigs[id] = pickLegacyProviderConfig(rawConfig, id, nextConfig.providerId, provider)
  })

  if (!PROVIDERS[nextConfig.providerId]) {
    nextConfig.providerId = DEFAULT_CONFIG.providerId
  }

  Object.keys(SESSION_PROFILES).forEach(profileId => {
    const rawProfile = rawConfig?.profiles?.[profileId] || legacyProfileSeed
    const rawSystemPrompt = typeof rawProfile?.systemPrompt === 'string'
      ? rawProfile.systemPrompt
      : (DEFAULT_PROFILE_PROMPTS[profileId] || DEFAULT_PROFILE_PROMPTS[DEFAULT_SESSION_PROFILE])
    const fallbackProviderId = PROFILE_PROVIDER_DEFAULTS[profileId] || legacyProfileSeed.providerId
    const normalizedProfile = {
      providerId: rawProfile?.providerId || fallbackProviderId,
      providerConfigs: {},
      maxIterations: parseInt(rawProfile?.maxIterations, 10) || legacyProfileSeed.maxIterations,
      think: typeof rawProfile?.think === 'boolean' ? rawProfile.think : legacyProfileSeed.think,
      systemPrompt: rawSystemPrompt,
    }

    Object.entries(PROVIDERS).forEach(([providerId, provider]) => {
      normalizedProfile.providerConfigs[providerId] = pickLegacyProviderConfig(
        rawProfile,
        providerId,
        normalizedProfile.providerId,
        provider,
      )
    })

    if (!PROVIDERS[normalizedProfile.providerId]) {
      normalizedProfile.providerId = fallbackProviderId
    }

    nextConfig.profiles[profileId] = normalizedProfile
  })

  return nextConfig
}

function normalizeSessionProfile (profile) {
  const key = String(profile || DEFAULT_SESSION_PROFILE).trim().toLowerCase()
  return SESSION_PROFILES[key] ? key : DEFAULT_SESSION_PROFILE
}

function getSessionProfileId (session = getSession(currentId)) {
  return normalizeSessionProfile(session?.profileId || session?.profile)
}

function getCurrentProfileConfig () {
  return config.profiles[getSessionProfileId()] || config.profiles[DEFAULT_SESSION_PROFILE] || buildDefaultProfileConfig(getSessionProfileId())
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

function getProfileSystemPrompt (sessionOrProfile = getSession(currentId) || getSessionProfileId()) {
  const profileId = typeof sessionOrProfile === 'string'
    ? normalizeSessionProfile(sessionOrProfile)
    : getSessionProfileId(sessionOrProfile)
  const profileConfig = config.profiles[profileId] || buildDefaultProfileConfig(profileId)
  const savedPrompt = profileConfig.systemPrompt || ''
  return savedPrompt.trim() || DEFAULT_PROFILE_PROMPTS[profileId] || DEFAULT_PROFILE_PROMPTS[DEFAULT_SESSION_PROFILE]
}

async function loadScopedProviderKey (profileId, providerId) {
  const scopedKey = getSecretScopeKey(profileId, providerId)
  return window.electronAPI.loadProviderKey(scopedKey)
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

function normalizeAttachment (attachment) {
  return {
    id: String(attachment?.id || `${attachment?.path || attachment?.name || 'file'}-${Date.now()}`),
    name: String(attachment?.name || 'Attachment'),
    path: String(attachment?.path || ''),
    size: Number(attachment?.size) || 0,
    truncated: Boolean(attachment?.truncated),
    content: String(attachment?.content || ''),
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

function loadPromptHistory () {
  try {
    const rawHistory = JSON.parse(localStorage.getItem(PROMPT_HISTORY_STORAGE_KEY) || '[]')
    if (!Array.isArray(rawHistory)) return []
    return rawHistory
      .map(entry => String(entry || '').trim())
      .filter(Boolean)
      .slice(-PROMPT_HISTORY_LIMIT)
  } catch (err) {
    console.error('Failed to load prompt history', err)
    return []
  }
}

function persistPromptHistory () {
  localStorage.setItem(
    PROMPT_HISTORY_STORAGE_KEY,
    JSON.stringify(promptHistory.slice(-PROMPT_HISTORY_LIMIT)),
  )
}

function pushPromptHistoryEntry (prompt) {
  const trimmedPrompt = String(prompt || '').trim()
  if (!trimmedPrompt) return

  promptHistory.push(trimmedPrompt)
  if (promptHistory.length > PROMPT_HISTORY_LIMIT) {
    promptHistory = promptHistory.slice(-PROMPT_HISTORY_LIMIT)
  }
  persistPromptHistory()
}

function resetPromptHistoryNavigation () {
  promptHistoryIndex = -1
  promptHistoryDraft = ''
}

function setUserInputValue (value) {
  userInput.value = String(value || '')
  resizeTextarea()
  const caret = userInput.value.length
  userInput.setSelectionRange(caret, caret)
}

function focusUserInput ({ moveCaretToEnd = false } = {}) {
  if (currentView !== 'chat') return
  requestAnimationFrame(() => {
    userInput.focus({ preventScroll: true })
    if (moveCaretToEnd) {
      const caret = userInput.value.length
      userInput.setSelectionRange(caret, caret)
    }
  })
}

function isCaretOnFirstLine (input) {
  const selectionStart = input.selectionStart ?? 0
  return !String(input.value || '').slice(0, selectionStart).includes('\n')
}

function isCaretOnLastLine (input) {
  const selectionEnd = input.selectionEnd ?? 0
  return !String(input.value || '').slice(selectionEnd).includes('\n')
}

function navigatePromptHistory (direction) {
  if (direction !== -1 && direction !== 1) return false
  if (!promptHistory.length) return false

  if (direction === -1) {
    if (promptHistoryIndex === -1) {
      promptHistoryDraft = userInput.value
      promptHistoryIndex = promptHistory.length - 1
    } else if (promptHistoryIndex > 0) {
      promptHistoryIndex -= 1
    } else {
      return false
    }

    setUserInputValue(promptHistory[promptHistoryIndex])
    return true
  }

  if (promptHistoryIndex === -1) return false

  if (promptHistoryIndex < promptHistory.length - 1) {
    promptHistoryIndex += 1
    setUserInputValue(promptHistory[promptHistoryIndex])
    return true
  }

  promptHistoryIndex = -1
  setUserInputValue(promptHistoryDraft)
  promptHistoryDraft = ''
  return true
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

function formatBytes (bytes) {
  const size = Number(bytes) || 0
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`
  return `${(size / (1024 * 1024)).toFixed(1)} MB`
}

function setToolbarStatus (message, { tone = '', persist = false } = {}) {
  toolbarStatusEl.textContent = message
  toolbarStatusEl.dataset.tone = tone
  if (toolbarStatusTimeout) {
    clearTimeout(toolbarStatusTimeout)
    toolbarStatusTimeout = null
  }

  if (!persist) {
    toolbarStatusTimeout = setTimeout(() => {
      toolbarStatusEl.textContent = pendingAttachments.length
        ? `${pendingAttachments.length} file${pendingAttachments.length === 1 ? '' : 's'} ready to include with the next prompt.`
        : 'Add text files as extra prompt context, or inspect live tool names.'
      toolbarStatusEl.dataset.tone = ''
      toolbarStatusTimeout = null
    }, 2800)
  }
}

function buildAttachmentPromptBlock(attachments) {
  if (!attachments.length) return ''

  return attachments.map(attachment => [
    `File: ${attachment.name}`,
    attachment.path ? `Path: ${attachment.path}` : null,
    attachment.truncated ? 'Note: File content was truncated to the first 64 KB.' : null,
    '```text',
    attachment.content,
    '```',
  ].filter(Boolean).join('\n')).join('\n\n')
}

function composePromptWithAttachments(prompt, attachments) {
  if (!attachments.length) return prompt

  const attachmentBlock = buildAttachmentPromptBlock(attachments)
  return [
    prompt,
    '',
    'Attached file context:',
    attachmentBlock,
  ].join('\n')
}

function renderPendingAttachments() {
  attachmentStripEl.innerHTML = ''
  attachmentStripEl.classList.toggle('has-items', pendingAttachments.length > 0)

  pendingAttachments.forEach(attachment => {
    const chip = document.createElement('div')
    chip.className = 'attachment-chip'
    chip.innerHTML = `
      <div class="attachment-chip-meta">
        <span class="attachment-chip-name">${esc(attachment.name)}</span>
        <span class="attachment-chip-size">${esc(formatBytes(attachment.size))}</span>
        ${attachment.truncated ? '<span class="attachment-chip-note">trimmed</span>' : ''}
      </div>
      <button class="attachment-chip-remove" type="button" aria-label="Remove attachment" title="Remove attachment">×</button>
    `

    chip.querySelector('.attachment-chip-remove')?.addEventListener('click', () => {
      pendingAttachments = pendingAttachments.filter(item => item.id !== attachment.id)
      renderPendingAttachments()
      setToolbarStatus(
        pendingAttachments.length
          ? `${pendingAttachments.length} file${pendingAttachments.length === 1 ? '' : 's'} ready to include with the next prompt.`
          : 'Removed file attachment.',
        { persist: pendingAttachments.length > 0 },
      )
      focusUserInput({ moveCaretToEnd: true })
    })

    attachmentStripEl.appendChild(chip)
  })
}

function closeToolsPopover() {
  toolsPopoverOpen = false
  toolsPillBtn.classList.remove('active')
  toolsPopoverEl.classList.remove('open')
  toolsPopoverEl.setAttribute('aria-hidden', 'true')
}

function renderToolsPopover() {
  const tools = Array.isArray(availableToolsState.tools) ? availableToolsState.tools : []
  toolsPopoverSubtitleEl.textContent = availableToolsState.status === 'loading'
    ? 'Loading…'
    : `${tools.length} tool${tools.length === 1 ? '' : 's'}`

  if (availableToolsState.status === 'error') {
    toolsPopoverBodyEl.innerHTML = `<div class="tools-popover-empty">${esc(availableToolsState.error || 'Unable to load tools right now.')}</div>`
    return
  }

  if (availableToolsState.status === 'loading') {
    toolsPopoverBodyEl.innerHTML = '<div class="tools-popover-empty">Loading live tool names…</div>'
    return
  }

  if (!tools.length) {
    toolsPopoverBodyEl.innerHTML = '<div class="tools-popover-empty">No tools are currently exposed for this profile.</div>'
    return
  }

  toolsPopoverBodyEl.innerHTML = tools.map(tool => `
    <div class="tools-popover-item">
      <div class="tools-popover-name">${esc(tool.name || 'Unnamed tool')}</div>
      <div class="tools-popover-description">${esc(tool.description || 'No description provided.')}</div>
      <div class="tools-popover-hint">Use via normal chat prompting, or run directly with <code>/tool ${esc(tool.name || '')} {}</code>.</div>
    </div>
  `).join('')
}

async function loadAvailableTools({ force = false } = {}) {
  const session = getSession(currentId)
  const profile = getSessionProfileId(session)

  if (!force && availableToolsState.profile === profile && availableToolsState.status === 'ready') {
    return availableToolsState.tools
  }

  availableToolsState = {
    profile,
    tools: [],
    status: 'loading',
    error: '',
  }
  renderToolsPopover()

  try {
    const res = await fetch(`${API_BASE}/tools?profile=${encodeURIComponent(profile)}`)
    const data = await res.json()
    const tools = Array.isArray(data?.tools) ? data.tools : []
    availableToolsState = {
      profile,
      tools,
      status: 'ready',
      error: '',
    }
    renderToolsPopover()
    return tools
  } catch (err) {
    availableToolsState = {
      profile,
      tools: [],
      status: 'error',
      error: err.message || 'Unable to load tools.',
    }
    renderToolsPopover()
    return []
  }
}

async function openToolsPopover() {
  toolsPopoverOpen = true
  toolsPillBtn.classList.add('active')
  toolsPopoverEl.classList.add('open')
  toolsPopoverEl.setAttribute('aria-hidden', 'false')
  renderToolsPopover()
  await loadAvailableTools({ force: true })
}

async function handleFilePillClick() {
  try {
    const result = await window.electronAPI.pickPromptFiles()
    const nextFiles = Array.isArray(result?.files) ? result.files.map(normalizeAttachment) : []
    const rejectedFiles = Array.isArray(result?.rejected) ? result.rejected : []

    if (nextFiles.length) {
      const existingIds = new Set(pendingAttachments.map(file => file.path || file.id))
      const mergedFiles = [...pendingAttachments]

      nextFiles.forEach(file => {
        const dedupeKey = file.path || file.id
        if (!existingIds.has(dedupeKey) && mergedFiles.length < MAX_ATTACHMENT_COUNT) {
          mergedFiles.push(file)
          existingIds.add(dedupeKey)
        }
      })

      pendingAttachments = mergedFiles
      renderPendingAttachments()
      setToolbarStatus(
        `${pendingAttachments.length} file${pendingAttachments.length === 1 ? '' : 's'} ready to include with the next prompt.`,
        { persist: true },
      )
    } else if (!result?.canceled) {
      setToolbarStatus('No readable text files were added.', { tone: 'warn' })
    }

    if (rejectedFiles.length) {
      setToolbarStatus(`Skipped ${rejectedFiles.length} unsupported or unreadable file${rejectedFiles.length === 1 ? '' : 's'}.`, { tone: 'warn' })
    }
  } catch (err) {
    console.error('Failed to attach files', err)
    setToolbarStatus(err.message || 'Unable to attach files.', { tone: 'err' })
  } finally {
    renderPendingAttachments()
    focusUserInput({ moveCaretToEnd: true })
  }
}

/* ── Session helpers ──────────────────────────────────────────────────────── */

function getSession (id) { return sessions.find(s => s.id === id) }

function setAppView (view) {
  currentView = view === 'settings' ? 'settings' : 'chat'
  chatView.classList.toggle('hidden', currentView !== 'chat')
  settingsView.classList.toggle('hidden', currentView !== 'settings')
}

function refreshSettingsProfilePills (profileId = getSessionProfileId()) {
  settingsProfilePills.forEach(button => {
    button.classList.toggle('active', button.dataset.profile === profileId)
  })
}

function ensureProfileConfig (profileId = getSessionProfileId()) {
  const normalizedProfileId = normalizeSessionProfile(profileId)
  if (!config.profiles[normalizedProfileId]) {
    config.profiles[normalizedProfileId] = buildDefaultProfileConfig(normalizedProfileId)
  }
  return config.profiles[normalizedProfileId]
}

async function ensureProviderSecretLoaded (profileId, providerId) {
  const secretScopeKey = getSecretScopeKey(profileId, providerId)
  if (Object.prototype.hasOwnProperty.call(providerSecrets, secretScopeKey)) {
    return providerSecrets[secretScopeKey]
  }

  try {
    providerSecrets[secretScopeKey] = await loadScopedProviderKey(profileId, providerId) || ''
  } catch (err) {
    console.error('Failed to load provider API key', err)
    providerSecrets[secretScopeKey] = ''
    setConnectivityStatus(err.message, 'err')
  }

  return providerSecrets[secretScopeKey]
}

function syncChatHeader (session) {
  sessionTitleEl.textContent = session.title
  if (!isEditingSessionTitle) {
    sessionTitleInputEl.value = session.title
  }

  const profileId = getSessionProfileId(session)
  sessionProfileEl.value = profileId
  userInput.placeholder = getProfileDefinition(session.profileId).placeholder
  const reflectionTurns = Array.isArray(session.messages)
    ? session.messages.filter(message => message.role === 'user').length
    : 0
  const isReflection = profileId === 'reflection'
  reflectionProgressEl.classList.toggle('visible', isReflection)
  reflectionProgressEl.textContent = isReflection
    ? (reflectionTurns ? `Guided reflection · Check-in ${reflectionTurns}` : 'Guided reflection · Ready to begin')
    : ''
  refreshNotionTrustCue()
}

function refreshNotionTrustCue () {
  const savedMessage = sessions.flatMap(session => session.messages || [])
    .filter(message => Array.isArray(message.toolEvents) && message.toolEvents.some(event =>
      event?.tool_name === 'save_daily_reflection_to_notion' && event?.result?.data?.outcome === 'created'
    ))
    .sort((a, b) => String(b.ts || '').localeCompare(String(a.ts || '')))[0]
  if (!savedMessage?.ts) {
    notionLastSaveValueEl.textContent = 'No saves yet'
    notionLastSaveValueEl.className = 'agent-status-value'
    return
  }
  const savedAt = new Date(savedMessage.ts)
  const today = new Date()
  notionLastSaveValueEl.textContent = savedAt.toDateString() === today.toDateString()
    ? 'Saved today'
    : `Saved ${savedAt.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`
  notionLastSaveValueEl.className = 'agent-status-value live'
}

function renderSettingsView () {
  const profileId = getSessionProfileId()
  const profileConfig = ensureProfileConfig(profileId)
  const providerId = profileConfig.providerId
  const provider = getProviderDefinition(providerId)
  const providerConfig = profileConfig.providerConfigs[providerId] || DEFAULT_CONFIG.providerConfigs[DEFAULT_CONFIG.providerId]

  settingsProfileEl.value = profileId
  refreshSettingsProfilePills(profileId)
  providerInput.value = providerId
  modelInput.value = providerConfig.model
  systemPromptInput.value = profileConfig.systemPrompt || ''
  baseUrlInput.value = providerConfig.baseUrl
  apiKeyInput.value = providerSecrets[getSecretScopeKey(profileId, providerId)] || ''
  planManagerEnabledInput.checked = Boolean(mcpConfig?.servers?.planmanager?.enabled)
  planManagerUrlInput.value = mcpConfig?.servers?.planmanager?.url || 'https://plans.turtlez.au/api/mcp'
  planManagerTokenInput.value = appSecrets.mcpTokens.planmanager || ''
  homelabMcpEnabledInput.checked = Boolean(mcpConfig?.servers?.homelab?.enabled)
  homelabMcpUrlInput.value = mcpConfig?.servers?.homelab?.url || 'http://10.3.40.23:8000/mcp'
  homelabMcpTokenInput.value = appSecrets.mcpTokens.homelab || ''
  notionMcpEnabledInput.checked = Boolean(mcpConfig?.servers?.notion?.enabled)
  notionMcpUrlInput.value = mcpConfig?.servers?.notion?.url || 'https://mcp.notion.com/mcp'
  apiKeyInput.placeholder = provider.requiresApiKey
    ? 'Required for this provider'
    : 'Optional unless required by provider'
  baseUrlInput.placeholder = providerId === 'ollama-cloud'
    ? 'Paste your Ollama Cloud OpenAI-compatible base URL'
    : 'http://host:11434/v1'
  modelInput.placeholder = providerId === 'ollama-cloud'
    ? 'Enter your Ollama Cloud model name'
    : 'Enter your local Ollama model name'
  maxIterInput.value = profileConfig.maxIterations || DEFAULT_CONFIG.maxIterations
  thinkInput.checked = Boolean(profileConfig.think)
}

function renderCurrentView () {
  const session = getSession(currentId)
  if (!session) return

  renderChat()
  renderSettingsView()
  refreshProviderBadges()
  renderDiagnostics()
}

function setProfileSaveStatus (message = 'Ready', status = '') {
  profileSaveStatusEl.textContent = message
  profileSaveStatusEl.className = `settings-note${status ? ` ${status}` : ''}`
}

function setMcpSaveStatus (message = 'Ready', status = '') {
  mcpSaveStatusEl.textContent = message
  mcpSaveStatusEl.className = `settings-note${status ? ` ${status}` : ''}`
}

function queueProfileSaveStatusReset () {
  if (profileSaveStatusTimer) clearTimeout(profileSaveStatusTimer)
  profileSaveStatusTimer = setTimeout(() => {
    setProfileSaveStatus('Ready')
    profileSaveStatusTimer = null
  }, 2200)
}

function queueMcpSaveStatusReset () {
  if (mcpSaveStatusTimer) clearTimeout(mcpSaveStatusTimer)
  mcpSaveStatusTimer = setTimeout(() => {
    setMcpSaveStatus('Ready')
    mcpSaveStatusTimer = null
  }, 2800)
}

function setDiagnosticState (key, { status, detail, tone = '' }) {
  diagnosticsState[key] = { status, detail, tone }
}

function renderDiagnostics () {
  providerDiagnosticStatusEl.textContent = diagnosticsState.provider.status
  providerDiagnosticStatusEl.className = `settings-diagnostic-value${diagnosticsState.provider.tone ? ` ${diagnosticsState.provider.tone}` : ''}`
  providerDiagnosticDetailEl.textContent = diagnosticsState.provider.detail

  backendDiagnosticStatusEl.textContent = diagnosticsState.backend.status
  backendDiagnosticStatusEl.className = `settings-diagnostic-value${diagnosticsState.backend.tone ? ` ${diagnosticsState.backend.tone}` : ''}`
  backendDiagnosticDetailEl.textContent = diagnosticsState.backend.detail

  mcpDiagnosticStatusEl.textContent = diagnosticsState.mcp.status
  mcpDiagnosticStatusEl.className = `settings-diagnostic-value${diagnosticsState.mcp.tone ? ` ${diagnosticsState.mcp.tone}` : ''}`
  mcpDiagnosticDetailEl.textContent = diagnosticsState.mcp.detail

  toolsDiagnosticStatusEl.textContent = diagnosticsState.tools.status
  toolsDiagnosticStatusEl.className = `settings-diagnostic-value${diagnosticsState.tools.tone ? ` ${diagnosticsState.tools.tone}` : ''}`
  toolsDiagnosticDetailEl.textContent = diagnosticsState.tools.detail
}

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
  renderCurrentView()
}

async function persistSessions () {
  const nextState = {
    sessions,
    currentId,
  }

  await window.electronAPI.saveSessions(nextState)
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
  resetPromptHistoryNavigation()
  pendingAttachments = []
  renderPendingAttachments()
  closeToolsPopover()
  const profileId = getSessionProfileId()
  const profileConfig = ensureProfileConfig(profileId)
  const providerId = profileConfig.providerId || DEFAULT_CONFIG.providerId
  await ensureProviderSecretLoaded(profileId, providerId)

  await persistSessionsSafely()
  renderSessions()
  renderCurrentView()
}

/* ── Render sessions ──────────────────────────────────────────────────────── */

function renderSessions () {
  sessionsList.innerHTML = ''
  sessions.forEach(s => {
    const el  = document.createElement('div')
    el.className = 'history-item' + (s.id === currentId ? ' active' : '')
    const isWorking = Boolean(s.activity)
    const dot = isWorking ? 'working' : (s.id === currentId ? 'green' : 'muted')
    const metadata = isWorking
      ? `<span class="session-activity">${esc(s.activity)}</span>`
      : `${esc(SESSION_PROFILES[getSessionProfileId(s)]?.name || SESSION_PROFILES[DEFAULT_SESSION_PROFILE].name)} · ${relativeDate(s.createdAt)}`
    el.innerHTML = `
      <div class="history-item-main">
        <div class="history-item-title">${esc(s.title)}</div>
        <div class="history-item-meta">
          <span class="status-dot ${dot}"></span>
          ${metadata}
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

  syncChatHeader(s)
  void loadToolsCount()

  if (s.messages.length === 0) {
    const welcome = buildWelcomeCard(getSessionProfileId(s))
    applyWelcomeState(welcome, s)
    chatArea.appendChild(welcome)
    return
  }

  s.messages.forEach(m => addBubble(m.role, m.content, m.toolEvents || [], m.modelEvents || [], m.attachments || []))
  scrollBottom()
}

function applyWelcomeState (card, session) {
  const title = card.querySelector('h2')
  const body = card.querySelector('p')
  const status = card.querySelector('.welcome-status')
  const profileConfig = getCurrentProfileConfig()
  const provider = getProviderDefinition(profileConfig.providerId)
  const needsProvider = !String(profileConfig.providerConfigs?.[profileConfig.providerId]?.baseUrl || '').trim() ||
    (provider.requiresApiKey && !providerSecrets[getSecretScopeKey(getSessionProfileId(session), profileConfig.providerId)])
  const backendOnline = diagnosticsState.backend.status === 'Online'
  if (!backendOnline) {
    if (title) title.textContent = 'Getting AgentDesk ready'
    if (body) body.textContent = 'The local bridge is starting. Your provider and tools will be available in a moment.'
    if (status) status.textContent = 'Starting local services…'
    return
  }
  if (needsProvider) {
    if (title) title.textContent = 'One quick setup step'
    if (body) body.textContent = `Configure ${provider.name} for this profile in Settings, then return here to start.`
    if (status) { status.textContent = 'Provider setup needed'; status.classList.add('error') }
    return
  }
  if (title) title.textContent = SESSION_PROFILES[getSessionProfileId(session)]?.welcomeTitle || 'Ready to begin'
  if (body) body.textContent = 'Ask a question, attach a note, or begin a guided reflection whenever you are ready.'
  if (status) { status.textContent = 'Ready to begin'; status.classList.add('ready') }
}

function refreshWelcomeIfEmpty () {
  const session = getSession(currentId)
  const card = chatArea.querySelector('.welcome-card')
  if (session && session.messages.length === 0 && card) applyWelcomeState(card, session)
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
  return toolEvents.map(te => {
    const summary = String(te.summary || te.result?.summary || '').trim()
    const errorMessage = String(te.result?.error?.message || '').trim()
    const detail = errorMessage || summary
    const friendlyError = te.ok === false ? friendlyStatusMessage(detail) : detail
    const saveOutcome = te.tool_name === 'save_daily_reflection_to_notion'
      ? String(te.result?.data?.outcome || '').trim()
      : ''
    const pageUrl = String(te.result?.data?.page?.url || '').trim()
    const saveStatus = saveOutcome === 'created'
      ? 'Saved and confirmed in Notion'
      : (saveOutcome === 'already_exists' ? 'Existing Notion reflection confirmed' : '')
    const pageLink = pageUrl
      ? `<a class="tool-result-link" href="${esc(pageUrl)}" target="_blank" rel="noreferrer">Open in Notion ↗</a>`
      : ''
    if (te.tool_name === 'save_daily_reflection_to_notion' && saveOutcome === 'review_required') {
      const title = String(te.result?.data?.title || '').trim()
      const content = String(te.result?.data?.content || '').trim()
      let formattedContent = content
      try { formattedContent = JSON.stringify(JSON.parse(content), null, 2) } catch {}
      return `
        <section class="reflection-outcome-card pending" data-reflection-title="${esc(title)}">
          <div class="reflection-outcome-title">Review your reflection</div>
          <div class="reflection-outcome-copy">Edit anything you need, then approve it for saving to Notion.</div>
          <textarea class="reflection-review-json" aria-label="Reflection payload to save">${esc(formattedContent)}</textarea>
          <div class="reflection-review-actions"><button class="reflection-review-save" type="button">Approve & save to Notion</button></div>
        </section>`
    }
    if (te.tool_name === 'save_daily_reflection_to_notion' && saveStatus) {
      return `
        <section class="reflection-outcome-card">
          <div class="reflection-outcome-title">${esc(saveStatus)}</div>
          <div class="reflection-outcome-copy">${esc(detail)}</div>
          ${pageLink}
        </section>`
    }

    if (te.ok === true) {
      return `
        <details class="tool-activity-details">
          <summary>${esc(friendlyToolLabel(te.tool_name, te.display_name))} completed</summary>
          ${detail ? `<pre>${esc(detail)}</pre>` : ''}
        </details>`
    }

    return `
      <div class="tool-block">
        <div class="tool-block-label">
          <span class="tool-tick ${te.ok ? 'ok' : 'err'}">${te.ok ? '✓' : '✗'}</span>
          ${esc(friendlyToolLabel(te.tool_name, te.display_name))}
        </div>
        ${detail ? `<pre>${esc(friendlyError)}</pre>` : ''}
        ${te.ok === false && detail !== friendlyError ? `<details class="tool-error-details"><summary>Technical details</summary><pre>${esc(detail)}</pre></details>` : ''}
        ${saveStatus ? `<div class="tool-result-status">${esc(saveStatus)}</div>` : ''}
        ${pageLink}
      </div>`
  }).join('')
}

function friendlyToolLabel (toolName, fallback) {
  if (toolName === 'save_daily_reflection_to_notion') return 'Notion reflection'
  if (String(toolName || '').startsWith('mcp__notion__')) return 'Notion'
  if (String(toolName || '').startsWith('mcp__')) return 'Connected tool'
  return fallback || toolName || 'Tool'
}

function friendlyStatusMessage (message) {
  const detail = String(message || '').trim()
  const lower = detail.toLowerCase()
  if (lower.includes('http error 400') || lower.includes('bad request')) return 'That request was not accepted. Review the information and try again.'
  if (lower.includes('failed to fetch') || lower.includes('connection error')) return 'AgentDesk could not reach the service. Check your connection and try again.'
  if (lower.includes('notion') && lower.includes('validation')) return 'Notion could not accept one of the reflection fields. Review the payload and try again.'
  if (lower.includes('api key')) return 'This provider needs a valid API key before it can respond.'
  return detail || 'Something did not complete. Please try again.'
}

function hasReflectionSaveEvent (toolEvents = []) {
  return toolEvents.some(event => event?.tool_name === 'save_daily_reflection_to_notion')
}

function replacePendingReflectionReview (session, title, toolEvent) {
  for (const message of [...session.messages].reverse()) {
    if (message.role !== 'agent' || !Array.isArray(message.toolEvents)) continue
    const event = message.toolEvents.find(item =>
      item?.tool_name === 'save_daily_reflection_to_notion' &&
      item?.result?.data?.outcome === 'review_required' &&
      String(item?.result?.data?.title || '').trim() === title
    )
    if (!event) continue
    Object.assign(event, toolEvent)
    void persistSessionsSafely()
    return true
  }
  return false
}

async function approveReflectionReview (button) {
  const card = button.closest('.reflection-outcome-card')
  const title = String(card?.dataset.reflectionTitle || '').trim()
  const content = String(card?.querySelector('.reflection-review-json')?.value || '').trim()
  const session = getSession(currentId)
  if (!title || !content || !session) return

  try { JSON.parse(content) } catch {
    setToolbarStatus('The reflection payload must be valid JSON before it can be saved.', { tone: 'err' })
    return
  }

  button.disabled = true
  button.textContent = 'Saving…'
  session.activity = 'Saving to Notion…'
  renderSessions()
  try {
    const response = await fetch(`${API_BASE}/tools/run`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tool_name: 'save_daily_reflection_to_notion', arguments: { title, content, confirmed: true }, profile: getSessionProfileId(session) }),
    })
    const data = await response.json()
    const answer = data.summary || (data.ok ? 'Saved to Notion.' : 'Could not save the reflection.')
    if (!data.ok || !data.tool_event) {
      button.disabled = false
      button.textContent = 'Save failed — try again'
      delete session.activity
      renderSessions()
      setToolbarStatus(answer, { tone: 'err' })
      return
    }
    replacePendingReflectionReview(session, title, data.tool_event)
    const replacement = document.createElement('div')
    replacement.innerHTML = renderToolEventsHtml([data.tool_event])
    const completedCard = replacement.firstElementChild
    if (completedCard) card.replaceWith(completedCard)
    refreshNotionTrustCue()
    delete session.activity
    renderSessions()
    setToolbarStatus(data.ok ? 'Reflection save confirmed.' : answer, { tone: data.ok ? 'ok' : 'err' })
  } catch (err) {
    setToolbarStatus(`Could not save the reflection: ${err.message}`, { tone: 'err' })
    button.disabled = false
    button.textContent = 'Approve & save to Notion'
    delete session.activity
    renderSessions()
  }
}

function renderAgentBubbleInnerHtml (content, toolEvents = [], modelEvents = []) {
  return `
    ${renderModelEventsHtml(modelEvents)}
    ${renderToolEventsHtml(toolEvents)}
    <div class="msg-bubble">${marked.parse(content || '')}</div>`
}

function renderUserAttachmentListHtml (attachments = []) {
  if (!Array.isArray(attachments) || attachments.length === 0) return ''

  return `
    <div class="tool-block">
      <div class="tool-block-label">Attached Files</div>
      <pre>${esc(attachments.map(attachment => {
        const note = attachment.truncated ? ' (trimmed)' : ''
        return `${attachment.name} · ${formatBytes(attachment.size)}${note}`
      }).join('\n'))}</pre>
    </div>`
}

function addBubble (role, content, toolEvents = [], modelEvents = [], attachments = []) {
  const wrap = document.createElement('div')
  wrap.className = `msg ${role}`
  if (role === 'agent' && hasReflectionSaveEvent(toolEvents)) wrap.classList.add('reflection-message')

  if (role === 'user') {
    wrap.innerHTML = `
      <div class="msg-header"><div class="avatar user-av">U</div>You</div>
      ${renderUserAttachmentListHtml(attachments)}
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
    wrap.classList.toggle('reflection-message', hasReflectionSaveEvent(state.toolEvents))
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

function parseDirectToolCommand (prompt) {
  const text = String(prompt || '').trim()
  if (!text.startsWith('/tool ')) return null

  const remainder = text.slice('/tool '.length).trim()
  if (!remainder) {
    throw new Error('Usage: /tool <tool_name> {"arg":"value"}')
  }

  const firstSpaceIndex = remainder.indexOf(' ')
  if (firstSpaceIndex === -1) {
    return { toolName: remainder, arguments: {} }
  }

  const toolName = remainder.slice(0, firstSpaceIndex).trim()
  const rawArguments = remainder.slice(firstSpaceIndex + 1).trim()
  if (!rawArguments) {
    return { toolName, arguments: {} }
  }

  return { toolName, arguments: JSON.parse(rawArguments) }
}

/* ── Send / Stop ──────────────────────────────────────────────────────────── */

async function handleSend () {
  const prompt = userInput.value.trim()
  if (!prompt || isLoading) return
  const startedAt = Date.now()
  const attachmentsForSend = pendingAttachments.map(normalizeAttachment)
  const composedPrompt = composePromptWithAttachments(prompt, attachmentsForSend)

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
  const systemPrompt = getProfileSystemPrompt(session)
  let directToolCommand = null

  try {
    directToolCommand = parseDirectToolCommand(prompt)
  } catch (err) {
    pushAgentMsg(session, `Direct tool command error: ${err.message}`, [], [])
    focusUserInput({ moveCaretToEnd: true })
    return
  }

  if (directToolCommand && attachmentsForSend.length) {
    pushAgentMsg(session, 'Attached files are only included with normal chat prompts right now. Remove `/tool ...` or send the request as plain chat to include the file context.', [], [])
    setToolbarStatus('Attached files are only supported for normal chat prompts.', { tone: 'warn' })
    focusUserInput({ moveCaretToEnd: true })
    return
  }

  // Auto-title on first message
  if (session.messages.length === 0) {
    session.title = prompt.length > 46 ? prompt.slice(0, 45) + '…' : prompt
    renderSessions()
  }

  // Clear welcome card if present
  document.getElementById('welcome-msg')?.remove()

  // Persist user message
  session.messages.push({
    role: 'user',
    content: prompt,
    apiContent: composedPrompt,
    attachments: attachmentsForSend,
    toolEvents: [],
    ts: new Date().toISOString(),
  })
  pushPromptHistoryEntry(prompt)
  resetPromptHistoryNavigation()
  await persistSessionsSafely()
  addBubble('user', prompt, [], [], attachmentsForSend)
  setUserInputValue('')
  pendingAttachments = []
  renderPendingAttachments()
  setToolbarStatus('Prompt sent.', { tone: 'ok' })
  focusUserInput()

  setLoading(true)
  session.activity = directToolCommand ? 'Running tool…' : 'Thinking…'
  renderSessions()
  showTyping()

  abortController = new AbortController()
  const streamBubble = createStreamingAgentBubble()
  let completed = false

  try {
    if (directToolCommand) {
      removeTyping()
      streamBubble.remove()
      const res = await fetch(`${API_BASE}/tools/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: composedPrompt,
          tool_name: directToolCommand.toolName,
          arguments: directToolCommand.arguments,
          profile: profileId,
        }),
        signal: abortController.signal,
      })
      const data = await res.json()
      const toolEvent = data.tool_event ? [data.tool_event] : []
      const answer = data.summary || (data.ok ? 'Tool completed.' : 'Tool failed.')
      pushAgentMsg(session, answer, toolEvent, [])
      completed = true
      await notifyIfLongRunning({
        prompt,
        content: answer,
        startedAt,
        ok: Boolean(data.ok),
      })
      return
    }

    const requestBody = {
      prompt: composedPrompt,
      model:          activeProviderConfig.model,
      base_url:       activeProviderConfig.baseUrl,
      profile:        profileId,
      api_key:        apiKey,
      system_prompt:  systemPrompt,
      max_iterations: currentProfileConfig.maxIterations,
      think:          currentProfileConfig.think,
      messages:       buildApiConversationMessages(session),
    }

    let data = null
    for (let attempt = 0; attempt <= STREAM_MAX_RETRIES; attempt += 1) {
      const res = await fetch(`${API_BASE}/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody),
        signal: abortController.signal,
      })

      removeTyping()

      if (!res.ok) {
        streamBubble.remove()
        const text = await res.text()
        const errorMessage = friendlyStatusMessage(`API error ${res.status}: ${text}`)
        pushAgentMsg(session, `${errorMessage}\n\n<details><summary>Technical details</summary>API error ${res.status}: ${text}</details>`, [])
        await notifyIfLongRunning({
          prompt,
          content: errorMessage,
          startedAt,
          ok: false,
        })
        return
      }

      try {
        data = await consumeChatStream(res, streamBubble)
        break
      } catch (err) {
        if (err.name === 'AbortError') throw err

        const shouldRetry = err instanceof StreamInterruptedError &&
          err.retryable &&
          !err.hasVisibleContent &&
          !err.hasToolActivity &&
          attempt < STREAM_MAX_RETRIES &&
          !abortController.signal.aborted

        if (!shouldRetry) throw err

        streamBubble.syncFinalState({ content: '', toolEvents: [], modelEvents: [] })
        setToolbarStatus('Stream stalled. Retrying once…', { tone: 'warn' })
        pulseInputProgress({ label: 'Stream stalled. Retrying…', speedMs: 120 })
      }
    }

    if (!data) {
      throw new StreamInterruptedError('Streaming request failed after retry.', {
        code: 'stream_retry_exhausted',
        retryable: false,
        hasVisibleContent: streamBubble.getState().content.trim().length > 0,
        hasToolActivity: streamBubble.getState().toolEvents.length > 0,
      })
    }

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
    const errorMessage = friendlyStatusMessage(`Connection error: ${err.message}`)
    pushAgentMsg(session, `${errorMessage}\n\n<details><summary>Technical details</summary>${err.message}</details>`, [], [])
    await notifyIfLongRunning({
      prompt,
      content: errorMessage,
      startedAt,
      ok: false,
    })
  } finally {
    if (!completed && abortController?.signal.aborted) {
      streamBubble.remove()
    }
    setLoading(false)
    delete session.activity
    renderSessions()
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
  let sawConnection = false
  let sawActivity = false

  async function readNextChunk () {
    if (sawActivity) {
      return reader.read()
    }

    const timeoutMs = sawConnection ? STREAM_ACTIVITY_TIMEOUT_MS : STREAM_CONNECT_TIMEOUT_MS
    const errorMessage = sawConnection
      ? 'The stream connected, but the model did not send activity in time.'
      : 'The model stream did not establish in time.'
    const errorCode = sawConnection
      ? 'stream_activity_timeout'
      : 'stream_connect_timeout'

    let timeoutId = null
    try {
      return await Promise.race([
        reader.read(),
        new Promise((_, reject) => {
          timeoutId = setTimeout(() => {
            reject(new StreamInterruptedError(errorMessage, {
              code: errorCode,
              retryable: true,
              hasVisibleContent: streamBubble.getState().content.trim().length > 0,
              hasToolActivity: streamBubble.getState().toolEvents.length > 0,
            }))
          }, timeoutMs)
        }),
      ])
    } finally {
      if (timeoutId) clearTimeout(timeoutId)
    }
  }

  while (true) {
    const { value, done } = await readNextChunk()
    if (done) break

    buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n')
    const parts = buffer.split('\n\n')
    buffer = parts.pop() || ''

    for (const part of parts) {
      const event = parseSSEBlock(part)
      if (!event) continue

      if (event.event === 'status') {
        sawConnection = true
        const statusLabel = event.data?.status === 'started'
          ? 'Connected. Waiting for model…'
          : 'Connected to stream…'
        pulseInputProgress({ label: statusLabel, speedMs: 115 })
        setToolbarStatus(statusLabel, { tone: 'warn' })
      } else if (event.event === 'content.delta') {
        sawConnection = true
        sawActivity = true
        pulseInputProgress({ label: 'Streaming answer…', speedMs: 90 })
        streamBubble.appendContent(event.data?.delta || '')
      } else if (event.event === 'model.progress') {
        sawConnection = true
        sawActivity = true
        const progressLabel = [event.data?.label || event.data?.tool_name || 'Provider progress', event.data?.status].filter(Boolean).join(' · ')
        pulseInputProgress({ label: progressLabel, speedMs: 82 })
        streamBubble.addModelEvent(event.data || {})
      } else if (event.event === 'tool.event') {
        sawConnection = true
        sawActivity = true
        const toolLabel = event.data?.display_name
          ? `Tool · ${event.data.display_name}`
          : (event.data?.tool_name ? `Tool · ${event.data.tool_name}` : 'Tool result received')
        pulseInputProgress({ label: toolLabel, speedMs: 76 })
        streamBubble.addToolEvent(event.data || {})
      } else if (event.event === 'done') {
        sawConnection = true
        sawActivity = true
        pulseInputProgress({ label: 'Finalizing response…', speedMs: 105 })
        finalData = event.data || {}
      } else if (event.event === 'error') {
        sawConnection = true
        pulseInputProgress({ label: 'Stream error', speedMs: 130 })
        throw new StreamInterruptedError(event.data?.error?.message || 'Streaming request failed.', {
          code: event.data?.error?.type || 'stream_error',
          retryable: !sawActivity && streamBubble.getState().toolEvents.length === 0,
          hasVisibleContent: streamBubble.getState().content.trim().length > 0,
          hasToolActivity: streamBubble.getState().toolEvents.length > 0,
        })
      }
    }
  }

  if (buffer.trim()) {
    const trailingEvent = parseSSEBlock(buffer)
    if (trailingEvent?.event === 'done') {
      sawConnection = true
      sawActivity = true
      finalData = trailingEvent.data || {}
    }
  }

  if (!finalData) {
    throw new StreamInterruptedError('Streaming response finished without a final payload.', {
      code: 'stream_missing_final_payload',
      retryable: !sawActivity && streamBubble.getState().toolEvents.length === 0,
      hasVisibleContent: streamBubble.getState().content.trim().length > 0,
      hasToolActivity: streamBubble.getState().toolEvents.length > 0,
    })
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
  session.messages.push({
    role: 'agent', content, toolEvents, modelEvents,
    apiContent: `${content}${buildMcpContext(toolEvents)}`,
    ts: new Date().toISOString(),
  })
  void persistSessionsSafely()
}

function pushAgentMsg (session, content, toolEvents, modelEvents = []) {
  session.messages.push({
    role: 'agent', content, toolEvents, modelEvents,
    apiContent: `${content}${buildMcpContext(toolEvents)}`,
    ts: new Date().toISOString(),
  })
  void persistSessionsSafely()
  addBubble('agent', content, toolEvents, modelEvents)
}

function setLoading (val) {
  isLoading = val
  userInput.readOnly = val
  chatWorkingEl.classList.toggle('visible', val)
  sendBtn.style.display = val ? 'none' : 'flex'
  stopBtn.style.display = val ? 'flex' : 'none'
  if (val) startInputProgress('Opening stream…')
  else {
    stopInputProgress('Ready')
    focusUserInput({ moveCaretToEnd: true })
  }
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
chatArea.addEventListener('click', event => {
  const button = event.target.closest('.reflection-review-save')
  if (button) void approveReflectionReview(button)
})
filePillBtn.addEventListener('click', () => { void handleFilePillClick() })
toolsPillBtn.addEventListener('click', () => {
  if (toolsPopoverOpen) {
    closeToolsPopover()
    focusUserInput({ moveCaretToEnd: true })
    return
  }
  void openToolsPopover()
})

stopBtn.addEventListener('click', () => {
  pulseInputProgress({ label: 'Aborting…', speedMs: 140 })
  abortController?.abort()
})

document.addEventListener('click', event => {
  if (!toolsPopoverOpen) return
  const target = event.target
  if (toolsPopoverEl.contains(target) || toolsPillBtn.contains(target)) return
  closeToolsPopover()
})

userInput.addEventListener('keydown', e => {
  if (!e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
    if (e.key === 'ArrowUp' && isCaretOnFirstLine(userInput) && navigatePromptHistory(-1)) {
      e.preventDefault()
      return
    }

    if (e.key === 'ArrowDown' && isCaretOnLastLine(userInput) && navigatePromptHistory(1)) {
      e.preventDefault()
      return
    }
  }

  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    handleSend()
  }
})

userInput.addEventListener('input', () => {
  if (promptHistoryIndex === -1) {
    promptHistoryDraft = userInput.value
  }
  if (toolsPopoverOpen) closeToolsPopover()
  resizeTextarea()
})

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
    const profileId = btn.dataset.profile || DEFAULT_SESSION_PROFILE
    const s = createSession(profileId)
    currentId = s.id
    setAppView('chat')
    const profileConfig = config.profiles[profileId] || buildDefaultProfileConfig(profileId)

    if (!config.profiles[profileId]) {
      config.profiles[profileId] = profileConfig
    }

    await persistSessionsSafely()
    renderSessions()
    renderCurrentView()
    resetPromptHistoryNavigation()
    pendingAttachments = []
    renderPendingAttachments()
    closeToolsPopover()
    focusUserInput()
  })
})

/* ── Settings view ───────────────────────────────────────────────────────── */

settingsToggle.addEventListener('click', () => {
  setAppView('settings')
})

settingsBackBtn.addEventListener('click', () => {
  setAppView('chat')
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
  settingsProfileEl.innerHTML = ''

  Object.entries(SESSION_PROFILES).forEach(([id, profile]) => {
    const option = document.createElement('option')
    option.value = id
    option.textContent = profile.name
    sessionProfileEl.appendChild(option)
    settingsProfileEl.appendChild(option.cloneNode(true))
  })
}

function setConnectivityStatus (message = '', status = '') {
  testConnectionStatusEl.textContent = message
  testConnectionStatusEl.className = `settings-note${status ? ` ${status}` : ''}`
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
  const profileConfig = ensureProfileConfig(profileId)
  const providerId = providerInput.value || DEFAULT_CONFIG.providerId
  const providerDefaults = getProviderDefinition(providerId)
  setProfileSaveStatus('Saving…')

  profileConfig.providerId = providerId
  profileConfig.providerConfigs[providerId] = {
    model: modelInput.value.trim() || providerDefaults.model,
    baseUrl: baseUrlInput.value.trim() || providerDefaults.baseUrl,
  }
  profileConfig.maxIterations = parseInt(maxIterInput.value, 10) || DEFAULT_CONFIG.maxIterations
  profileConfig.think = thinkInput.checked
  profileConfig.systemPrompt = systemPromptInput.value

  persistConfig()
  renderCurrentView()
  setProfileSaveStatus('Saved automatically', 'ok')
  queueProfileSaveStatusReset()
}

function persistProviderSecret () {
  const profileId = getSessionProfileId()
  const providerId = providerInput.value || getActiveProviderId()
  const secretScopeKey = getSecretScopeKey(profileId, providerId)
  const nextSecret = apiKeyInput.value.trim()

  setProfileSaveStatus('Saving secure key…')
  providerSecrets[secretScopeKey] = nextSecret
  void window.electronAPI.saveProviderKey(secretScopeKey, nextSecret)
    .then(() => {
      renderCurrentView()
      setProfileSaveStatus('Secure key saved', 'ok')
      queueProfileSaveStatusReset()
    })
    .catch(err => {
      console.error('Failed to save provider API key', err)
      setProfileSaveStatus(err.message, 'err')
    })
}

async function saveMcpSettings () {
  const planManagerToken = planManagerTokenInput.value.trim()
  const homelabToken = homelabMcpTokenInput.value.trim()
  setMcpSaveStatus('Saving MCP settings…')
  const nextConfig = {
    servers: {
      ...(mcpConfig?.servers || {}),
      planmanager: {
        enabled: planManagerEnabledInput.checked,
        url: planManagerUrlInput.value.trim() || 'https://plans.turtlez.au/api/mcp',
        profiles: ['ollama-local', 'ollama-cloud', 'reflection'],
      },
      homelab: {
        enabled: homelabMcpEnabledInput.checked,
        url: homelabMcpUrlInput.value.trim() || 'http://10.3.40.23:8000/mcp',
        profiles: ['ollama-local', 'ollama-cloud', 'reflection'],
      },
      notion: {
        enabled: notionMcpEnabledInput.checked,
        url: 'https://mcp.notion.com/mcp',
        auth: 'oauth',
        profiles: ['ollama-local', 'ollama-cloud', 'reflection'],
      },
    },
  }

  try {
    mcpConfig = await window.electronAPI.saveMcpConfig(nextConfig)
    await window.electronAPI.saveAppSecret('mcp_server_planmanager_token', planManagerToken)
    await window.electronAPI.saveAppSecret('mcp_server_homelab_token', homelabToken)
    appSecrets.mcpTokens.planmanager = planManagerToken
    appSecrets.mcpTokens.homelab = homelabToken
    await window.electronAPI.restartBackend()
    renderCurrentView()
    setMcpSaveStatus('Saved and backend restarted', 'ok')
    setConnectivityStatus('MCP server settings updated', 'ok')
    queueMcpSaveStatusReset()
  } catch (err) {
    console.error('Failed to save MCP server settings', err)
    setMcpSaveStatus(err.message, 'err')
    setConnectivityStatus(err.message, 'err')
  }
}

async function refreshNotionMcpStatus () {
  try {
    const status = await window.electronAPI.getMcpOAuthStatus('notion')
    notionMcpStatusEl.textContent = status.connected ? 'Connected securely through Notion OAuth' : 'Not connected'
    notionStatusValueEl.textContent = status.connected ? 'Connected' : 'Not connected'
    notionStatusValueEl.className = `agent-status-value ${status.connected ? 'live' : 'warn'}`
    notionMcpConnectBtn.textContent = status.connected ? 'Reconnect Notion' : 'Connect Notion'
    notionMcpDisconnectBtn.disabled = !status.connected
  } catch (err) {
    notionMcpStatusEl.textContent = err.message || 'Unable to check Notion connection'
    notionStatusValueEl.textContent = 'Unavailable'
    notionStatusValueEl.className = 'agent-status-value dead'
  }
}

async function connectNotionMcp () {
  notionMcpConnectBtn.disabled = true
  notionMcpStatusEl.textContent = 'Opening Notion in your browser…'
  try {
    await window.electronAPI.connectMcpOAuth('notion')
    await refreshNotionMcpStatus()
    await window.electronAPI.restartBackend()
    setMcpSaveStatus('Notion connected and backend restarted', 'ok')
  } catch (err) {
    notionMcpStatusEl.textContent = err.message || 'Notion connection failed'
    setMcpSaveStatus(err.message || 'Notion connection failed', 'err')
  } finally {
    notionMcpConnectBtn.disabled = false
  }
}

async function disconnectNotionMcp () {
  await window.electronAPI.disconnectMcpOAuth('notion')
  await refreshNotionMcpStatus()
  await window.electronAPI.restartBackend()
  setMcpSaveStatus('Notion disconnected and backend restarted', 'ok')
}

async function handleProviderChange () {
  const profileId = getSessionProfileId()
  const profileConfig = ensureProfileConfig(profileId)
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
  setProfileSaveStatus('Saving secure key…')
  void window.electronAPI.saveProviderKey(previousSecretScopeKey, providerSecrets[previousSecretScopeKey]).catch(err => {
    console.error('Failed to save provider API key', err)
    setProfileSaveStatus(err.message, 'err')
  })

  const nextProviderId = providerInput.value || DEFAULT_CONFIG.providerId
  await ensureProviderSecretLoaded(profileId, nextProviderId)

  profileConfig.providerId = nextProviderId
  persistConfig()
  setConnectivityStatus('')
  renderCurrentView()
  setProfileSaveStatus('Profile switched and saved', 'ok')
  queueProfileSaveStatusReset()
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
    setDiagnosticState('provider', {
      status: 'API key required',
      detail: 'This provider requires a bearer API key before a connection test can succeed.',
      tone: 'err',
    })
    renderDiagnostics()
    return
  }

  testConnectionBtn.disabled = true
  setConnectivityStatus('Testing…')
  setDiagnosticState('provider', {
    status: 'Testing…',
    detail: 'Checking the selected provider base URL and credentials.',
    tone: 'warn',
  })
  renderDiagnostics()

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
      setDiagnosticState('provider', {
        status: 'Connected',
        detail: Number.isFinite(data.models_count)
          ? `Provider responded successfully and reported ${data.models_count} available model(s).`
          : 'Provider responded successfully.',
        tone: 'ok',
      })
      renderDiagnostics()
      return
    }

    const message = data?.error?.message || 'Connection failed'
    setConnectivityStatus(message, 'err')
    setDiagnosticState('provider', {
      status: 'Connection failed',
      detail: message,
      tone: 'err',
    })
  } catch (err) {
    setConnectivityStatus(err.message, 'err')
    setDiagnosticState('provider', {
      status: 'Connection failed',
      detail: err.message,
      tone: 'err',
    })
  } finally {
    testConnectionBtn.disabled = false
    renderDiagnostics()
  }
}

providerInput.addEventListener('change', handleProviderChange)
sessionProfileEl.addEventListener('change', () => {
  void updateSessionProfile(sessionProfileEl.value)
})
settingsProfileEl.addEventListener('change', () => {
  void updateSessionProfile(settingsProfileEl.value)
})
settingsProfilePills.forEach(button => {
  button.addEventListener('click', () => {
    const profileId = button.dataset.profile || DEFAULT_SESSION_PROFILE
    settingsProfileEl.value = profileId
    void updateSessionProfile(profileId)
  })
})
modelInput.addEventListener('change', applyConfig)
systemPromptInput.addEventListener('input', applyConfig)
baseUrlInput.addEventListener('change', applyConfig)
apiKeyInput.addEventListener('change', persistProviderSecret)
planManagerEnabledInput.addEventListener('change', () => { void saveMcpSettings() })
planManagerUrlInput.addEventListener('change', () => { void saveMcpSettings() })
planManagerTokenInput.addEventListener('change', () => { void saveMcpSettings() })
homelabMcpEnabledInput.addEventListener('change', () => { void saveMcpSettings() })
homelabMcpUrlInput.addEventListener('change', () => { void saveMcpSettings() })
homelabMcpTokenInput.addEventListener('change', () => { void saveMcpSettings() })
notionMcpEnabledInput.addEventListener('change', () => { void saveMcpSettings() })
notionMcpConnectBtn.addEventListener('click', () => { void connectNotionMcp() })
notionMcpDisconnectBtn.addEventListener('click', () => { void disconnectNotionMcp() })
maxIterInput.addEventListener('change', applyConfig)
thinkInput.addEventListener('change', applyConfig)
testConnectionBtn.addEventListener('click', () => { void testConnection() })

/* ── Backend status ───────────────────────────────────────────────────────── */

window.electronAPI.onBackendStatus(({ status }) => {
  if (status === 'online') {
    agentStatusEl.textContent  = '● Connected'
    agentStatusEl.className    = 'agent-status-value live'
    setDiagnosticState('backend', {
      status: 'Online',
      detail: 'The local AgentDesk bridge is running and can serve chat, tools, and MCP status requests.',
      tone: 'ok',
    })
    void loadToolsCount()
    void loadMcpStatus()
  } else if (status === 'connecting') {
    agentStatusEl.textContent  = '◌ Connecting…'
    agentStatusEl.className    = 'agent-status-value warn'
    setDiagnosticState('backend', {
      status: 'Connecting…',
      detail: 'The local AgentDesk bridge is starting up or restarting.',
      tone: 'warn',
    })
  } else {
    agentStatusEl.textContent  = '○ Offline'
    agentStatusEl.className    = 'agent-status-value dead'
    setDiagnosticState('backend', {
      status: 'Offline',
      detail: 'The local AgentDesk bridge is unavailable, so chat and tool status checks cannot complete.',
      tone: 'err',
    })
  }
  renderDiagnostics()
  refreshWelcomeIfEmpty()
})

async function loadToolsCount () {
  const session = getSession(currentId)
  const profile = getSessionProfileId(session)
  try {
    const res  = await fetch(`${API_BASE}/tools?profile=${encodeURIComponent(profile)}`)
    const data = await res.json()
    const tools = Array.isArray(data?.tools) ? data.tools : (Array.isArray(data) ? data : [])
    const n    = tools.length
    toolsCountEl.textContent = `${n} active`
    availableToolsState = {
      profile,
      tools,
      status: 'ready',
      error: '',
    }
    if (toolsPopoverOpen) renderToolsPopover()
    setDiagnosticState('tools', {
      status: `${n} active`,
      detail: `The ${SESSION_PROFILES[profile]?.name || 'selected'} profile currently exposes ${n} tool(s) through local and remote registrations.`,
      tone: typeof n === 'number' && n > 0 ? 'ok' : 'warn',
    })
  } catch (err) {
    toolsCountEl.textContent = 'unavailable'
    availableToolsState = {
      profile,
      tools: [],
      status: 'error',
      error: err.message || 'Unable to load tools.',
    }
    if (toolsPopoverOpen) renderToolsPopover()
    setDiagnosticState('tools', {
      status: 'Unavailable',
      detail: 'Tool discovery could not be loaded for the selected profile.',
      tone: 'err',
    })
  }
  renderDiagnostics()
  refreshWelcomeIfEmpty()
}

async function loadMcpStatus () {
  try {
    const res = await fetch(`${API_BASE}/mcp/status`)
    const data = await res.json()
    const connected = Object.keys(data?.discovery?.capabilities || {})
    const errors = Object.keys(data?.discovery?.errors || {})
    if (errors.length) {
      mcpServersStatusEl.textContent = `${connected.length} live · ${errors.length} error`
      mcpServersStatusEl.className = 'agent-status-value warn'
      mcpServersStatusEl.title = errors
        .map(name => `${name}: ${data.discovery.errors[name]}`)
        .join('\n')
      setDiagnosticState('mcp', {
        status: `${connected.length} live · ${errors.length} error`,
        detail: errors
          .map(name => `${name}: ${data.discovery.errors[name]}`)
          .join(' | '),
        tone: 'warn',
      })
      renderDiagnostics()
      return
    }
    mcpServersStatusEl.textContent = `${connected.length} connected`
    mcpServersStatusEl.className = connected.length ? 'agent-status-value live' : 'agent-status-value'
    mcpServersStatusEl.title = connected.join(', ')
    setDiagnosticState('mcp', {
      status: connected.length ? `${connected.length} connected` : 'No live servers',
      detail: connected.length
        ? `Live MCP discovery is currently available for: ${connected.join(', ')}.`
        : 'No MCP servers are currently connected or advertising capabilities.',
      tone: connected.length ? 'ok' : 'warn',
    })
  } catch {
    mcpServersStatusEl.textContent = 'unavailable'
    mcpServersStatusEl.className = 'agent-status-value dead'
    setDiagnosticState('mcp', {
      status: 'Unavailable',
      detail: 'The MCP discovery status endpoint could not be reached.',
      tone: 'err',
    })
  }
  renderDiagnostics()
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
  const profileConfig = ensureProfileConfig(profileId)
  const providerId = profileConfig.providerId || DEFAULT_CONFIG.providerId
  await ensureProviderSecretLoaded(profileId, providerId)
  pendingAttachments = []
  renderPendingAttachments()
  closeToolsPopover()
  await persistSessionsSafely()
  renderSessions()
  renderCurrentView()
}

function resizeTextarea () {
  userInput.style.height = 'auto'
  userInput.style.height = Math.min(userInput.scrollHeight, 200) + 'px'
}

/* ── Init ─────────────────────────────────────────────────────────────────── */

async function init () {
  const diskState = await window.electronAPI.loadSessions()

  sessions = Array.isArray(diskState?.sessions) ? diskState.sessions.map(normalizeSession) : []
  currentId = typeof diskState?.currentId === 'string' ? diskState.currentId : null

  populateProviderOptions()
  populateProfileOptions()

  try {
    appSecrets.mcpTokens.planmanager = (
      await window.electronAPI.loadAppSecret('mcp_server_planmanager_token') ||
      await window.electronAPI.loadAppSecret('planmanager_mcp_token') ||
      ''
    )
    appSecrets.mcpTokens.homelab = await window.electronAPI.loadAppSecret('mcp_server_homelab_token') || ''
    mcpConfig = await window.electronAPI.loadMcpConfig()
    await refreshNotionMcpStatus()
  } catch (err) {
    console.error('Failed to load app settings', err)
    setConnectivityStatus(err.message, 'err')
  }

  // Ensure there is at least one session
  if (sessions.length === 0) {
    const s = createSession()
    currentId = s.id
  } else if (!currentId || !getSession(currentId)) {
    currentId = sessions[0].id
  }

  for (const profileId of Object.keys(SESSION_PROFILES)) {
    const profileConfig = ensureProfileConfig(profileId)

    Object.keys(PROVIDERS).forEach(providerId => {
      profileConfig.providerConfigs[providerId] = profileConfig.providerConfigs[providerId] || {
        baseUrl: PROVIDERS[providerId].baseUrl,
        model: PROVIDERS[providerId].model,
      }
    })

    const providerId = profileConfig.providerId || DEFAULT_CONFIG.providerId
    await ensureProviderSecretLoaded(profileId, providerId)
  }

  await persistSessions()
  renderSessions()
  renderCurrentView()
  renderPendingAttachments()
  closeToolsPopover()
  setToolbarStatus('Add text files as extra prompt context, or inspect live tool names.', { persist: true })
  setProfileSaveStatus('Ready')
  setMcpSaveStatus('Ready')
  setLoading(false)
}

init().catch(err => {
  console.error('Failed to initialize session storage', err)
  sessions = []
  currentId = null

  if (sessions.length === 0) {
    const s = createSession()
    currentId = s.id
  } else if (!currentId || !getSession(currentId)) {
    currentId = sessions[0].id
  }

  populateProviderOptions()
  populateProfileOptions()
  renderSessions()
  renderCurrentView()
  renderPendingAttachments()
  closeToolsPopover()
  setToolbarStatus('Add text files as extra prompt context, or inspect live tool names.', { persist: true })
  setProfileSaveStatus('Ready')
  setMcpSaveStatus('Ready')
  setLoading(false)
})

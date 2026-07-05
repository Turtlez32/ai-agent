/* ── Constants ────────────────────────────────────────────────────────────── */

const API_BASE = 'http://127.0.0.1:8765'

/* ── Markdown ─────────────────────────────────────────────────────────────── */

marked.use({ breaks: true, gfm: true })

const PROVIDERS = {
  'lm-studio-local': {
    name: 'LM Studio Local',
    baseUrl: 'http://127.0.0.1:1234/v1',
    model: 'local-model',
    requiresApiKey: false,
  },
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
    welcomeText: 'Use this profile for a guided reflection conversation. The model should ask one question at a time and you can restart whenever you like.',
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
    'Run the reflection as a calm, conversational interview.',
    'Remember and build on what the user already shared earlier in the conversation.',
    'At the start, ask whether they want a guided reflection or a brain dump only if that has not already been established.',
    'If the user answers with "guided" or "brain dump", treat that as the decision and immediately continue into that mode on the next reply.',
    'Do not ask the guided-or-brain-dump question again once the user has answered it.',
    'Ask exactly one question per reply, never a grouped list or numbered batch, unless the user explicitly asks for a full list.',
    'After each user answer, briefly acknowledge it and then ask the next single question.',
    'If the user asks to restart or start again, reset the reflection and begin from the first question.',
    'When producing the final reflection payload, output exactly one complete JSON object and no extra commentary.',
    'The final JSON payload must include these exact keys: "Name", "AI Summary", "Mood", "Energy Level", "Productivity", "Overall Rating", "Stress Level", "Sleep Quality", "Tags", "Private", "Captured By Agent", "Sleep Duration Hours", "Fitbit Sleep Score".',
    'Use a concise but useful string for "AI Summary".',
    'Do not save or submit a reflection unless the user explicitly asks to save the final entry.',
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
  providerId:    'lm-studio-local',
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

const DEFAULT_SESSION_PROFILE = 'chat'
const LEGACY_REFLECTION_PROMPTS = [
  [
    'You are a thoughtful reflection assistant.',
    'Help the user explore ideas, patterns, tradeoffs, and next steps with clarity and empathy.',
    'Remember and build on what the user already shared earlier in the conversation.',
    'Do not save or submit a reflection unless the user explicitly asks to save the final entry.',
    'Ask only when needed, and do not expose your hidden reasoning.',
  ].join(' '),
]
const LEGACY_REMOTE_PROVIDER_ID = 'ai-homelab'
const LOCAL_LM_STUDIO_PROVIDER_ID = 'lm-studio-local'

const LONG_RUNNING_NOTIFICATION_MS = 15_000
const REFLECTION_DATE_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})
const REFLECTION_STEPS = [
  { key: 'Main Events', question: 'What were the main events of the day? You can list one or a few.', type: 'list' },
  { key: 'Wins', question: 'What felt like a win today?', type: 'list' },
  { key: 'Difficulties and Frustrations', question: 'What felt difficult, frustrating, or heavy today?', type: 'list' },
  { key: 'Mood', question: 'How would you rate your mood today? Choose one: Excellent, Great, Good, Okay, Challenging.', type: 'choice', options: ['Excellent', 'Great', 'Good', 'Okay', 'Challenging'] },
  { key: 'Energy Level', question: 'How was your energy level? Choose one: High, Medium, Low.', type: 'choice', options: ['High', 'Medium', 'Low'] },
  { key: 'Productivity', question: 'How productive did the day feel? Choose one: Very High, High, Medium, Low, Very Low.', type: 'choice', options: ['Very High', 'High', 'Medium', 'Low', 'Very Low'] },
  { key: 'Overall Rating', question: 'What overall rating fits the day? Choose one: ⭐⭐⭐⭐⭐ Excellent, ⭐⭐⭐⭐ Great, ⭐⭐⭐ Good, ⭐⭐ Fair, ⭐ Challenging.', type: 'choice', options: ['⭐⭐⭐⭐⭐ Excellent', '⭐⭐⭐⭐ Great', '⭐⭐⭐ Good', '⭐⭐ Fair', '⭐ Challenging'] },
  { key: 'Sleep Quality', question: 'How was your sleep quality? Choose one: Excellent, Good, Okay, Poor, Very Poor.', type: 'choice', options: ['Excellent', 'Good', 'Okay', 'Poor', 'Very Poor'] },
  { key: 'Sleep Duration', question: 'How long did you sleep? Examples: 8h 28m, 7:30, or 8.5.', type: 'text' },
  { key: 'Fitbit Sleep Score', question: 'What was your Fitbit sleep score? You can enter a number or say skip.', type: 'number', optional: true },
  { key: 'Stress Level', question: 'How was your stress level? Choose one: Low, Medium, High, Very High.', type: 'choice', options: ['Low', 'Medium', 'High', 'Very High'] },
  { key: 'Health Notes', question: 'Any health notes worth capturing?', type: 'list', optional: true },
  { key: 'Work Notes', question: 'Any work notes you want to keep?', type: 'list', optional: true },
  { key: 'Gratitude', question: 'What are you grateful for today?', type: 'list', optional: true },
  { key: "Tomorrow's Focus", question: 'What do you want tomorrow\'s focus to be?', type: 'list', optional: true },
  { key: 'Follow-Up Items', question: 'Any follow-up items to capture?', type: 'list', optional: true },
  { key: 'People Noted', question: 'Any people you want to note from today?', type: 'list', optional: true },
]

function toApiMessageRole (role) {
  if (role === 'agent') return 'assistant'
  return role
}

function buildApiConversationMessages (session) {
  if (!Array.isArray(session?.messages)) return []

  return session.messages
    .filter(message => ['user', 'agent', 'assistant'].includes(message?.role))
    .map(message => ({
      role: toApiMessageRole(message.role),
      content: String(message.content || '').trim(),
    }))
    .filter(message => message.content)
}

function formatReflectionDate (date = new Date()) {
  return REFLECTION_DATE_FORMATTER.format(date)
}

function normalizeReflectionListAnswer (value) {
  const text = String(value || '').trim()
  if (!text || /^(skip|none|nothing|n\/a)$/i.test(text)) return []
  if (text.includes('\n')) return text.split('\n').map(item => item.replace(/^[-*]\s*/, '').trim()).filter(Boolean)
  if (text.includes(';')) return text.split(';').map(item => item.trim()).filter(Boolean)
  if (text.includes(',')) return text.split(',').map(item => item.trim()).filter(Boolean)
  return [text]
}

function normalizeReflectionChoiceAnswer (value, options = []) {
  const text = String(value || '').trim().toLowerCase()
  if (!text) return null
  return options.find(option => option.toLowerCase() === text) || null
}

function normalizeReflectionNumberAnswer (value) {
  const text = String(value || '').trim()
  if (!text || /^(skip|none|n\/a)$/i.test(text)) return null
  const parsed = Number(text)
  return Number.isFinite(parsed) ? parsed : Number.NaN
}

function parseReflectionSleepDurationHours (value) {
  const text = String(value || '').trim().toLowerCase()
  if (!text) return null

  const hhMmMatch = text.match(/^(\d{1,2}):(\d{1,2})$/)
  if (hhMmMatch) {
    const hours = Number(hhMmMatch[1])
    const minutes = Number(hhMmMatch[2])
    return Number((hours + (minutes / 60)).toFixed(2))
  }

  const hoursMatch = text.match(/(\d+(?:\.\d+)?)\s*h/)
  const minutesMatch = text.match(/(\d+(?:\.\d+)?)\s*m/)
  if (hoursMatch || minutesMatch) {
    const hours = hoursMatch ? Number(hoursMatch[1]) : 0
    const minutes = minutesMatch ? Number(minutesMatch[1]) : 0
    return Number((hours + (minutes / 60)).toFixed(2))
  }

  const parsed = Number(text)
  return Number.isFinite(parsed) ? parsed : null
}

function buildReflectionSummary (answers) {
  const mainEvent = Array.isArray(answers['Main Events']) ? answers['Main Events'][0] : null
  const descriptors = [
    answers.Mood ? `${answers.Mood.toLowerCase()} mood` : null,
    answers.Productivity ? `${answers.Productivity.toLowerCase()} productivity` : null,
    answers['Stress Level'] ? `${answers['Stress Level'].toLowerCase()} stress` : null,
  ].filter(Boolean)

  if (!mainEvent && descriptors.length === 0) {
    return 'Daily reflection captured by AgentDesk.'
  }

  const lead = mainEvent ? `Main event: ${mainEvent}.` : 'Daily reflection summary.'
  const tail = descriptors.length ? ` ${descriptors.join(', ')}.` : ''
  return `${lead}${tail}`.trim()
}

function buildReflectionPayload (answers) {
  const date = answers.Date || formatReflectionDate()
  const sleepDuration = answers['Sleep Duration'] || ''
  return {
    Name: `Daily Reflection - ${date}`,
    Date: date,
    'Main Events': answers['Main Events'] || [],
    Wins: answers.Wins || [],
    'Difficulties and Frustrations': answers['Difficulties and Frustrations'] || [],
    Mood: answers.Mood || '',
    'Energy Level': answers['Energy Level'] || '',
    Productivity: answers.Productivity || '',
    'Overall Rating': answers['Overall Rating'] || '',
    'Sleep Quality': answers['Sleep Quality'] || '',
    'Sleep Duration': sleepDuration,
    'Sleep Duration Hours': parseReflectionSleepDurationHours(sleepDuration),
    'Fitbit Sleep Score': answers['Fitbit Sleep Score'] ?? '',
    'Stress Level': answers['Stress Level'] || '',
    'Health Notes': answers['Health Notes'] || [],
    'Work Notes': answers['Work Notes'] || [],
    Gratitude: answers.Gratitude || [],
    "Tomorrow's Focus": answers["Tomorrow's Focus"] || [],
    'Follow-Up Items': answers['Follow-Up Items'] || [],
    'People Noted': answers['People Noted'] || [],
    Tags: [],
    Private: false,
    'Captured By Agent': true,
    'AI Summary': buildReflectionSummary(answers),
  }
}

function ensureReflectionState (session) {
  if (session.reflectionState && typeof session.reflectionState === 'object') return session.reflectionState
  session.reflectionState = {
    started: false,
    completed: false,
    stepIndex: 0,
    answers: { Date: formatReflectionDate() },
  }
  return session.reflectionState
}

function resetReflectionSessionState (session) {
  session.reflectionState = {
    started: false,
    completed: false,
    stepIndex: 0,
    answers: { Date: formatReflectionDate() },
  }
  session.reflectionDraft = null
}

function getCurrentReflectionStep (session) {
  const state = ensureReflectionState(session)
  return REFLECTION_STEPS[state.stepIndex] || null
}

function parseReflectionControlCommand (prompt) {
  const normalized = String(prompt || '').trim().toLowerCase()
  if (!normalized) return null

  if (['restart', 'restart reflection', 'start again', 'start over', 'reset'].includes(normalized)) {
    return 'restart'
  }
  if (['cancel', 'cancel reflection', 'stop reflection', 'stop'].includes(normalized)) {
    return 'cancel'
  }
  if (['show payload', 'show draft', 'show json', 'show the payload'].includes(normalized)) {
    return 'show_payload'
  }
  if (['where are we', 'status', 'current question', 'repeat question'].includes(normalized)) {
    return 'repeat'
  }
  return null
}

function parseReflectionAnswer (step, prompt) {
  const text = String(prompt || '').trim()

  if (step.type === 'list') {
    const value = normalizeReflectionListAnswer(text)
    if (!value.length && !step.optional) {
      return { ok: false, message: 'Please share at least one item so I can capture it properly.' }
    }
    return { ok: true, value }
  }

  if (step.type === 'choice') {
    const value = normalizeReflectionChoiceAnswer(text, step.options)
    if (!value) {
      return { ok: false, message: `Please choose one of: ${step.options.join(', ')}.` }
    }
    return { ok: true, value }
  }

  if (step.type === 'number') {
    const value = normalizeReflectionNumberAnswer(text)
    if (Number.isNaN(value)) {
      return { ok: false, message: 'Please enter a number, or say skip if you want to leave it blank.' }
    }
    return { ok: true, value }
  }

  if (!text && !step.optional) {
    return { ok: false, message: 'Please give me a bit more so I can capture that answer.' }
  }

  return { ok: true, value: text }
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
let appSecrets = {
  reflectionWebhookUrl: '',
  reflectionToken: '',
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
      profiles: ['chat'],
    },
    homelab: {
      enabled: false,
      url: 'http://10.3.40.23:8000/mcp',
      profiles: ['homelab'],
    },
  },
}
let reflectionConfirmState = {
  open: false,
  saving: false,
  sessionId: null,
  payload: '',
}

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
const mcpServersStatusEl = document.getElementById('mcp-servers-status')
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
const reflectionWebhookUrlInput = document.getElementById('cfg-reflection-webhook-url')
const reflectionTokenInput = document.getElementById('cfg-reflection-token')
const planManagerEnabledInput = document.getElementById('cfg-planmanager-enabled')
const planManagerUrlInput = document.getElementById('cfg-planmanager-url')
const planManagerTokenInput = document.getElementById('cfg-planmanager-token')
const homelabMcpEnabledInput = document.getElementById('cfg-homelab-mcp-enabled')
const homelabMcpUrlInput = document.getElementById('cfg-homelab-mcp-url')
const homelabMcpTokenInput = document.getElementById('cfg-homelab-mcp-token')
const testConnectionBtn = document.getElementById('test-connection-btn')
const testConnectionStatusEl = document.getElementById('test-connection-status')
const thinkInput      = document.getElementById('cfg-think')
const maxIterInput    = document.getElementById('cfg-max-iter')
const welcomeMsg      = document.getElementById('welcome-msg')
const inputProgressEl = document.getElementById('input-progress')
const inputProgressLabelEl = document.getElementById('input-progress-label')
const inputProgressBoxes = Array.from(document.querySelectorAll('.input-progress-box'))
const confirmModalBackdropEl = document.getElementById('confirm-modal-backdrop')
const confirmModalBodyEl = document.getElementById('confirm-modal-body')
const confirmModalPreviewEl = document.getElementById('confirm-modal-preview')
const confirmModalStatusEl = document.getElementById('confirm-modal-status')
const confirmModalCancelEl = document.getElementById('confirm-modal-cancel')
const confirmModalConfirmEl = document.getElementById('confirm-modal-confirm')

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
    const rawSystemPrompt = typeof rawProfile?.systemPrompt === 'string'
      ? rawProfile.systemPrompt
      : (DEFAULT_PROFILE_PROMPTS[profileId] || DEFAULT_PROFILE_PROMPTS.chat)
    const normalizedProfile = {
      providerId: rawProfile?.providerId || legacyProfileSeed.providerId,
      providerConfigs: {},
      maxIterations: parseInt(rawProfile?.maxIterations, 10) || legacyProfileSeed.maxIterations,
      think: typeof rawProfile?.think === 'boolean' ? rawProfile.think : legacyProfileSeed.think,
      systemPrompt: profileId === 'reflection' && LEGACY_REFLECTION_PROMPTS.includes(rawSystemPrompt)
        ? DEFAULT_PROFILE_PROMPTS.reflection
        : rawSystemPrompt,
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

  migrateLegacyProviderDefaults(nextConfig)

  return nextConfig
}

function migrateLegacyProviderDefaults (nextConfig) {
  const legacyProvider = PROVIDERS[LEGACY_REMOTE_PROVIDER_ID]
  if (!legacyProvider) return

  if (
    nextConfig.providerId === LEGACY_REMOTE_PROVIDER_ID &&
    nextConfig.providerConfigs?.[LEGACY_REMOTE_PROVIDER_ID]?.baseUrl === legacyProvider.baseUrl &&
    nextConfig.providerConfigs?.[LEGACY_REMOTE_PROVIDER_ID]?.model === legacyProvider.model
  ) {
    nextConfig.providerId = LOCAL_LM_STUDIO_PROVIDER_ID
  }

  Object.values(nextConfig.profiles || {}).forEach(profileConfig => {
    if (
      profileConfig?.providerId === LEGACY_REMOTE_PROVIDER_ID &&
      profileConfig.providerConfigs?.[LEGACY_REMOTE_PROVIDER_ID]?.baseUrl === legacyProvider.baseUrl &&
      profileConfig.providerConfigs?.[LEGACY_REMOTE_PROVIDER_ID]?.model === legacyProvider.model
    ) {
      profileConfig.providerId = LOCAL_LM_STUDIO_PROVIDER_ID
    }
  })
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

function normalizeReflectionMode (mode) {
  const value = String(mode || '').trim().toLowerCase()
  if (['guided', 'guided reflection'].includes(value)) return 'guided'
  if (['brain dump', 'brain-dump', 'braindump'].includes(value)) return 'brain_dump'
  return null
}

function inferReflectionModeFromPrompt (prompt) {
  const normalized = String(prompt || '').trim().toLowerCase()
  if (!normalized) return null
  if (['guided', 'guided reflection'].includes(normalized)) return 'guided'
  if (['brain dump', 'brain-dump', 'braindump'].includes(normalized)) return 'brain_dump'
  return null
}

function isReflectionRestartPrompt (prompt) {
  const normalized = String(prompt || '').trim().toLowerCase()
  return ['restart', 'restart reflection', 'start again', 'start over', 'reset', 'new reflection'].includes(normalized)
}

function getProfileSystemPrompt (sessionOrProfile = getSession(currentId) || getSessionProfileId()) {
  const profileId = typeof sessionOrProfile === 'string'
    ? normalizeSessionProfile(sessionOrProfile)
    : getSessionProfileId(sessionOrProfile)
  const profileConfig = config.profiles[profileId] || buildDefaultProfileConfig(profileId)
  const savedPrompt = profileConfig.systemPrompt || ''
  let prompt = savedPrompt.trim() || DEFAULT_PROFILE_PROMPTS[profileId] || DEFAULT_PROFILE_PROMPTS.chat

  if (profileId !== 'reflection' || typeof sessionOrProfile === 'string') {
    return prompt
  }

  const reflectionMode = normalizeReflectionMode(sessionOrProfile?.reflectionContext?.mode)
  if (reflectionMode === 'guided') {
    prompt += ' The user has already chosen guided reflection for this session. Do not ask whether they want guided or brain dump again. Continue directly with the next guided question.'
  } else if (reflectionMode === 'brain_dump') {
    prompt += ' The user has already chosen brain dump mode for this session. Do not ask whether they want guided or brain dump again. Invite them to continue their brain dump naturally.'
  }

  return prompt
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
    reflectionDraft: session?.reflectionDraft && typeof session.reflectionDraft === 'object'
      ? {
          payload: typeof session.reflectionDraft.payload === 'string' ? session.reflectionDraft.payload : '',
          status: typeof session.reflectionDraft.status === 'string' ? session.reflectionDraft.status : 'pending',
        }
      : null,
    reflectionState: session?.reflectionState && typeof session.reflectionState === 'object'
      ? {
          started: Boolean(session.reflectionState.started),
          completed: Boolean(session.reflectionState.completed),
          stepIndex: Number.isInteger(session.reflectionState.stepIndex) ? session.reflectionState.stepIndex : 0,
          answers: session.reflectionState.answers && typeof session.reflectionState.answers === 'object'
            ? { ...session.reflectionState.answers }
            : { Date: formatReflectionDate() },
        }
      : null,
    reflectionContext: session?.reflectionContext && typeof session.reflectionContext === 'object'
      ? {
          mode: normalizeReflectionMode(session.reflectionContext.mode),
        }
      : { mode: null },
  }
}

function getProfileDefinition (profile) {
  return SESSION_PROFILES[normalizeSessionProfile(profile)]
}

function extractJsonObjectFromText (content) {
  const text = String(content || '').trim()
  if (!text) return null

  const startIndexes = []
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === '{') startIndexes.push(index)
  }

  for (const start of startIndexes) {
    for (let end = text.length - 1; end > start; end -= 1) {
      if (text[end] !== '}') continue
      const candidate = text.slice(start, end + 1).trim()
      try {
        const parsed = JSON.parse(candidate)
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && Object.keys(parsed).length > 0) {
          return candidate
        }
      } catch {}
    }
  }

  return null
}

function setConfirmModalStatus (message = '', status = '') {
  confirmModalStatusEl.textContent = message
  confirmModalStatusEl.className = `confirm-modal-status${status ? ` ${status}` : ''}`
}

function closeReflectionConfirmModal () {
  reflectionConfirmState = {
    open: false,
    saving: false,
    sessionId: null,
    payload: '',
  }
  confirmModalBackdropEl.classList.remove('open')
  confirmModalBackdropEl.setAttribute('aria-hidden', 'true')
  confirmModalPreviewEl.textContent = ''
  setConfirmModalStatus('')
  confirmModalConfirmEl.disabled = false
  confirmModalCancelEl.disabled = false
}

function openReflectionConfirmModal (session, payload) {
  if (!session || !payload) return

  reflectionConfirmState = {
    open: true,
    saving: false,
    sessionId: session.id,
    payload,
  }
  confirmModalBodyEl.textContent = 'This reflection payload looks ready. Do you want to save it now?'
  confirmModalPreviewEl.textContent = payload
  setConfirmModalStatus('')
  confirmModalConfirmEl.disabled = false
  confirmModalCancelEl.disabled = false
  confirmModalBackdropEl.classList.add('open')
  confirmModalBackdropEl.setAttribute('aria-hidden', 'false')
}

async function saveReflectionPayloadFromModal () {
  if (!reflectionConfirmState.open || reflectionConfirmState.saving) return

  const session = getSession(reflectionConfirmState.sessionId)
  if (!session) {
    closeReflectionConfirmModal()
    return
  }

  reflectionConfirmState.saving = true
  confirmModalConfirmEl.disabled = true
  confirmModalCancelEl.disabled = true
  setConfirmModalStatus('Saving reflection…')

  try {
    const response = await fetch(`${API_BASE}/reflection/save`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ journal_json: reflectionConfirmState.payload }),
    })
    const data = await response.json()
    const summary = data?.summary || (data?.ok ? 'Saved daily reflection successfully.' : 'Failed to save daily reflection.')
    const toolEvent = {
      tool_name: 'save_daily_reflection',
      display_name: 'SAVE DAILY REFLECTION',
      ok: Boolean(data?.ok),
      summary,
      result: data,
    }

    session.reflectionDraft = {
      payload: reflectionConfirmState.payload,
      status: data?.ok ? 'saved' : 'error',
    }
    pushAgentMsg(session, summary, [toolEvent], [])
    await persistSessionsSafely()

    if (data?.ok) {
      setConfirmModalStatus(summary, 'ok')
      setTimeout(() => closeReflectionConfirmModal(), 250)
      return
    }

    setConfirmModalStatus(summary, 'err')
  } catch (err) {
    const summary = `Daily reflection was not saved because the request failed: ${err.message}`
    session.reflectionDraft = {
      payload: reflectionConfirmState.payload,
      status: 'error',
    }
    pushAgentMsg(session, summary, [{
      tool_name: 'save_daily_reflection',
      display_name: 'SAVE DAILY REFLECTION',
      ok: false,
      summary,
      result: { ok: false, error: { message: err.message } },
    }], [])
    await persistSessionsSafely()
    setConfirmModalStatus(summary, 'err')
  } finally {
    reflectionConfirmState.saving = false
    confirmModalConfirmEl.disabled = false
    confirmModalCancelEl.disabled = false
  }
}

function maybePromptToSaveReflection (session, content) {
  if (!session || getSessionProfileId(session) !== 'reflection') return

  const payload = extractJsonObjectFromText(content)
  if (!payload) return
  if (session.reflectionDraft?.payload === payload && session.reflectionDraft?.status === 'saved') return

  session.reflectionDraft = {
    payload,
    status: 'pending',
  }
  void persistSessionsSafely()
  openReflectionConfirmModal(session, payload)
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
  closeReflectionConfirmModal()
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
  if (profileId === 'reflection') {
    if (isReflectionRestartPrompt(prompt)) {
      session.reflectionContext = { mode: null }
    } else {
      const inferredMode = inferReflectionModeFromPrompt(prompt)
      if (inferredMode) {
        session.reflectionContext = { mode: inferredMode }
      } else if (!session.reflectionContext || typeof session.reflectionContext !== 'object') {
        session.reflectionContext = { mode: null }
      }
    }
  }
  const activeProviderId = getActiveProviderId()
  const activeProviderConfig = getActiveProviderConfig()
  const currentProfileConfig = getCurrentProfileConfig()
  const apiKey = providerSecrets[getSecretScopeKey(profileId, activeProviderId)] || ''
  const systemPrompt = getProfileSystemPrompt(session)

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
        messages:       buildApiConversationMessages(session),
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
  maybePromptToSaveReflection(session, content)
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

confirmModalCancelEl.addEventListener('click', () => {
  const session = getSession(reflectionConfirmState.sessionId)
  if (session?.reflectionDraft?.status === 'pending') {
    session.reflectionDraft.status = 'dismissed'
    void persistSessionsSafely()
  }
  closeReflectionConfirmModal()
})

confirmModalConfirmEl.addEventListener('click', () => {
  void saveReflectionPayloadFromModal()
})

confirmModalBackdropEl.addEventListener('click', event => {
  if (event.target !== confirmModalBackdropEl || reflectionConfirmState.saving) return
  const session = getSession(reflectionConfirmState.sessionId)
  if (session?.reflectionDraft?.status === 'pending') {
    session.reflectionDraft.status = 'dismissed'
    void persistSessionsSafely()
  }
  closeReflectionConfirmModal()
})

userInput.addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    handleSend()
  }
})

window.addEventListener('keydown', event => {
  if (event.key === 'Escape' && reflectionConfirmState.open && !reflectionConfirmState.saving) {
    const session = getSession(reflectionConfirmState.sessionId)
    if (session?.reflectionDraft?.status === 'pending') {
      session.reflectionDraft.status = 'dismissed'
      void persistSessionsSafely()
    }
    closeReflectionConfirmModal()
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
    closeReflectionConfirmModal()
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
  reflectionWebhookUrlInput.value = appSecrets.reflectionWebhookUrl || ''
  reflectionTokenInput.value = appSecrets.reflectionToken || ''
  planManagerEnabledInput.checked = Boolean(mcpConfig?.servers?.planmanager?.enabled)
  planManagerUrlInput.value = mcpConfig?.servers?.planmanager?.url || 'https://plans.turtlez.au/api/mcp'
  planManagerTokenInput.value = appSecrets.mcpTokens.planmanager || ''
  homelabMcpEnabledInput.checked = Boolean(mcpConfig?.servers?.homelab?.enabled)
  homelabMcpUrlInput.value = mcpConfig?.servers?.homelab?.url || 'http://10.3.40.23:8000/mcp'
  homelabMcpTokenInput.value = appSecrets.mcpTokens.homelab || ''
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

async function saveReflectionSettings () {
  const nextWebhookUrl = reflectionWebhookUrlInput.value.trim()
  const nextToken = reflectionTokenInput.value.trim()

  appSecrets.reflectionWebhookUrl = nextWebhookUrl
  appSecrets.reflectionToken = nextToken

  try {
    await window.electronAPI.saveAppSecret('daily_reflection_webhook_url', nextWebhookUrl)
    await window.electronAPI.saveAppSecret('daily_reflection_token', nextToken)
    await window.electronAPI.restartBackend()
    setConnectivityStatus('Reflection save settings updated', 'ok')
  } catch (err) {
    console.error('Failed to save reflection settings', err)
    setConnectivityStatus(err.message, 'err')
  }
}

async function saveMcpSettings () {
  const planManagerToken = planManagerTokenInput.value.trim()
  const homelabToken = homelabMcpTokenInput.value.trim()
  const nextConfig = {
    servers: {
      ...(mcpConfig?.servers || {}),
      planmanager: {
        enabled: planManagerEnabledInput.checked,
        url: planManagerUrlInput.value.trim() || 'https://plans.turtlez.au/api/mcp',
        profiles: ['chat'],
      },
      homelab: {
        enabled: homelabMcpEnabledInput.checked,
        url: homelabMcpUrlInput.value.trim() || 'http://10.3.40.23:8000/mcp',
        profiles: ['homelab'],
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
    setConnectivityStatus('MCP server settings updated', 'ok')
  } catch (err) {
    console.error('Failed to save MCP server settings', err)
    setConnectivityStatus(err.message, 'err')
  }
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
reflectionWebhookUrlInput.addEventListener('change', () => { void saveReflectionSettings() })
reflectionTokenInput.addEventListener('change', () => { void saveReflectionSettings() })
planManagerEnabledInput.addEventListener('change', () => { void saveMcpSettings() })
planManagerUrlInput.addEventListener('change', () => { void saveMcpSettings() })
planManagerTokenInput.addEventListener('change', () => { void saveMcpSettings() })
homelabMcpEnabledInput.addEventListener('change', () => { void saveMcpSettings() })
homelabMcpUrlInput.addEventListener('change', () => { void saveMcpSettings() })
homelabMcpTokenInput.addEventListener('change', () => { void saveMcpSettings() })
maxIterInput.addEventListener('change', applyConfig)
thinkInput.addEventListener('change', applyConfig)
testConnectionBtn.addEventListener('click', () => { void testConnection() })

/* ── Backend status ───────────────────────────────────────────────────────── */

window.electronAPI.onBackendStatus(({ status }) => {
  if (status === 'online') {
    agentStatusEl.textContent  = '● Connected'
    agentStatusEl.className    = 'agent-status-value live'
    void loadToolsCount()
    void loadMcpStatus()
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
      return
    }
    mcpServersStatusEl.textContent = `${connected.length} connected`
    mcpServersStatusEl.className = connected.length ? 'agent-status-value live' : 'agent-status-value'
    mcpServersStatusEl.title = connected.join(', ')
  } catch {
    mcpServersStatusEl.textContent = 'unavailable'
    mcpServersStatusEl.className = 'agent-status-value dead'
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
  if (session.profileId !== 'reflection') {
    session.reflectionContext = { mode: null }
  } else if (!session.reflectionContext || typeof session.reflectionContext !== 'object') {
    session.reflectionContext = { mode: null }
  }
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

  try {
    appSecrets.reflectionWebhookUrl = await window.electronAPI.loadAppSecret('daily_reflection_webhook_url') || ''
    appSecrets.reflectionToken = await window.electronAPI.loadAppSecret('daily_reflection_token') || ''
    appSecrets.mcpTokens.planmanager = (
      await window.electronAPI.loadAppSecret('mcp_server_planmanager_token') ||
      await window.electronAPI.loadAppSecret('planmanager_mcp_token') ||
      ''
    )
    appSecrets.mcpTokens.homelab = await window.electronAPI.loadAppSecret('mcp_server_homelab_token') || ''
    mcpConfig = await window.electronAPI.loadMcpConfig()
  } catch (err) {
    console.error('Failed to load reflection save settings', err)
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

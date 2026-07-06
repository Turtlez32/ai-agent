# AgentDesk Full-Page Settings Implementation Checklist

Context: the current app already has the right underlying separation for `Ollama Local`, `Ollama Cloud`, provider secrets, MCP config, and MCP tokens. The main change is moving Settings from the sidebar panel into a dedicated full-page experience without breaking current bridge, secret, or profile behavior.

## Goal

Ship a full-page Settings experience that:

- keeps the simplified two-profile model intact
- preserves Electron `safeStorage` secret handling
- preserves current MCP config file and backend restart behavior
- improves clarity for provider, model, and MCP configuration
- avoids changing chat, tool execution, and session persistence unless needed for navigation

## Current implementation anchors

- UI shell and inline settings panel: [index.html](/Users/twadmin/repo/apps/AI-Agent/index.html)
- Settings events and config wiring: [renderer.js](/Users/twadmin/repo/apps/AI-Agent/renderer.js)
- Secret storage and backend restart IPC: [main.js](/Users/twadmin/repo/apps/AI-Agent/main.js)
- MCP config schema and profile assignment rules: [mcp_config.py](/Users/twadmin/repo/apps/AI-Agent/mcp_config.py)
- Local bridge endpoints and profile-aware tools: [homelab_api.py](/Users/twadmin/repo/apps/AI-Agent/homelab_api.py)
- User-facing architecture notes: [README.md](/Users/twadmin/repo/apps/AI-Agent/README.md)

## Phase 1: Define the page and navigation

- Add a dedicated Settings route/state in the renderer instead of only toggling `.settings-panel.open`.
- Decide whether Settings replaces the main chat pane or is a separate full-screen view inside the existing shell.
- Keep sidebar session history visible unless it makes the settings layout too cramped.
- Replace the current footer `⚙ Settings` toggle with a clearer navigation action such as `Settings`.
- Add a reliable way back to chat from Settings without losing unsaved text in the current session.

Done when:

- a user can enter and leave Settings without opening a collapsible panel
- the current session remains selected after returning from Settings

## Phase 2: Split the page into clear sections

- Create a page layout with sections for:
  - Profile selection
  - Provider settings
  - Prompt and runtime settings
  - MCP servers
  - Connection/testing feedback
- Make `Ollama Local` and `Ollama Cloud` feel first-class, with obvious profile tabs or segmented controls.
- Keep provider-specific fields contextual to the selected profile.
- Separate provider API keys from MCP bearer tokens visually so the trust boundary stays clear.
- Add short explanatory copy for what is stored securely versus what is written to config.

Done when:

- a user can tell which settings belong to the active profile
- provider credentials and MCP credentials are not visually mixed together

## Phase 3: Refactor renderer state around a Settings view

- Extract the current settings-panel logic in [renderer.js](/Users/twadmin/repo/apps/AI-Agent/renderer.js) into page-level render helpers.
- Replace direct panel-open assumptions with explicit view state such as `chat` and `settings`.
- Move `refreshProviderSettingsUI()` toward rendering the selected settings section rather than only filling inline controls.
- Keep `applyConfig()`, `handleProviderChange()`, `saveMcpSettings()`, and `testConnection()` as the initial behavior layer, then refactor only after the page works.
- Avoid changing session/profile normalization logic unless the new page proves it is necessary.

Done when:

- the new Settings page uses the same underlying config behavior as today
- opening Settings no longer depends on CSS display toggling alone

## Phase 4: Preserve save semantics deliberately

- Keep provider keys saved through `window.electronAPI.saveProviderKey(...)`.
- Keep MCP tokens saved through `window.electronAPI.saveAppSecret(...)`.
- Keep non-secret MCP server settings written through `saveMcpConfig(...)`.
- Keep backend restart behavior after MCP server changes.
- Decide whether provider/model/system prompt changes remain auto-save or move to explicit Save buttons.
- If switching to explicit saves, make dirty state visible and protect against silent data loss when leaving the page.

Recommended first pass:

- keep current auto-save behavior for provider/runtime fields
- keep explicit action only where restart/test feedback matters most

Done when:

- no secret starts leaking into renderer-persisted config
- save behavior is predictable and visible to the user

## Phase 5: Improve connection and status feedback

- Expand the current `test-connection-status` treatment into section-level feedback cards or banners.
- Show separate states for:
  - provider connection test
  - PlanManager configuration saved
  - Homelab configuration saved
  - backend restart in progress
  - MCP tool discovery success/failure
- Reuse the existing backend health and MCP status data where possible instead of inventing a second status system.
- Consider showing discovered tool counts per server/profile on the Settings page.

Done when:

- a user can tell whether a problem is provider-related, MCP-related, or backend-related
- false ambiguity around “saved but not yet active” is reduced

## Phase 6: Clean up the old sidebar implementation

- Remove the old inline settings panel markup from [index.html](/Users/twadmin/repo/apps/AI-Agent/index.html) once the full-page version is fully wired.
- Remove `.settings-panel`, `.settings-toggle-btn`, and related panel-only styling if no longer used.
- Keep shared form styles only if they are still useful in the new page.
- Update any copy that still implies Settings is a collapsed sidebar control.

Done when:

- there is only one Settings surface in the app
- no dead toggle logic or orphaned CSS remains

## Phase 7: Verify bridge and profile behavior did not regress

- Confirm `GET /tools?profile=ollama-local` still reflects the local profile correctly.
- Confirm `GET /tools?profile=ollama-cloud` still reflects the cloud profile correctly.
- Verify provider secrets still load per profile/provider scope key.
- Verify MCP token saves still survive app restart.
- Verify changing PlanManager or Homelab settings still restarts the backend cleanly.
- Verify chat still uses the active session profile after leaving Settings.

## Testing checklist

- Run JavaScript syntax checks used by the project.
- Run Python compilation checks used by the project.
- Run the automated test suite.
- Manually test on macOS:
  - open Settings from chat
  - switch between `Ollama Local` and `Ollama Cloud`
  - edit model/base URL/system prompt per profile
  - save/load provider API keys
  - enable and disable PlanManager
  - enable and disable Homelab MCP
  - save MCP tokens
  - run `Test Connection`
  - return to chat and confirm the selected session still works
  - restart the app and confirm settings persist

## Suggested implementation order

1. Add Settings view state and navigation without deleting the old panel.
2. Build the new full-page layout using the existing inputs and handlers.
3. Verify provider and MCP save flows still work.
4. Improve page-level status feedback.
5. Remove the old sidebar settings panel and cleanup CSS/JS.
6. Run verification and do a macOS smoke test.

## Nice-to-have follow-ups

- Add per-server tool discovery summaries in Settings.
- Add restart-required messaging only when a change actually needs it.
- Add explicit unsaved-state UI if auto-save is reduced later.
- Add support for user-defined extra MCP servers after the full-page settings flow is stable.

## Risks to watch

- Accidentally persisting secrets into normal renderer config.
- Breaking profile-scoped provider keys when switching between local and cloud.
- Triggering backend restarts too often during field edits.
- Letting the new Settings page drift away from the current `main.js` and Python bridge contracts.
- Breaking the current clean two-profile mental model by over-generalizing the page too early.

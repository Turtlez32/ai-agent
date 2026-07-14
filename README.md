# AgentDesk

AgentDesk is a local Electron client for chatting with local and cloud AI providers and for using authenticated remote MCP servers.

This repository owns the UI, chat/session state, provider configuration, secure client credentials, MCP discovery/calls, tool approvals, and result presentation. Homelab tool execution now lives in the separate `ai-mcp` service.

## Architecture

```text
AgentDesk on macOS
├── OpenAI-compatible providers
│   ├── Ollama Local
│   ├── Ollama Cloud
│   └── Reflection profile on Ollama Cloud
└── MCP Streamable HTTP servers
    ├── PlanManager (hosted HTTPS)
    └── AI-MCP (private LAN / WireGuard)
```

The Electron main process stores secrets with `safeStorage`, writes only non-secret MCP configuration to `agentdesk-mcp.json`, and starts the local Python bridge. The bridge discovers remote MCP tools and presents them to the existing chat loop as namespaced OpenAI-compatible functions.

## Requirements

- macOS for the Electron desktop UI.
- Node.js 22 LTS.
- Python 3.11 or newer.
- A local or network-accessible OpenAI-compatible model provider.

The UI cannot run on a headless SSH server without a display. Development may happen remotely, but the Electron window should run on the Mac.

## Install and run

```bash
npm install
npm start
```

List Python tests:

```bash
python3 -m unittest discover -v
```

## AI providers

Built-in provider defaults:

- Ollama Local: `http://127.0.0.1:11434/v1`
- Ollama Cloud: configurable base URL and API key, intended for your Ollama Cloud account

Provider API keys are encrypted through Electron `safeStorage`.

## Remote MCP servers

Built-in server defaults:

- PlanManager: `https://plans.turtlez.au/api/mcp`, available to the `ollama-local`, `ollama-cloud`, and `reflection` profiles.
- Homelab: `http://10.3.40.23:8000/mcp`, available to the `ollama-local`, `ollama-cloud`, and `reflection` profiles.
- Notion: `https://mcp.notion.com/mcp`, available to the `ollama-local`, `ollama-cloud`, and `reflection` profiles.

PlanManager and Homelab are disabled until enabled in Settings and require independently stored bearer tokens. Notion is disabled until enabled and connected through its browser-based OAuth flow. Its access and refresh credentials are encrypted with Electron secure storage; they are never written to the MCP configuration file.

The Python adapter implements MCP Streamable HTTP initialization, `notifications/initialized`, `tools/list`, and `tools/call`. Discovered functions are namespaced to prevent collisions:

```text
mcp__planmanager__plan_get
mcp__homelab__ping_homelab
```

Additional MCP servers can be added to the non-secret `agentdesk-mcp.json` file using this shape:

```json
{
  "servers": {
    "example": {
      "enabled": true,
      "url": "https://example.test/mcp",
      "profiles": ["ollama-local"]
    }
  }
}
```

Server names must contain lowercase letters, numbers, underscores, or hyphens. A profile may be `ollama-local`, `ollama-cloud`, `reflection`, or `*`.

Secrets are never read from this file. Built-in bearer tokens and OAuth credentials are managed in Settings. Notion uses OAuth with PKCE and dynamic client registration, then refreshes credentials before the local bridge starts.

For reliable local-model context usage, AgentDesk initially exposes the core Notion workflow tools: search, fetch, create/update pages, query data sources, and retrieve async task status.

## Session profiles

- Ollama Local: local or homelab Ollama-compatible endpoint, with its own saved base URL, model, and API key.
- Ollama Cloud: external Ollama Cloud endpoint, with its own saved base URL, model, and API key.
- Reflection: a guided interview-style profile that defaults to Ollama Cloud and keeps its own saved prompt, base URL, model, and API key.

Each profile stores settings separately, so local and cloud connections can point at different endpoints and use different models at the same time.

### Daily reflection tags

For reliable Daily Reflections saves, add an allow list to the Reflection profile's system prompt, for example: `Use this tag allow list: Work, Family, Health, Rest.` The generated reflection JSON will keep approved tags in `Tags` and put anything else in `Proposed New Tags`. When proposed tags exist, AgentDesk presents the finished payload and asks you to add those tags in Notion before it saves; it will not attempt a save that would fail or silently drop the tags.

MCP discovery failures do not stop normal chat; the affected remote tools are omitted until the server becomes available.

## Local Python bridge

Electron starts `homelab_api.py` on `127.0.0.1:8765`.

Endpoints:

- `GET /health`
- `GET /tools?profile=ollama-local`
- `GET /mcp/status`
- `POST /tools/run`
- `POST /chat`
- `POST /chat/stream`
- `POST /test-connection`

For deterministic MCP testing in the chat UI, you can run a tool directly with:

```text
/tool mcp__planmanager__plan_list {}
```

Despite its historical filename, `homelab_api.py` is now the local AgentDesk bridge. It does not host the homelab MCP server or execute homelab commands.

## Build

Build the local macOS application:

```bash
npm run build:dir
```

Create a ZIP artifact:

```bash
npm run build
```

The packaged app includes the Python client/bridge files under `Resources/python` and expects a Python runtime on the Mac. Set `AGENTDESK_PYTHON_BIN` to override runtime discovery.

## Security boundary

- AgentDesk stores client credentials and asks for user confirmation.
- Remote MCP servers authenticate, authorize, execute, and audit tools.
- AgentDesk contains no embedded homelab command allowlist or server configuration.
- AI-MCP remains private to the LAN/WireGuard network.
- PlanManager remains an authenticated hosted MCP server.

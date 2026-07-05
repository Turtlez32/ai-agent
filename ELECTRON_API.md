# AgentDesk Local Bridge

AgentDesk uses a small Python HTTP bridge on `127.0.0.1:8765`. It connects the Electron UI to OpenAI-compatible providers and authenticated remote MCP servers.

The bridge is a client, not a homelab MCP server.

## Endpoints

### `GET /health`

Reports bridge and non-secret MCP configuration readiness.

### `GET /tools?profile=<profile>`

Returns local tools plus tools discovered from enabled MCP servers assigned to the selected profile. Remote tools are namespaced as:

```text
mcp__<server>__<remote-tool>
```

### `GET /mcp/status`

Returns non-secret configured readiness, discovered server capabilities, namespaced tools, and per-server discovery errors.

### `POST /chat`

Runs one chat request through the selected provider and profile.

### `POST /chat/stream`

Runs chat as Server-Sent Events. Event types include:

- `status`
- `content.delta`
- `model.progress`
- `tool.event`
- `done`
- `error`

### `POST /test-connection`

Checks an OpenAI-compatible provider through its `/v1/models` endpoint.

### `POST /reflection/save`

Sends a confirmed reflection payload to the configured workflow.

## Remote MCP lifecycle

For each enabled server, the adapter:

1. Sends `initialize`.
2. Captures the optional `MCP-Session-Id`.
3. Sends `notifications/initialized`.
4. Calls `tools/list` for discovery.
5. Converts each input schema into the existing function-tool format.
6. Calls `tools/call` when selected by the model.

Bearer tokens are supplied by Electron through the spawned process environment. They are never written to the non-secret MCP configuration file or returned by health/status endpoints.

## Failure behavior

An unavailable MCP server does not prevent the bridge from starting or normal chat from working. Its tools are omitted from the profile until discovery succeeds. Tool-call failures return structured error events to the UI.

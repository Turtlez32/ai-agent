# Electron API Integration

This project exposes a small local HTTP API for the homelab agent in [homelab_api.py](/Users/twadmin/repo/apps/AI-Agent/homelab_api.py).

## Start the API

```bash
/opt/homebrew/bin/python3.11 /Users/twadmin/repo/apps/AI-Agent/homelab_api.py --host 127.0.0.1 --port 8765
```

The API is local-only by default and listens on:

```text
http://127.0.0.1:8765
```

## Endpoints

### `GET /health`

Use this to confirm the backend is running.

Example response:

```json
{
  "ok": true,
  "service": "homelab-api",
  "status": "ok"
}
```

### `GET /tools`

Returns the available homelab tools and their parameter schema.

### `POST /chat`

Send a prompt to the local homelab agent.

Request body:

```json
{
  "prompt": "Run the homelab check \"k3s_nodes\" and summarize cluster health.",
  "model": "gemma4:e4b",
  "base_url": "http://ai.turtleware.au:11434",
  "api_key": "",
  "max_iterations": 8,
  "think": false
}
```

Notes:

- `prompt` is required
- `model` is optional and defaults to `gemma4:e4b`
- `base_url` is optional and can be either `http://host:11434` or `http://host:11434/v1`
- `api_key` is optional and, when present, is sent as `Authorization: Bearer <API_KEY>`
- `think` is optional and defaults to `false`
- upstream provider calls still use `POST /v1/chat/completions`, but the backend now requests `stream: true` and parses SSE internally

Example response:

```json
{
  "ok": true,
  "prompt": "Run the homelab check \"k3s_nodes\" and summarize cluster health.",
  "model": "gemma4:e4b",
  "base_url": "http://ai.turtleware.au:11434/v1",
  "answer": "All 6 nodes are reported as Ready, indicating good cluster health. The cluster currently consists of 3 control-plane nodes and 3 worker nodes, running Kubernetes version v1.30.2+k3s2.",
  "tool_events": [
    {
      "tool_name": "run_homelab_check",
      "summary": "All 6 nodes are Ready. Cluster has 3 control-plane node(s) and 3 worker node(s). Kubernetes version: v1.30.2+k3s2.",
      "ok": true,
      "result": {
        "ok": true,
        "summary": "All 6 nodes are Ready. Cluster has 3 control-plane node(s) and 3 worker node(s). Kubernetes version: v1.30.2+k3s2.",
        "data": {
          "name": "k3s_nodes",
          "type": "command",
          "command": "kubectl get nodes -o wide",
          "exit_code": 0,
          "stdout": "...",
          "stderr": ""
        },
        "error": null
      }
    }
  ],
  "model_events": [],
  "service": "homelab-api",
  "normalized_base_url": "http://ai.turtleware.au:11434/v1"
}
```

When the upstream provider emits Hermes SSE progress frames, they are returned in `model_events` as lightweight records with the original payload.

### `POST /chat/stream`

This endpoint is intended for the Electron renderer when you want live UI updates.

It accepts the same JSON body as `POST /chat`, but responds as Server-Sent Events with local events such as:

- `status`
- `content.delta`
- `model.progress`
- `tool.event`
- `done`
- `error`

## Electron usage

The frontend should call the API with `fetch`.

Session history is now persisted by the Electron main process to a JSON file in the app's `userData` directory, using the filename `agentdesk-sessions.json`. Existing renderer `localStorage` sessions are migrated on first launch after the change.

Long-running chat jobs also trigger a native OS notification on completion through Electron IPC. Notifications fire after 15 seconds for completed or failed runs, and are skipped if the app window still has focus.

Example renderer-side request:

```ts
const response = await fetch("http://127.0.0.1:8765/chat", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    prompt: 'Run the homelab check "server_ups" and summarize it.',
    model: "gemma4:e4b",
    base_url: "http://ai.turtleware.au:11434",
    api_key: "",
    think: false,
  }),
});

const data = await response.json();
```

Recommended UI mapping:

- Show `answer` in the main assistant message
- Show `tool_events[].summary` in a tool activity panel
- Optionally surface `model_events` for provider-native progress badges such as Hermes tool-start events
- Use `tool_events[].result.data` only for advanced inspection or developer mode

## Named providers

The desktop app now includes these OpenAI-compatible providers:

- `AI Homelab` at `http://ai.turtleware.au:11434`
- `Hermes Homelab` at `http://hermes.turtleware.au:8642/v1`

Hermes defaults to the `hermes-agent` model and supports bearer-token authentication.

## Connectivity test

`POST /test-connection` performs a provider health check by calling `GET /v1/models` with the selected base URL and bearer token.

## Suggested Electron flow

1. Start the Python API when the app launches.
2. Poll `GET /health` until it returns `ok: true`.
3. Send chat prompts to `POST /chat`.
4. Render `answer` in the chat transcript.
5. Optionally render tool summaries and raw tool payloads in a side panel.

## Minimal spawn example

Main-process example:

```ts
import { spawn } from "node:child_process";

const apiProcess = spawn("/opt/homebrew/bin/python3.11", [
  "/Users/twadmin/repo/apps/AI-Agent/homelab_api.py",
  "--host",
  "127.0.0.1",
  "--port",
  "8765",
]);
```

If you already have another process manager, you can run the API separately and let Electron connect to it.

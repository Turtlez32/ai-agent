# Local Tool-Calling Agent

This workspace already has Python tools in:

- `api_calling.py`
- `cmd_calling.py`
- `daily_reflection_tool.py`
- `error_recovery.py`
- `homelab_mcp_server.py`

`gemma_agent.py` turns those scripts into a single local agent that:

1. sends your message to a local OpenAI-compatible model server
2. lets the model choose a Python tool
3. runs the tool locally
4. sends the tool result back to the model
5. prints the final answer

It is designed for local servers like LM Studio at `http://127.0.0.1:1234/v1`.
Internally, the agent now keeps the same `/v1/chat/completions` endpoint but requests `stream: true`, parses SSE chunks, reconstructs tool calls, and tolerates Hermes-specific `hermes.tool.progress` events.

## Quick start

List the tools the agent can use:

```bash
python3 gemma_agent.py --list-tools
```

List the models exposed by your local server:

```bash
python3 gemma_agent.py --list-models
```

Run one prompt:

```bash
python3 gemma_agent.py --model gemma4 "What files are in this folder and what time is it in Tokyo?"
```

Run an interactive chat:

```bash
python3 gemma_agent.py --model gemma4 --repl
```

## How it works

The agent imports `TOOL_FUNCTIONS` and `available_tools` from your existing scripts, merges them into one tool registry, and calls your model using the OpenAI-style `chat/completions` API.

That means you can keep adding tools to those scripts as ordinary Python functions, then expose them by updating:

- `TOOL_FUNCTIONS`
- `available_tools`

## Config

Optional environment variables:

```bash
export LM_STUDIO_BASE_URL="http://127.0.0.1:1234/v1"
export LM_STUDIO_MODEL="gemma4"
export DAILY_REFLECTION_WEBHOOK_URL="https://your-n8n-host/webhook/your-id"
export DAILY_REFLECTION_TOKEN="your-shared-secret"
```

PlanManager MCP settings are owned by AgentDesk:

- non-secret server settings are written to `agentdesk-mcp.json` in Electron's `userData` directory
- the bearer token is encrypted with Electron `safeStorage` and is never written to that JSON file
- the Python backend receives the config path and token only in its spawned process environment

The initial configuration defaults to `https://plans.turtlez.au/api/mcp` and remains disabled until enabled in Settings.

Then you can run:

```bash
python3 gemma_agent.py "Convert 100 USD to AUD"
```

## Notes

- `cmd_calling.py` includes `execute_python_code`, which is powerful and not safe for untrusted users.
- `api_calling.py` uses external APIs for weather, news, time, and currency.
- `error_recovery.py` is useful as an example of a multi-step agent loop with recovery behavior.

## MCP server for LM Studio and other agents

This repo now includes `homelab_mcp_server.py`, a small MCP server that:

- exposes your existing Python tools
- adds config-driven homelab checks
- supports `stdio` for desktop MCP hosts
- supports HTTP transports for MCP clients that prefer networked servers

### Install MCP dependencies

```bash
python3 -m pip install -r requirements-mcp.txt
```

### Create your homelab config

```bash
cp homelab_config.example.json homelab_config.json
```

Then edit `homelab_config.json` and keep only the checks you want the model to be allowed to run.

### Run the MCP server locally

For LM Studio and most desktop hosts, use stdio:

```bash
python3 homelab_mcp_server.py --transport stdio
```

For HTTP-based clients:

```bash
python3 homelab_mcp_server.py --transport streamable-http --host 127.0.0.1 --port 8000
```

### Add it to LM Studio

LM Studio supports local MCP servers through `mcp.json`. Add an entry like this:

```json
{
  "mcpServers": {
    "homelab-tools": {
      "command": "python3",
      "args": [
        "/Users/twadmin/repo/apps/AI-Agent/homelab_mcp_server.py",
        "--transport",
        "stdio"
      ],
      "env": {
        "HOMELAB_CONFIG": "/Users/twadmin/repo/apps/AI-Agent/homelab_config.json"
      }
    }
  }
}
```

In LM Studio, open the Program sidebar and edit `mcp.json`, then reload MCPs.

### Example homelab MCP tools

- `list_homelab_checks`
- `run_homelab_check`
- `get_homelab_note`
- `get_homelab_config_path`
- `save_daily_reflection_entry`

The `run_homelab_check` tool is intentionally allowlisted. The model can only run checks you define in `homelab_config.json`.

## Direct Ollama CLI

If you want to bypass OpenCode entirely, use `ollama_homelab_cli.py`. It talks directly to Ollama's OpenAI-compatible API and executes the homelab tools itself.

List available tools:

```bash
python3 /Users/twadmin/repo/apps/AI-Agent/ollama_homelab_cli.py --list-tools
```

Run one prompt:

```bash
python3 /Users/twadmin/repo/apps/AI-Agent/ollama_homelab_cli.py \
  --model gemma4:e4b \
  --base-url http://ai.turtleware.au:11434/v1 \
  "Run the homelab check \"k3s_nodes\" and summarize cluster health."
```

Run interactive mode:

```bash
python3 /Users/twadmin/repo/apps/AI-Agent/ollama_homelab_cli.py \
  --model gemma4:e4b \
  --base-url http://ai.turtleware.au:11434/v1 \
  --repl
```

Optional flags:

- `--verbose` prints each tool call and raw tool result
- `--think false` asks Ollama not to expose thinking

## Streaming compatibility notes

- The Python agents keep using OpenAI-style `POST /v1/chat/completions`.
- Requests now set `stream: true` and assemble the final assistant message from SSE chunks.
- Incremental `tool_calls` deltas are merged back into the same shape the rest of the agent loop already expects.
- Hermes-specific `event: hermes.tool.progress` frames are handled separately so they do not break JSON parsing.

## Local HTTP API

You can also run the homelab agent as a local HTTP service for desktop apps such as Electron.

Start it with:

```bash
/opt/homebrew/bin/python3.11 /Users/twadmin/repo/apps/AI-Agent/homelab_api.py --host 127.0.0.1 --port 8765
```

Endpoints:

- `GET /health`
- `GET /tools`
- `POST /chat`
- `POST /test-connection`

See [ELECTRON_API.md](/Users/twadmin/repo/apps/AI-Agent/ELECTRON_API.md) for integration details and request/response examples.

## Desktop providers

The Mac app includes named OpenAI-compatible backends for:

- `AI Homelab` with default URL `http://ai.turtleware.au:11434`
- `Hermes Homelab` with default URL `http://hermes.turtleware.au:8642/v1` and default model `hermes-agent`

Hermes uses bearer-token authentication, and its API key is stored through the Electron main process rather than renderer local storage.

## Session profiles

Each chat session can now keep its own profile:

- `General` for normal conversation without tools
- `Reflection` for guided reflection chat with `save_daily_reflection` available when the final entry is ready
- `Homelab` for operational tool-calling with the homelab toolset

The selected profile is stored with the session, so you can keep separate ongoing chats for each mode.
\

## Build the desktop app

You no longer need to launch AgentDesk only from VS Code.

Build a local macOS app bundle with:

```bash
npm run build:dir
```

That produces:

```text
dist/mac-arm64/AgentDesk.app
```

If you want distributable artifacts such as a DMG and ZIP, run:

```bash
npm run build
```

Notes:

- The packaged app includes the Python backend scripts and homelab config files under the app's `Resources/python` directory.
- The app still expects a local Python 3 runtime on the Mac. It checks `AGENTDESK_PYTHON_BIN` first, then common locations such as `/opt/homebrew/bin/python3.11` and `/usr/bin/python3`.
- If you want to override the bundled homelab config, place `homelab_config.json` in the app's `userData` directory or set `HOMELAB_CONFIG`.
- `npm run build` is the offline-friendly default and produces the signed `.app` inside a ZIP. Use `npm run build:dmg` only when the machine can reach GitHub, because DMG creation pulls an extra helper bundle.

## GitLab pipeline

This repo now includes:

- [.gitlab-ci.yml](/Users/twadmin/repo/apps/AI-Agent/.gitlab-ci.yml)
- [.gitlab/release_gitlab.py](/Users/twadmin/repo/apps/AI-Agent/.gitlab/release_gitlab.py)

Pipeline behavior:

- `verify` runs syntax checks for the Electron and Python entry points
- `build_macos` builds the macOS app and ZIP artifact
- `release_gitlab` runs only on tags, uploads the ZIP and blockmap to the GitLab generic package registry, and creates or updates a GitLab Release

Important assumptions:

- The project needs a GitLab runner tagged `macos`
- That runner must have Node, npm, and Python 3 available
- The release pipeline currently publishes the macOS arm64 ZIP as the primary artifact

Suggested release flow:

```bash
git tag v1.0.0
git push origin v1.0.0
```

That tag should trigger the release stage and publish the packaged app to GitLab.

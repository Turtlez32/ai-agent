# Local Tool-Calling Agent

This workspace already has Python tools in:

- `api_calling.py`
- `cmd_calling.py`
- `error_recovery.py`
- `homelab_mcp_server.py`

`gemma_agent.py` turns those scripts into a single local agent that:

1. sends your message to a local OpenAI-compatible model server
2. lets the model choose a Python tool
3. runs the tool locally
4. sends the tool result back to the model
5. prints the final answer

It is designed for local servers like LM Studio at `http://127.0.0.1:1234/v1`.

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
```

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

See [ELECTRON_API.md](/Users/twadmin/repo/apps/AI-Agent/ELECTRON_API.md) for integration details and request/response examples.

## Per-chat model selection

The Electron app now keeps provider, model, base URL, and API key settings per chat session. That means you can keep one chat pointed at your local Ollama-compatible endpoint and switch another chat to OpenAI for a Codex-oriented model.

Suggested OpenAI session settings:

- Provider: `OpenAI / Codex API`
- Base URL: `https://api.openai.com/v1`
- Model: `gpt-5.2-codex`

Important:

- a ChatGPT or Codex subscription is not the same as an OpenAI API key
- to use OpenAI-hosted models in this app, you still need an API key from the OpenAI platform
- this first pass stores the API key in browser local storage, not the macOS keychain

from __future__ import annotations

import json
import re
import threading
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from typing import Any, Callable

from mcp_config import MCPServerConfig, load_mcp_config


MCP_PROTOCOL_VERSION = "2025-06-18"
DEFAULT_TIMEOUT_SECONDS = 15
DEFAULT_CACHE_SECONDS = 60
TOOL_NAME_PATTERN = re.compile(r"[^a-zA-Z0-9_-]+")
NOTION_DEFAULT_TOOLS = {
    "notion-search",
    "notion-fetch",
    "notion-query-data-sources",
    "notion-get-async-task",
}


class MCPClientError(RuntimeError):
    pass


@dataclass(frozen=True)
class DiscoveredTool:
    server_name: str
    remote_name: str
    local_name: str
    description: str
    input_schema: dict[str, Any]


def _extract_text_summary(result: dict[str, Any], fallback: str) -> str:
    content = result.get("content")
    if isinstance(content, list):
        for item in content:
            if not isinstance(item, dict):
                continue
            text = item.get("text")
            if isinstance(text, str) and text.strip():
                return text.strip()
    return fallback


def _mcp_error_summary(result: dict[str, Any]) -> str | None:
    """Recognize error objects embedded as JSON text by remote MCP servers."""
    if not isinstance(result, dict):
        return None
    is_api_error = result.get("name") == "APIResponseError" or (
        isinstance(result.get("status"), int) and result["status"] >= 400
    )
    if not is_api_error:
        return None
    body = result.get("body")
    if isinstance(body, str):
        try:
            parsed_body = json.loads(body)
            if isinstance(parsed_body, dict) and parsed_body.get("message"):
                return str(parsed_body["message"])
        except json.JSONDecodeError:
            pass
    return str(result.get("message") or result.get("code") or "Remote MCP tool validation failed.")


def normalize_tool_result(result: dict[str, Any], fallback_summary: str) -> dict[str, Any]:
    if not isinstance(result, dict):
        return {
            "ok": True,
            "summary": fallback_summary,
            "data": result,
            "error": None,
        }

    embedded_error = _mcp_error_summary(result)
    if embedded_error:
        return {
            "ok": False,
            "summary": embedded_error,
            "data": result,
            "error": {"type": "mcp_tool_error", "message": embedded_error},
        }

    if "ok" in result:
        normalized = dict(result)
        normalized.setdefault("summary", fallback_summary)
        normalized.setdefault("data", None)
        normalized.setdefault("error", None)
        return normalized

    summary = _extract_text_summary(result, fallback_summary)
    is_error = bool(result.get("isError", False))
    return {
        "ok": not is_error,
        "summary": summary,
        "data": result.get("structuredContent", result),
        "error": None if not is_error else {"type": "mcp_tool_error", "message": summary},
    }


def _decode_mcp_body(body: bytes, content_type: str) -> dict[str, Any]:
    text = body.decode("utf-8", errors="replace").strip()
    if not text:
        return {}
    if "text/event-stream" not in content_type.lower():
        parsed = json.loads(text)
        if not isinstance(parsed, dict):
            raise MCPClientError("MCP response was not a JSON object.")
        return parsed

    messages: list[dict[str, Any]] = []
    data_lines: list[str] = []
    for line in text.splitlines() + [""]:
        if line.startswith("data:"):
            data_lines.append(line[5:].lstrip())
        elif not line.strip() and data_lines:
            parsed = json.loads("\n".join(data_lines))
            if isinstance(parsed, dict):
                messages.append(parsed)
            data_lines = []
    if not messages:
        raise MCPClientError("MCP SSE response did not contain a JSON message.")
    return messages[-1]


def _safe_error_message(exc: urllib.error.HTTPError) -> str:
    body = exc.read().decode("utf-8", errors="replace").strip()
    if body:
        try:
            parsed = json.loads(body)
            error = parsed.get("error", {})
            return str(error.get("message") or parsed.get("summary") or body)
        except json.JSONDecodeError:
            return body[:500]
    return str(exc.reason)


class StreamableHTTPMCPClient:
    def __init__(
        self,
        server: MCPServerConfig,
        timeout_seconds: int = DEFAULT_TIMEOUT_SECONDS,
        opener: Callable[..., Any] = urllib.request.urlopen,
    ):
        self.server = server
        self.timeout_seconds = timeout_seconds
        self._opener = opener
        self._session_id = ""
        self._next_id = 1

    def _headers(self) -> dict[str, str]:
        headers = {
            "Accept": "application/json, text/event-stream",
            "Content-Type": "application/json",
            "User-Agent": "AgentDesk-MCP/1.0",
        }
        if self.server.token:
            headers["Authorization"] = f"Bearer {self.server.token}"
        if self._session_id:
            headers["MCP-Session-Id"] = self._session_id
        return headers

    def _post(self, payload: dict[str, Any], expect_response: bool = True) -> dict[str, Any]:
        request = urllib.request.Request(
            self.server.url,
            data=json.dumps(payload).encode("utf-8"),
            headers=self._headers(),
            method="POST",
        )
        try:
            with self._opener(request, timeout=self.timeout_seconds) as response:
                session_id = response.headers.get("MCP-Session-Id", "").strip()
                if session_id:
                    self._session_id = session_id
                body = response.read()
                if not expect_response and not body:
                    return {}
                return _decode_mcp_body(body, response.headers.get("Content-Type", ""))
        except urllib.error.HTTPError as exc:
            raise MCPClientError(
                f"MCP server '{self.server.name}' returned HTTP {exc.code}: {_safe_error_message(exc)}"
            ) from exc
        except urllib.error.URLError as exc:
            raise MCPClientError(
                f"MCP server '{self.server.name}' is unreachable: {exc.reason}"
            ) from exc
        except TimeoutError as exc:
            raise MCPClientError(
                f"MCP server '{self.server.name}' timed out after {self.timeout_seconds} seconds."
            ) from exc

    def _request(self, method: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
        request_id = self._next_id
        self._next_id += 1
        response = self._post(
            {
                "jsonrpc": "2.0",
                "id": request_id,
                "method": method,
                "params": params or {},
            }
        )
        if response.get("id") != request_id:
            raise MCPClientError(f"MCP server '{self.server.name}' returned an unexpected response id.")
        if response.get("error"):
            error = response["error"]
            raise MCPClientError(
                f"MCP {method} failed on '{self.server.name}': "
                f"{error.get('message', 'unknown error')}"
            )
        result = response.get("result", {})
        if not isinstance(result, dict):
            raise MCPClientError(f"MCP {method} result from '{self.server.name}' was invalid.")
        return result

    def initialize(self) -> dict[str, Any]:
        result = self._request(
            "initialize",
            {
                "protocolVersion": MCP_PROTOCOL_VERSION,
                "capabilities": {},
                "clientInfo": {
                    "name": "AgentDesk",
                    "version": "1.0.0",
                },
            },
        )
        self._post(
            {
                "jsonrpc": "2.0",
                "method": "notifications/initialized",
            },
            expect_response=False,
        )
        return result

    def list_tools(self) -> tuple[dict[str, Any], list[dict[str, Any]]]:
        initialize_result = self.initialize()
        tools_result = self._request("tools/list")
        tools = tools_result.get("tools", [])
        if not isinstance(tools, list):
            raise MCPClientError(f"MCP tools/list from '{self.server.name}' was invalid.")
        return initialize_result, [tool for tool in tools if isinstance(tool, dict)]

    def call_tool(self, name: str, arguments: dict[str, Any]) -> dict[str, Any]:
        self.initialize()
        return self._request(
            "tools/call",
            {
                "name": name,
                "arguments": arguments,
            },
        )


def local_tool_name(server_name: str, remote_name: str) -> str:
    safe_server = TOOL_NAME_PATTERN.sub("_", server_name).strip("_")
    safe_tool = TOOL_NAME_PATTERN.sub("_", remote_name).strip("_")
    return f"mcp__{safe_server}__{safe_tool}"[:64]


def _compact_tool_text(value: Any, limit: int) -> str:
    text = str(value or "").strip()
    return text if len(text) <= limit else f"{text[:limit - 1].rstrip()}…"


def _compact_tool_schema(value: Any) -> Any:
    """Keep type/shape information while preventing verbose remote docs from exhausting model context."""
    if isinstance(value, list):
        return [_compact_tool_schema(item) for item in value]
    if not isinstance(value, dict):
        return value
    compact: dict[str, Any] = {}
    for key, item in value.items():
        if key == "description":
            compact[key] = _compact_tool_text(item, 180)
        else:
            compact[key] = _compact_tool_schema(item)
    return compact


class RemoteMCPAdapter:
    def __init__(self, cache_seconds: int = DEFAULT_CACHE_SECONDS):
        self.cache_seconds = cache_seconds
        self._lock = threading.Lock()
        self._cached_at = 0.0
        self._tools: dict[str, DiscoveredTool] = {}
        self._capabilities: dict[str, dict[str, Any]] = {}
        self._errors: dict[str, str] = {}

    def refresh(self, force: bool = False) -> None:
        with self._lock:
            if not force and self._tools and time.monotonic() - self._cached_at < self.cache_seconds:
                return

            tools: dict[str, DiscoveredTool] = {}
            capabilities: dict[str, dict[str, Any]] = {}
            errors: dict[str, str] = {}
            for server in load_mcp_config().values():
                if not server.enabled:
                    continue
                if not server.token:
                    errors[server.name] = (
                        "OAuth connection is not configured."
                        if server.auth == "oauth"
                        else "Bearer token is not configured."
                    )
                    continue
                try:
                    initialize_result, remote_tools = StreamableHTTPMCPClient(server).list_tools()
                    capabilities[server.name] = {
                        "protocolVersion": initialize_result.get("protocolVersion"),
                        "serverInfo": initialize_result.get("serverInfo", {}),
                        "capabilities": initialize_result.get("capabilities", {}),
                    }
                    for remote_tool in remote_tools:
                        remote_name = str(remote_tool.get("name") or "").strip()
                        if not remote_name:
                            continue
                        local_name = local_tool_name(server.name, remote_name)
                        if local_name in tools:
                            raise MCPClientError(f"Duplicate normalized MCP tool name '{local_name}'.")
                        input_schema = remote_tool.get("inputSchema") or {"type": "object", "properties": {}}
                        if not isinstance(input_schema, dict):
                            input_schema = {"type": "object", "properties": {}}
                        tools[local_name] = DiscoveredTool(
                            server_name=server.name,
                            remote_name=remote_name,
                            local_name=local_name,
                            description=str(remote_tool.get("description") or remote_name),
                            input_schema=input_schema,
                        )
                except (MCPClientError, OSError, ValueError, json.JSONDecodeError) as exc:
                    errors[server.name] = str(exc)

            self._tools = tools
            self._capabilities = capabilities
            self._errors = errors
            self._cached_at = time.monotonic()

    def _profile_tools(self, profile: str) -> dict[str, DiscoveredTool]:
        self.refresh()
        servers = load_mcp_config()
        return {
            name: tool
            for name, tool in self._tools.items()
            if tool.server_name in servers and servers[tool.server_name].supports_profile(profile)
        }

    def tool_schemas(self, profile: str) -> list[dict[str, Any]]:
        return [
            {
                "type": "function",
                "function": {
                    "name": tool.local_name,
                    "description": f"[{tool.server_name}] {_compact_tool_text(tool.description, 400)}",
                    "parameters": _compact_tool_schema(tool.input_schema),
                },
            }
            for tool in self._profile_tools(profile).values()
            if tool.server_name != "notion" or tool.remote_name in NOTION_DEFAULT_TOOLS
        ]

    def tool_functions(self, profile: str, include_hidden_notion_tools: bool = False) -> dict[str, Callable[..., Any]]:
        functions: dict[str, Callable[..., Any]] = {}
        for tool in self._profile_tools(profile).values():
            if (
                tool.server_name == "notion"
                and tool.remote_name not in NOTION_DEFAULT_TOOLS
                and not include_hidden_notion_tools
            ):
                continue
            functions[tool.local_name] = self._make_tool_function(tool)
        return functions

    def _make_tool_function(self, tool: DiscoveredTool) -> Callable[..., Any]:
        def call_remote_tool(**arguments: Any) -> Any:
            servers = load_mcp_config()
            server = servers.get(tool.server_name)
            if not server or not server.configured:
                raise MCPClientError(f"MCP server '{tool.server_name}' is not configured.")
            result = StreamableHTTPMCPClient(server).call_tool(tool.remote_name, arguments)
            fallback_summary = f"{tool.remote_name} completed successfully."
            if isinstance(result.get("structuredContent"), dict):
                return normalize_tool_result(result, fallback_summary)
            content = result.get("content")
            if isinstance(content, list) and len(content) == 1 and isinstance(content[0], dict):
                text = content[0].get("text")
                if isinstance(text, str):
                    try:
                        parsed_text = json.loads(text)
                        if isinstance(parsed_text, dict):
                            return normalize_tool_result(parsed_text, text.strip() or fallback_summary)
                        return {
                            "ok": True,
                            "summary": text.strip() or fallback_summary,
                            "data": parsed_text,
                            "error": None,
                        }
                    except json.JSONDecodeError:
                        return normalize_tool_result(result, text.strip() or fallback_summary)
            return normalize_tool_result(result, fallback_summary)

        return call_remote_tool

    def status(self, force: bool = False) -> dict[str, Any]:
        self.refresh(force=force)
        return {
            "capabilities": self._capabilities,
            "errors": self._errors,
            "tools": {
                name: {
                    "server": tool.server_name,
                    "remote_name": tool.remote_name,
                }
                for name, tool in self._tools.items()
            },
        }


REMOTE_MCP_ADAPTER = RemoteMCPAdapter()

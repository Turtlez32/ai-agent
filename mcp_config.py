from __future__ import annotations

import json
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import urlparse


DEFAULT_PLANMANAGER_URL = "https://plans.turtlez.au/api/mcp"
DEFAULT_TOKEN_ENV = "PLANMANAGER_MCP_TOKEN"


@dataclass(frozen=True)
class MCPServerConfig:
    name: str
    url: str
    enabled: bool
    token_env: str
    token: str

    @property
    def configured(self) -> bool:
        return self.enabled and bool(self.url and self.token)


def default_mcp_config() -> dict[str, Any]:
    return {
        "servers": {
            "planmanager": {
                "enabled": False,
                "url": DEFAULT_PLANMANAGER_URL,
                "token_env": DEFAULT_TOKEN_ENV,
            }
        }
    }


def _validate_server_url(value: Any) -> str:
    url = str(value or "").strip().rstrip("/")
    parsed = urlparse(url)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise ValueError("MCP server URL must be an absolute HTTP or HTTPS URL.")
    return url


def load_mcp_config(
    config_path: str | os.PathLike[str] | None = None,
    environ: dict[str, str] | None = None,
) -> dict[str, MCPServerConfig]:
    path_value = config_path or os.environ.get("AGENTDESK_MCP_CONFIG", "")
    raw_config = default_mcp_config()

    if path_value:
        path = Path(path_value).expanduser()
        try:
            loaded = json.loads(path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            loaded = {}
        if loaded and not isinstance(loaded, dict):
            raise ValueError("MCP configuration must be a JSON object.")
        raw_config = loaded or raw_config

    raw_servers = raw_config.get("servers", {})
    if not isinstance(raw_servers, dict):
        raise ValueError("MCP configuration 'servers' must be an object.")

    env = environ if environ is not None else os.environ
    servers: dict[str, MCPServerConfig] = {}
    for name, raw_server in raw_servers.items():
        if not isinstance(raw_server, dict):
            raise ValueError(f"MCP server '{name}' must be an object.")

        token_env = str(raw_server.get("token_env") or DEFAULT_TOKEN_ENV).strip()
        if not token_env:
            raise ValueError(f"MCP server '{name}' must define token_env.")

        servers[str(name)] = MCPServerConfig(
            name=str(name),
            url=_validate_server_url(raw_server.get("url") or DEFAULT_PLANMANAGER_URL),
            enabled=bool(raw_server.get("enabled", False)),
            token_env=token_env,
            token=str(env.get(token_env, "")).strip(),
        )

    return servers


def get_mcp_status() -> dict[str, Any]:
    try:
        servers = load_mcp_config()
    except (OSError, ValueError, json.JSONDecodeError) as exc:
        return {
            "ok": False,
            "error": {
                "type": type(exc).__name__,
                "message": str(exc),
            },
            "servers": {},
        }

    return {
        "ok": True,
        "servers": {
            name: {
                "enabled": server.enabled,
                "url": server.url,
                "token_configured": bool(server.token),
                "ready": server.configured,
            }
            for name, server in servers.items()
        },
    }

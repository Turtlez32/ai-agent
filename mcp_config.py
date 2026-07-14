from __future__ import annotations

import json
import os
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import urlparse


DEFAULT_SERVERS: dict[str, dict[str, Any]] = {
    "planmanager": {
        "enabled": False,
        "url": "https://plans.turtlez.au/api/mcp",
        "profiles": ["ollama-local", "ollama-cloud", "reflection"],
    },
    "homelab": {
        "enabled": False,
        "url": "http://10.3.40.23:8000/mcp",
        "profiles": ["ollama-local", "ollama-cloud", "reflection"],
    },
    "notion": {
        "enabled": False,
        "url": "https://mcp.notion.com/mcp",
        "auth": "oauth",
        "profiles": ["ollama-local", "ollama-cloud", "reflection"],
    },
}
SERVER_NAME_PATTERN = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")


@dataclass(frozen=True)
class MCPServerConfig:
    name: str
    url: str
    enabled: bool
    profiles: tuple[str, ...]
    token: str
    auth: str = "bearer"

    @property
    def configured(self) -> bool:
        return self.enabled and bool(self.url and self.token)

    def supports_profile(self, profile: str) -> bool:
        return self.enabled and ("*" in self.profiles or profile in self.profiles)


def default_mcp_config() -> dict[str, Any]:
    return {
        "servers": {
            name: {
                "enabled": server["enabled"],
                "url": server["url"],
                "profiles": list(server["profiles"]),
                "auth": server.get("auth", "bearer"),
            }
            for name, server in DEFAULT_SERVERS.items()
        }
    }


def _validate_server_name(value: Any) -> str:
    name = str(value or "").strip().lower()
    if not SERVER_NAME_PATTERN.fullmatch(name):
        raise ValueError(
            "MCP server names must use lowercase letters, numbers, underscores, or hyphens."
        )
    return name


def _validate_server_url(value: Any) -> str:
    url = str(value or "").strip().rstrip("/")
    parsed = urlparse(url)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise ValueError("MCP server URL must be an absolute HTTP or HTTPS URL.")
    return url


def _load_secrets(environ: dict[str, str]) -> dict[str, str]:
    raw_secrets = environ.get("AGENTDESK_MCP_SECRETS", "").strip()
    if not raw_secrets:
        return {}
    parsed = json.loads(raw_secrets)
    if not isinstance(parsed, dict):
        raise ValueError("AGENTDESK_MCP_SECRETS must contain a JSON object.")
    return {str(key): str(value or "").strip() for key, value in parsed.items()}


def load_mcp_config(
    config_path: str | os.PathLike[str] | None = None,
    environ: dict[str, str] | None = None,
) -> dict[str, MCPServerConfig]:
    path_value = config_path or os.environ.get("AGENTDESK_MCP_CONFIG", "")
    raw_config: dict[str, Any] = {}

    if path_value:
        path = Path(path_value).expanduser()
        try:
            loaded = json.loads(path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            loaded = {}
        if loaded and not isinstance(loaded, dict):
            raise ValueError("MCP configuration must be a JSON object.")
        raw_config = loaded or raw_config

    loaded_servers = raw_config.get("servers", {})
    if loaded_servers and not isinstance(loaded_servers, dict):
        raise ValueError("MCP configuration 'servers' must be an object.")
    raw_servers = {
        **default_mcp_config()["servers"],
        **(loaded_servers or {}),
    }

    env = environ if environ is not None else os.environ
    secrets = _load_secrets(env)
    servers: dict[str, MCPServerConfig] = {}
    for raw_name, raw_server in raw_servers.items():
        name = _validate_server_name(raw_name)
        if not isinstance(raw_server, dict):
            raise ValueError(f"MCP server '{name}' must be an object.")

        default_profiles = DEFAULT_SERVERS.get(name, {}).get("profiles", [])
        saved_profiles = raw_server.get("profiles", [])
        if not isinstance(saved_profiles, list):
            raise ValueError(f"MCP server '{name}' must define at least one profile.")
        raw_profiles = [*default_profiles, *saved_profiles]
        if not raw_profiles:
            raise ValueError(f"MCP server '{name}' must define at least one profile.")
        profiles = tuple(
            dict.fromkeys(str(profile).strip().lower() for profile in raw_profiles if str(profile).strip())
        )
        if not profiles:
            raise ValueError(f"MCP server '{name}' must define at least one profile.")

        auth = str(raw_server.get("auth") or DEFAULT_SERVERS.get(name, {}).get("auth") or "bearer").strip().lower()
        if auth not in {"bearer", "oauth"}:
            raise ValueError(f"MCP server '{name}' must use bearer or oauth authentication.")

        legacy_token_env = str(raw_server.get("token_env") or "").strip()
        token = secrets.get(name, "")
        if not token and legacy_token_env:
            token = str(env.get(legacy_token_env, "")).strip()

        default_url = DEFAULT_SERVERS.get(name, {}).get("url", "")
        servers[name] = MCPServerConfig(
            name=name,
            url=_validate_server_url(raw_server.get("url") or default_url),
            enabled=bool(raw_server.get("enabled", False)),
            profiles=profiles,
            token=token,
            auth=auth,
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
                "profiles": list(server.profiles),
                "auth": server.auth,
                "token_configured": bool(server.token),
                "ready": server.configured,
            }
            for name, server in servers.items()
        },
    }

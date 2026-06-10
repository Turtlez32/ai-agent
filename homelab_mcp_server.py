import argparse
import json
import os
import shlex
import subprocess
import socket
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

from mcp.server.fastmcp import FastMCP
from daily_reflection_tool import save_daily_reflection


DEFAULT_CONFIG_PATH = Path(__file__).with_name("homelab_config.json")
EXAMPLE_CONFIG_PATH = Path(__file__).with_name("homelab_config.example.json")
REQUEST_TIMEOUT_SECONDS = 10


mcp = FastMCP("Homelab Tools", json_response=True)


def success_response(summary: str, data: Any) -> dict[str, Any]:
    return {
        "ok": True,
        "summary": summary,
        "data": data,
        "error": None,
    }


def error_response(summary: str, error_type: str, message: str, data: Any = None) -> dict[str, Any]:
    return {
        "ok": False,
        "summary": summary,
        "data": data,
        "error": {
            "type": error_type,
            "message": message,
        },
    }


def load_config() -> dict[str, Any]:
    config_path = Path(os.environ.get("HOMELAB_CONFIG", str(DEFAULT_CONFIG_PATH)))
    if not config_path.exists():
        return {"checks": {}, "notes": {}}

    with config_path.open("r", encoding="utf-8") as handle:
        data = json.load(handle)

    data.setdefault("checks", {})
    data.setdefault("notes", {})
    return data


def normalize_check_name(name: str) -> str:
    return name.strip().lower()


def list_checks() -> dict[str, Any]:
    return load_config().get("checks", {})


def resolve_check(name: str) -> tuple[str, dict[str, Any]]:
    checks = list_checks()
    key = normalize_check_name(name)
    if key not in checks:
        available = ", ".join(sorted(checks)) or "none configured"
        raise ValueError(f"Unknown homelab check '{name}'. Available checks: {available}.")
    return key, checks[key]


def summarize_http_body(body: Any) -> str:
    if isinstance(body, dict):
        device = body.get("device")
        battery = body.get("batteryCapacity")
        runtime = body.get("upsRuntimeRemaining")
        output_load = body.get("outputLoad")
        timestamp = body.get("timestamp")

        if device and battery is not None and runtime is not None:
            extra = []
            if output_load is not None:
                extra.append(f"load {output_load}%")
            if timestamp:
                extra.append(f"timestamp {timestamp}")
            suffix = f" ({', '.join(extra)})" if extra else ""
            return f"{device} battery is {battery}% with {runtime} minutes remaining{suffix}."

        if device:
            return f"Received status payload for {device}."

    if isinstance(body, list):
        return f"Received a list with {len(body)} item(s)."

    return "Received an HTTP response."


def summarize_command_result(name: str, result: dict[str, Any]) -> str:
    exit_code = result.get("exit_code")
    stdout = result.get("stdout", "")
    stderr = result.get("stderr", "")

    if exit_code == 0:
        if name == "k3s_nodes":
            summary = summarize_k3s_nodes(stdout)
            if summary:
                return summary
        first_line = stdout.splitlines()[0] if stdout else "command completed with no stdout"
        return f"Check '{name}' succeeded. First line: {first_line}"

    detail = stderr or stdout or "no output"
    first_line = detail.splitlines()[0]
    return f"Check '{name}' failed with exit code {exit_code}. First line: {first_line}"


def summarize_k3s_nodes(stdout: str) -> str:
    lines = [line for line in stdout.splitlines() if line.strip()]
    if len(lines) < 2:
        return ""

    header = lines[0].split()
    rows = [line.split() for line in lines[1:]]
    if len(header) < 3:
        return ""

    total_nodes = 0
    ready_nodes = 0
    control_plane_nodes = 0
    worker_nodes = 0
    versions: set[str] = set()
    non_ready: list[str] = []

    for row in rows:
        if len(row) < 5:
            continue
        total_nodes += 1
        name = row[0]
        status = row[1]
        roles = row[2]
        version = row[4]

        if status == "Ready":
            ready_nodes += 1
        else:
            non_ready.append(f"{name} ({status})")

        if "control-plane" in roles or "master" in roles or "etcd" in roles:
            control_plane_nodes += 1
        else:
            worker_nodes += 1

        versions.add(version)

    if total_nodes == 0:
        return ""

    version_text = ", ".join(sorted(versions))
    if ready_nodes == total_nodes:
        readiness = f"All {total_nodes} nodes are Ready."
    else:
        readiness = (
            f"{ready_nodes} of {total_nodes} nodes are Ready; "
            f"not ready: {', '.join(non_ready)}."
        )

    role_text = (
        f"{control_plane_nodes} control-plane node(s) and "
        f"{worker_nodes} worker node(s)"
    )
    return f"{readiness} Cluster has {role_text}. Kubernetes version: {version_text}."


def run_command_check(name: str, check: dict[str, Any]) -> dict[str, Any]:
    command = check.get("command")
    if not isinstance(command, list) or not command:
        raise ValueError(f"Check '{name}' has an invalid command list.")

    cwd = check.get("cwd")
    timeout = int(check.get("timeout_seconds", REQUEST_TIMEOUT_SECONDS))

    try:
        completed = subprocess.run(
            command,
            cwd=cwd,
            capture_output=True,
            text=True,
            timeout=timeout,
            check=False,
        )
    except subprocess.TimeoutExpired as exc:
        return error_response(
            summary=f"Check '{name}' timed out after {timeout} seconds.",
            error_type="timeout",
            message=str(exc),
            data={
                "name": name,
                "type": "command",
                "command": shlex.join(command),
                "timeout_seconds": timeout,
            },
        )
    except OSError as exc:
        return error_response(
            summary=f"Check '{name}' could not start the command.",
            error_type="os_error",
            message=str(exc),
            data={
                "name": name,
                "type": "command",
                "command": shlex.join(command),
            },
        )

    result = {
        "name": name,
        "type": "command",
        "command": shlex.join(command),
        "exit_code": completed.returncode,
        "stdout": completed.stdout.strip(),
        "stderr": completed.stderr.strip(),
    }

    summary = summarize_command_result(name, result)
    if completed.returncode == 0:
        return success_response(summary=summary, data=result)
    return error_response(
        summary=summary,
        error_type="command_failed",
        message=result["stderr"] or result["stdout"] or f"Exit code {completed.returncode}",
        data=result,
    )


def run_http_check(name: str, check: dict[str, Any]) -> dict[str, Any]:
    url = check.get("url")
    if not isinstance(url, str) or not url:
        raise ValueError(f"Check '{name}' has an invalid URL.")

    method = str(check.get("method", "GET")).upper()
    headers = check.get("headers") or {}
    timeout = int(check.get("timeout_seconds", REQUEST_TIMEOUT_SECONDS))

    request = urllib.request.Request(url=url, method=method, headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            body = response.read().decode("utf-8", errors="replace")
            content_type = response.headers.get("Content-Type", "")
            parsed_body: Any = body
            if "application/json" in content_type:
                try:
                    parsed_body = json.loads(body)
                except json.JSONDecodeError:
                    parsed_body = body

            result = {
                "name": name,
                "type": "http",
                "url": url,
                "status": response.status,
                "content_type": content_type,
                "body": parsed_body,
            }
            return success_response(summary=summarize_http_body(parsed_body), data=result)
    except urllib.error.HTTPError as exc:
        error_body = exc.read().decode("utf-8", errors="replace")
        return error_response(
            summary=f"HTTP check '{name}' returned status {exc.code}.",
            error_type="http_error",
            message=error_body or str(exc),
            data={
                "name": name,
                "type": "http",
                "url": url,
                "status": exc.code,
            },
        )
    except urllib.error.URLError as exc:
        return error_response(
            summary=f"HTTP check '{name}' could not reach {url}.",
            error_type="network_error",
            message=str(exc.reason),
            data={
                "name": name,
                "type": "http",
                "url": url,
            },
        )
    except socket.timeout as exc:
        return error_response(
            summary=f"HTTP check '{name}' timed out after {timeout} seconds.",
            error_type="timeout",
            message=str(exc),
            data={
                "name": name,
                "type": "http",
                "url": url,
                "timeout_seconds": timeout,
            },
        )


@mcp.tool()
def list_homelab_checks() -> dict[str, Any]:
    """List the configured homelab checks that the model is allowed to run."""
    checks = list_checks()
    items = []
    for name, check in sorted(checks.items()):
        items.append(
            {
                "name": name,
                "kind": str(check.get("type", "unknown")),
                "description": str(check.get("description", "")),
            }
        )

    names = ", ".join(item["name"] for item in items) if items else "none configured"
    return success_response(
        summary=f"{len(items)} homelab check(s) available: {names}.",
        data={"checks": items},
    )


@mcp.tool()
def run_homelab_check(name: str) -> dict[str, Any]:
    """Run one allowlisted homelab check by name."""
    resolved_name, check = resolve_check(name)
    check_type = check.get("type")

    if check_type == "command":
        return run_command_check(resolved_name, check)
    if check_type == "http":
        return run_http_check(resolved_name, check)

    raise ValueError(
        f"Check '{resolved_name}' has unsupported type '{check_type}'. Use 'command' or 'http'."
    )


@mcp.tool()
def ping_homelab() -> dict[str, Any]:
    """Return a tiny structured success payload for MCP connectivity testing."""
    return success_response(
        summary="Homelab MCP server is reachable.",
        data={"server": "Homelab Tools", "status": "ok"},
    )


@mcp.tool()
def get_homelab_note(name: str) -> dict[str, Any]:
    """Read a short note from the homelab config, such as host aliases or maintenance notes."""
    notes = load_config().get("notes", {})
    key = normalize_check_name(name)
    if key not in notes:
        available = ", ".join(sorted(notes)) or "none configured"
        raise ValueError(f"Unknown homelab note '{name}'. Available notes: {available}.")
    content = str(notes[key])
    return success_response(
        summary=f"Loaded homelab note '{key}'.",
        data={"name": key, "content": content},
    )


@mcp.tool()
def get_homelab_config_path() -> dict[str, Any]:
    """Return the active homelab config path."""
    path = str(Path(os.environ.get("HOMELAB_CONFIG", str(DEFAULT_CONFIG_PATH))).resolve())
    return success_response(
        summary="Loaded active homelab config path.",
        data={"path": path},
    )


@mcp.tool()
def save_daily_reflection_entry(journal_json: str) -> dict[str, Any]:
    """Save a completed daily reflection JSON object to the configured n8n webhook."""
    return save_daily_reflection(journal_json)


@mcp.resource("homelab://checks")
def homelab_checks_resource() -> str:
    """Expose configured checks as a resource for clients that browse resources."""
    return json.dumps(list_homelab_checks(), indent=2)


@mcp.resource("homelab://notes")
def homelab_notes_resource() -> str:
    """Expose configured notes as a resource for clients that browse resources."""
    return json.dumps(load_config().get("notes", {}), indent=2)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Run the homelab MCP server.")
    parser.add_argument(
        "--transport",
        choices=["stdio", "streamable-http", "sse"],
        default="stdio",
        help="Transport used by the MCP server.",
    )
    parser.add_argument("--host", default="127.0.0.1", help="Host for HTTP-based transports.")
    parser.add_argument("--port", type=int, default=8000, help="Port for HTTP-based transports.")
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    if args.transport == "stdio":
        mcp.run(transport="stdio")
        return

    mcp.run(transport=args.transport, host=args.host, port=args.port)


if __name__ == "__main__":
    main()

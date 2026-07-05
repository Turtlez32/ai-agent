import argparse
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any
from urllib.parse import parse_qs, urlparse

from mcp_config import get_mcp_status
from remote_mcp_adapter import REMOTE_MCP_ADAPTER

from homelab_agent import (
    DEFAULT_BASE_URL,
    DEFAULT_MAX_ITERATIONS,
    DEFAULT_MODEL,
    DEFAULT_PROFILE,
    execute_named_tool,
    fetch_models,
    list_tools_for_profile,
    normalize_conversation_messages,
    normalize_profile,
    normalize_base_url,
    run_agent_with_trace,
)


SERVER_NAME = "homelab-api"


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Local HTTP API for the homelab agent.")
    parser.add_argument("--host", default="127.0.0.1", help="Bind host.")
    parser.add_argument("--port", type=int, default=8765, help="Bind port.")
    return parser.parse_args()


class HomelabAPIHandler(BaseHTTPRequestHandler):
    server_version = "HomelabAPI/1.0"

    def do_OPTIONS(self) -> None:
        self.send_response(204)
        self._send_common_headers()
        self.end_headers()

    def do_GET(self) -> None:
        parsed = urlparse(self.path)

        if parsed.path == "/health":
            self._write_json(
                200,
                {
                    "ok": True,
                    "service": SERVER_NAME,
                    "status": "ok",
                    "mcp": get_mcp_status(),
                },
            )
            return

        if parsed.path == "/tools":
            query = parse_qs(parsed.query)
            profile = normalize_profile((query.get("profile") or [DEFAULT_PROFILE])[0])
            tools = []
            for tool in list_tools_for_profile(profile):
                function = tool["function"]
                tools.append(
                    {
                        "name": function["name"],
                        "description": function["description"],
                        "parameters": function["parameters"],
                    }
                )
            self._write_json(200, {"ok": True, "profile": profile, "tools": tools})
            return

        if parsed.path == "/mcp/status":
            query = parse_qs(parsed.query)
            force = (query.get("refresh") or ["0"])[0].lower() in {"1", "true", "yes"}
            self._write_json(
                200,
                {
                    "ok": True,
                    "configured": get_mcp_status(),
                    "discovery": REMOTE_MCP_ADAPTER.status(force=force),
                },
            )
            return

        self._write_json(404, {"ok": False, "error": {"message": "Not found"}})

    def do_POST(self) -> None:
        if self.path == "/test-connection":
            self._handle_test_connection()
            return

        if self.path == "/tools/run":
            self._handle_tool_run()
            return

        if self.path == "/chat/stream":
            self._handle_chat_stream()
            return

        if self.path != "/chat":
            self._write_json(404, {"ok": False, "error": {"message": "Not found"}})
            return

        try:
            payload = self._read_json_body()
        except ValueError as exc:
            self._write_json(400, {"ok": False, "error": {"message": str(exc)}})
            return

        prompt = str(payload.get("prompt", "")).strip()
        if not prompt:
            self._write_json(
                400,
                {
                    "ok": False,
                    "error": {"message": "Request body must include a non-empty 'prompt' string."},
                },
            )
            return

        model = str(payload.get("model") or DEFAULT_MODEL)
        base_url = str(payload.get("base_url") or DEFAULT_BASE_URL)
        max_iterations = int(payload.get("max_iterations") or DEFAULT_MAX_ITERATIONS)
        profile = normalize_profile(payload.get("profile") or DEFAULT_PROFILE)
        think = bool(payload.get("think", False))
        api_key = str(payload.get("api_key") or "").strip() or None
        system_message = str(payload.get("system_prompt") or "").strip() or None
        conversation_messages = normalize_conversation_messages(payload.get("messages"))

        try:
            result = run_agent_with_trace(
                user_message=prompt,
                model=model,
                base_url=base_url,
                max_iterations=max_iterations,
                profile=profile,
                think=think,
                api_key=api_key,
                system_message=system_message,
                conversation_messages=conversation_messages,
            )
        except Exception as exc:
            self._write_json(
                500,
                {
                    "ok": False,
                    "error": {
                        "type": type(exc).__name__,
                        "message": str(exc),
                    },
                },
            )
            return

        result["service"] = SERVER_NAME
        result["normalized_base_url"] = normalize_base_url(base_url)
        self._write_json(200, result)

    def _handle_chat_stream(self) -> None:
        try:
            payload = self._read_json_body()
        except ValueError as exc:
            self._write_sse_error(400, str(exc))
            return

        prompt = str(payload.get("prompt", "")).strip()
        if not prompt:
            self._write_sse_error(400, "Request body must include a non-empty 'prompt' string.")
            return

        model = str(payload.get("model") or DEFAULT_MODEL)
        base_url = str(payload.get("base_url") or DEFAULT_BASE_URL)
        max_iterations = int(payload.get("max_iterations") or DEFAULT_MAX_ITERATIONS)
        profile = normalize_profile(payload.get("profile") or DEFAULT_PROFILE)
        think = bool(payload.get("think", False))
        api_key = str(payload.get("api_key") or "").strip() or None
        system_message = str(payload.get("system_prompt") or "").strip() or None
        conversation_messages = normalize_conversation_messages(payload.get("messages"))

        self.send_response(200)
        self._send_sse_headers()
        self.end_headers()
        self.close_connection = True

        def send_event(event_name: str, data: dict[str, Any]) -> None:
            self.wfile.write(f"event: {event_name}\n".encode("utf-8"))
            self.wfile.write(f"data: {json.dumps(data)}\n\n".encode("utf-8"))
            self.wfile.flush()

        try:
            send_event(
                "status",
                {
                    "ok": True,
                    "service": SERVER_NAME,
                    "status": "started",
                    "normalized_base_url": normalize_base_url(base_url),
                },
            )

            result = run_agent_with_trace(
                user_message=prompt,
                model=model,
                base_url=base_url,
                max_iterations=max_iterations,
                profile=profile,
                think=think,
                api_key=api_key,
                system_message=system_message,
                conversation_messages=conversation_messages,
                on_content_delta=lambda delta: send_event("content.delta", {"delta": delta}),
                on_progress_event=lambda event: send_event("model.progress", event),
                on_tool_event=lambda event: send_event("tool.event", event),
            )
            result["service"] = SERVER_NAME
            result["normalized_base_url"] = normalize_base_url(base_url)
            send_event("done", result)
        except (BrokenPipeError, ConnectionResetError):
            return
        except Exception as exc:
            try:
                send_event(
                    "error",
                    {
                        "ok": False,
                        "error": {
                            "type": type(exc).__name__,
                            "message": str(exc),
                        },
                    },
                )
            except (BrokenPipeError, ConnectionResetError):
                return

    def _handle_test_connection(self) -> None:
        try:
            payload = self._read_json_body()
        except ValueError as exc:
            self._write_json(400, {"ok": False, "error": {"message": str(exc)}})
            return

        base_url = str(payload.get("base_url") or DEFAULT_BASE_URL).strip()
        api_key = str(payload.get("api_key") or "").strip() or None

        try:
            models_response = fetch_models(base_url=base_url, api_key=api_key)
        except Exception as exc:
            self._write_json(
                200,
                {
                    "ok": False,
                    "normalized_base_url": normalize_base_url(base_url),
                    "error": {
                        "type": type(exc).__name__,
                        "message": str(exc),
                    },
                },
            )
            return

        self._write_json(
            200,
            {
                "ok": True,
                "normalized_base_url": normalize_base_url(base_url),
                "models_count": len(models_response.get("data", [])),
                "models_response": models_response,
            },
        )

    def _handle_tool_run(self) -> None:
        try:
            payload = self._read_json_body()
        except ValueError as exc:
            self._write_json(400, {"ok": False, "error": {"message": str(exc)}})
            return

        tool_name = str(payload.get("tool_name") or "").strip()
        if not tool_name:
            self._write_json(
                400,
                {"ok": False, "error": {"message": "Request body must include a non-empty 'tool_name' string."}},
            )
            return

        raw_arguments = payload.get("arguments", {})
        if raw_arguments is None:
            raw_arguments = {}
        if not isinstance(raw_arguments, (dict, str)):
            self._write_json(
                400,
                {"ok": False, "error": {"message": "Request body 'arguments' must be an object or JSON string."}},
            )
            return

        profile = normalize_profile(payload.get("profile") or DEFAULT_PROFILE)
        executed_tool_name, result = execute_named_tool(tool_name, raw_arguments, profile=profile)
        summary = str(result.get("summary") or f"Tool '{executed_tool_name}' completed.").strip()
        tool_event = {
            "tool_name": executed_tool_name,
            "display_name": executed_tool_name.replace("_", " ").upper(),
            "result": result,
            "summary": summary,
            "ok": bool(result.get("ok")),
        }
        self._write_json(
            200 if result.get("ok") else 400,
            {
                "ok": bool(result.get("ok")),
                "profile": profile,
                "tool_name": executed_tool_name,
                "summary": summary,
                "result": result,
                "tool_event": tool_event,
            },
        )

    def _read_json_body(self) -> dict[str, Any]:
        content_length = self.headers.get("Content-Length")
        if not content_length:
            raise ValueError("Missing request body.")

        try:
            body_length = int(content_length)
        except ValueError as exc:
            raise ValueError("Invalid Content-Length header.") from exc

        raw_body = self.rfile.read(body_length)
        try:
            payload = json.loads(raw_body.decode("utf-8"))
        except json.JSONDecodeError as exc:
            raise ValueError("Request body must be valid JSON.") from exc

        if not isinstance(payload, dict):
            raise ValueError("Request body must be a JSON object.")

        return payload

    def _send_common_headers(self) -> None:
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")

    def _send_sse_headers(self) -> None:
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "close")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")

    def _write_json(self, status_code: int, payload: dict[str, Any]) -> None:
        body = json.dumps(payload, indent=2).encode("utf-8")
        self.send_response(status_code)
        self._send_common_headers()
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _write_sse_error(self, status_code: int, message: str) -> None:
        body = json.dumps(
            {
                "ok": False,
                "error": {"message": message},
            }
        ).encode("utf-8")
        self.send_response(status_code)
        self._send_common_headers()
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, format: str, *args: Any) -> None:
        return


def main() -> None:
    args = parse_args()
    server = ThreadingHTTPServer((args.host, args.port), HomelabAPIHandler)
    print(f"{SERVER_NAME} listening on http://{args.host}:{args.port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()

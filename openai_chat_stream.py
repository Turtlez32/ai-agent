from __future__ import annotations

import json
import urllib.error
import urllib.request
from typing import Any, Callable, Iterable


SSEEventCallback = Callable[[str, Any], None]
STREAM_REQUEST_TIMEOUT_SECONDS = 90


def _empty_choice(index: int) -> dict[str, Any]:
    return {
        "index": index,
        "message": {
            "role": "assistant",
            "content": "",
        },
        "finish_reason": None,
    }


def _merge_tool_call(target: dict[str, Any], delta: dict[str, Any]) -> None:
    if "id" in delta and delta["id"]:
        target["id"] = delta["id"]
    if "type" in delta and delta["type"]:
        target["type"] = delta["type"]

    function_delta = delta.get("function")
    if not isinstance(function_delta, dict):
        return

    function_target = target.setdefault("function", {})
    if "name" in function_delta and function_delta["name"]:
        function_target["name"] = function_delta["name"]
    if "arguments" in function_delta and function_delta["arguments"] is not None:
        existing_arguments = function_target.get("arguments", "")
        function_target["arguments"] = existing_arguments + str(function_delta["arguments"])


def _merge_choice_delta(target: dict[str, Any], choice: dict[str, Any]) -> None:
    if "finish_reason" in choice and choice["finish_reason"] is not None:
        target["finish_reason"] = choice["finish_reason"]

    delta = choice.get("delta") or {}
    message = target["message"]

    role = delta.get("role")
    if role:
        message["role"] = role

    content = delta.get("content")
    if content:
        message["content"] = (message.get("content") or "") + str(content)

    reasoning = delta.get("reasoning")
    if reasoning:
        message["reasoning"] = (message.get("reasoning") or "") + str(reasoning)

    tool_calls_delta = delta.get("tool_calls") or []
    if tool_calls_delta:
        tool_calls = message.setdefault("tool_calls", [])
        for partial_tool_call in tool_calls_delta:
            tool_index = int(partial_tool_call.get("index", len(tool_calls)))
            while len(tool_calls) <= tool_index:
                tool_calls.append({})
            _merge_tool_call(tool_calls[tool_index], partial_tool_call)

    full_message = choice.get("message")
    if isinstance(full_message, dict):
        if full_message.get("role"):
            message["role"] = full_message["role"]
        if full_message.get("content"):
            message["content"] = str(full_message["content"])
        if full_message.get("reasoning"):
            message["reasoning"] = str(full_message["reasoning"])
        if full_message.get("tool_calls"):
            message["tool_calls"] = full_message["tool_calls"]


def _finalize_response(accumulator: dict[str, Any]) -> dict[str, Any]:
    choices = []
    for index in sorted(accumulator["choices"]):
        choice = accumulator["choices"][index]
        message = dict(choice["message"])
        tool_calls = message.get("tool_calls") or []
        if tool_calls:
            for tool_call in tool_calls:
                function = tool_call.get("function")
                if isinstance(function, dict) and "arguments" in function:
                    function["arguments"] = function.get("arguments", "")
        else:
            message.pop("tool_calls", None)
        choices.append(
            {
                "index": index,
                "message": message,
                "finish_reason": choice.get("finish_reason"),
            }
        )

    return {
        "id": accumulator.get("id"),
        "object": accumulator.get("object", "chat.completion"),
        "created": accumulator.get("created"),
        "model": accumulator.get("model"),
        "choices": choices,
        "usage": accumulator.get("usage"),
    }


def parse_chat_completions_sse(
    lines: Iterable[bytes],
    on_event: SSEEventCallback | None = None,
) -> dict[str, Any]:
    accumulator: dict[str, Any] = {
        "id": None,
        "object": "chat.completion",
        "created": None,
        "model": None,
        "choices": {},
        "usage": None,
    }
    current_event = "message"
    current_data_lines: list[str] = []
    saw_done = False

    def emit_event() -> None:
        nonlocal current_event, current_data_lines, saw_done
        if not current_data_lines:
            current_event = "message"
            return

        raw_data = "\n".join(current_data_lines)
        current_data_lines = []

        if raw_data == "[DONE]":
            saw_done = True
            current_event = "message"
            return

        payload = json.loads(raw_data)
        if on_event:
            on_event(current_event, payload)

        if current_event == "hermes.tool.progress":
            current_event = "message"
            return

        if isinstance(payload, dict):
            accumulator["id"] = payload.get("id") or accumulator["id"]
            accumulator["object"] = payload.get("object") or accumulator["object"]
            accumulator["created"] = payload.get("created") or accumulator["created"]
            accumulator["model"] = payload.get("model") or accumulator["model"]
            if payload.get("usage") is not None:
                accumulator["usage"] = payload["usage"]

        for choice in payload.get("choices") or []:
            index = int(choice.get("index", 0))
            target = accumulator["choices"].setdefault(index, _empty_choice(index))
            _merge_choice_delta(target, choice)

        current_event = "message"

    for raw_line in lines:
        line = raw_line.decode("utf-8")
        stripped = line.rstrip("\r\n")

        if not stripped:
            emit_event()
            if saw_done:
                break
            continue

        if stripped.startswith(":"):
            continue

        if stripped.startswith("event:"):
            current_event = stripped.partition(":")[2].strip() or "message"
            continue

        if stripped.startswith("data:"):
            current_data_lines.append(stripped.partition(":")[2].lstrip())

    if current_data_lines and not saw_done:
        emit_event()

    return _finalize_response(accumulator)


def stream_chat_completion(
    url: str,
    payload: dict[str, Any],
    api_key: str | None = None,
    on_event: SSEEventCallback | None = None,
) -> dict[str, Any]:
    headers = {
        "Content-Type": "application/json",
        "Accept": "text/event-stream",
    }
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"

    request = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers=headers,
    )
    try:
        with urllib.request.urlopen(request, timeout=STREAM_REQUEST_TIMEOUT_SECONDS) as response:
            return parse_chat_completions_sse(response, on_event=on_event)
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace").strip()
        detail = body[:1_500] if body else str(exc.reason)
        raise RuntimeError(f"Model provider returned HTTP {exc.code}: {detail}") from exc

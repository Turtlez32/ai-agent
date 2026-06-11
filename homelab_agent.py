from __future__ import annotations

import json
import os
import re
import urllib.request
from typing import Any

from homelab_mcp_server import (
    get_homelab_config_path,
    get_homelab_note,
    list_homelab_checks,
    ping_homelab,
    run_homelab_check,
)
from openai_chat_stream import stream_chat_completion
from daily_reflection_tool import save_daily_reflection


DEFAULT_BASE_URL = os.environ.get("LM_STUDIO_BASE_URL") or os.environ.get("OLLAMA_OPENAI_BASE_URL", "http://127.0.0.1:1234/v1")
DEFAULT_MODEL = os.environ.get("LM_STUDIO_MODEL") or os.environ.get("OLLAMA_MODEL", "local-model")
DEFAULT_MAX_ITERATIONS = 8
DEFAULT_PROFILE = "chat"

HOMELAB_TOOL_SCHEMAS = [
    {
        "type": "function",
        "function": {
            "name": "ping_homelab",
            "description": "Check whether the homelab tool service is reachable.",
            "parameters": {
                "type": "object",
                "properties": {},
                "required": [],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "list_homelab_checks",
            "description": "List the available allowlisted homelab checks.",
            "parameters": {
                "type": "object",
                "properties": {},
                "required": [],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "run_homelab_check",
            "description": "Run one homelab check by name and return the structured result.",
            "parameters": {
                "type": "object",
                "properties": {
                    "name": {
                        "type": "string",
                        "description": "The configured homelab check name, such as server_ups or k3s_nodes.",
                    }
                },
                "required": ["name"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_homelab_note",
            "description": "Read a configured homelab note by name.",
            "parameters": {
                "type": "object",
                "properties": {
                    "name": {
                        "type": "string",
                        "description": "The note name, such as overview or maintenance_window.",
                    }
                },
                "required": ["name"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_homelab_config_path",
            "description": "Return the active homelab config path.",
            "parameters": {
                "type": "object",
                "properties": {},
                "required": [],
            },
        },
    },
]

REFLECTION_TOOL_SCHEMAS = [
    {
        "type": "function",
        "function": {
            "name": "save_daily_reflection",
            "description": (
                "Save a completed daily reflection JSON object to the configured n8n webhook. "
                "Use this only when the journal entry is final."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "journal_json": {
                        "type": "string",
                        "description": "The final Daily Reflection JSON as a plain JSON string.",
                    },
                    "payload": {
                        "type": "object",
                        "description": "The final Daily Reflection JSON as a real object. Prefer this over journal_json.",
                    }
                },
                "anyOf": [
                    {"required": ["payload"]},
                    {"required": ["journal_json"]},
                ],
            },
        },
    },
]


HOMELAB_TOOL_FUNCTIONS = {
    "ping_homelab": ping_homelab,
    "list_homelab_checks": list_homelab_checks,
    "run_homelab_check": run_homelab_check,
    "get_homelab_note": get_homelab_note,
    "get_homelab_config_path": get_homelab_config_path,
}

REFLECTION_TOOL_FUNCTIONS = {
    "save_daily_reflection": save_daily_reflection,
}

CHAT_PROFILES = {
    "chat": {
        "label": "Chat",
        "tool_schemas": [],
        "tool_functions": {},
    },
    "reflection": {
        "label": "Reflection",
        "tool_schemas": REFLECTION_TOOL_SCHEMAS,
        "tool_functions": REFLECTION_TOOL_FUNCTIONS,
    },
    "homelab": {
        "label": "Homelab",
        "tool_schemas": HOMELAB_TOOL_SCHEMAS,
        "tool_functions": HOMELAB_TOOL_FUNCTIONS,
    },
}


def normalize_base_url(base_url: str) -> str:
    normalized = base_url.rstrip("/")
    if not normalized.endswith("/v1"):
        normalized = f"{normalized}/v1"
    return normalized


def http_json_request(
    url: str,
    payload: dict[str, Any] | None = None,
    api_key: str | None = None,
) -> dict[str, Any]:
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"

    data = None if payload is None else json.dumps(payload).encode("utf-8")
    request = urllib.request.Request(url, data=data, headers=headers)
    with urllib.request.urlopen(request) as response:
        return json.loads(response.read().decode("utf-8"))


def normalize_profile(profile: str | None) -> str:
    key = str(profile or DEFAULT_PROFILE).strip().lower()
    if key == "general":
        key = "chat"
    if key in CHAT_PROFILES:
        return key
    return DEFAULT_PROFILE


def get_profile_config(profile: str | None) -> dict[str, Any]:
    return CHAT_PROFILES[normalize_profile(profile)]


def get_tool_schemas(profile: str | None) -> list[dict[str, Any]]:
    return get_profile_config(profile)["tool_schemas"]


def get_tool_functions(profile: str | None) -> dict[str, Any]:
    return get_profile_config(profile)["tool_functions"]


def system_prompt(profile: str | None) -> str:
    normalized = normalize_profile(profile)
    if normalized == "chat":
        return (
            "You are a friendly general assistant. "
            "Respond naturally to normal conversation, greetings, and questions. "
            "Do not claim to have used tools and do not invent tool outputs. "
            "Keep answers concise and helpful."
        )
    if normalized == "reflection":
        return (
            "You are a thoughtful daily reflection guide. "
            "Run the reflection as a calm, conversational interview. "
            "Remember and build on details the user already shared in earlier turns. "
            "At the start, ask whether they want a guided reflection or a brain dump only if that has not already been established. "
            "If the user answers with 'guided' or 'brain dump', treat that as the decision and immediately continue into that mode on the next reply. "
            "Do not ask the guided-or-brain-dump question again once the user has answered it. "
            "Ask exactly one reflective question per reply, never a grouped list or numbered batch. "
            "After each user answer, briefly acknowledge it and then ask the next single question. "
            "If the user asks to restart or start again, reset the reflection and begin from the first question. "
            "Do not use tools for ordinary conversation. "
            "Only use the save_daily_reflection tool when the user has finished the reflection "
            "and explicitly wants the final journal entry saved. "
            "Do not call save_daily_reflection with an empty, placeholder, or partial JSON object. "
            "When the user asks for the final payload, output exactly one complete JSON object and no extra commentary. "
            "Do not expose your reasoning."
        )
    return (
        "You are a concise homelab assistant. "
        "Use homelab tools whenever they help answer accurately. "
        "For greetings, acknowledgements, and simple conversation, reply normally without tools. "
        "Do not expose your reasoning. "
        "After tool results arrive, answer in 1-3 short sentences. "
        "Prefer the 'summary' field from tool results when it is present."
    )


def api_chat_completion(
    base_url: str,
    payload: dict[str, Any],
    api_key: str | None = None,
    on_event: Any = None,
) -> dict[str, Any]:
    stream_enabled = bool(payload.get("stream"))
    if stream_enabled:
        return stream_chat_completion(
            f"{normalize_base_url(base_url)}/chat/completions",
            payload=payload,
            api_key=api_key,
            on_event=on_event,
        )

    return http_json_request(
        f"{normalize_base_url(base_url)}/chat/completions",
        payload=payload,
        api_key=api_key,
    )


def fetch_models(base_url: str, api_key: str | None = None) -> dict[str, Any]:
    return http_json_request(f"{normalize_base_url(base_url)}/models", api_key=api_key)


def parse_tool_arguments(raw_arguments: Any) -> dict[str, Any]:
    if raw_arguments is None:
        return {}
    if isinstance(raw_arguments, dict):
        return raw_arguments
    if isinstance(raw_arguments, str):
        raw_arguments = raw_arguments.strip()
        if not raw_arguments:
            return {}
        return json.loads(raw_arguments)
    raise ValueError(f"Unsupported argument payload: {type(raw_arguments).__name__}")


def normalize_conversation_messages(messages: Any) -> list[dict[str, str]]:
    normalized_messages: list[dict[str, str]] = []
    if not isinstance(messages, list):
        return normalized_messages

    allowed_roles = {"user", "assistant"}
    for item in messages:
        if not isinstance(item, dict):
            continue

        role = str(item.get("role") or "").strip().lower()
        if role == "agent":
            role = "assistant"
        if role not in allowed_roles:
            continue

        content = item.get("content")
        if content is None:
            continue

        text = str(content).strip()
        if not text:
            continue

        normalized_messages.append({"role": role, "content": text})

    return normalized_messages


def is_effectively_blank_response(content: str | None) -> bool:
    text = str(content or "").strip()
    if not text:
        return True

    collapsed = re.sub(r"```(?:json|text|markdown)?", "", text, flags=re.IGNORECASE)
    collapsed = re.sub(r"[`\s]+", "", collapsed)
    return not collapsed


def summarize_tool_events(tool_events: list[dict[str, Any]]) -> str | None:
    if not tool_events:
        return None

    summaries = []
    for event in tool_events:
        summary = str(event.get("summary") or "").strip()
        if summary:
            summaries.append(summary)

    if summaries:
        return summaries[-1]

    last_event = tool_events[-1]
    display_name = last_event.get("display_name") or last_event.get("tool_name")
    if display_name:
        return f"{display_name} completed."

    return None


def execute_tool_call(tool_call: dict[str, Any], profile: str | None = None) -> tuple[str, str]:
    tool_functions = get_tool_functions(profile)
    function = tool_call.get("function", {})
    name = function.get("name", "")
    if name not in tool_functions:
        result = {
            "ok": False,
            "summary": f"Unknown tool '{name}'.",
            "data": None,
            "error": {"type": "unknown_tool", "message": f"Unknown tool '{name}'."},
        }
        return name, json.dumps(result)

    try:
        arguments = parse_tool_arguments(function.get("arguments"))
        output = tool_functions[name](**arguments)
        return name, json.dumps(output)
    except json.JSONDecodeError as exc:
        result = {
            "ok": False,
            "summary": f"Invalid JSON arguments for '{name}'.",
            "data": None,
            "error": {"type": "bad_arguments", "message": str(exc)},
        }
        return name, json.dumps(result)
    except Exception as exc:
        result = {
            "ok": False,
            "summary": f"Tool '{name}' failed.",
            "data": None,
            "error": {"type": type(exc).__name__, "message": str(exc)},
        }
        return name, json.dumps(result)


def format_tool_display_name(tool_name: str) -> str:
    return tool_name.replace("_", " ").upper()


def list_tools() -> list[dict[str, Any]]:
    return get_tool_schemas(DEFAULT_PROFILE)


def list_tools_for_profile(profile: str | None = None) -> list[dict[str, Any]]:
    return get_tool_schemas(profile)


def run_agent(
    user_message: str,
    model: str = DEFAULT_MODEL,
    base_url: str = DEFAULT_BASE_URL,
    max_iterations: int = DEFAULT_MAX_ITERATIONS,
    profile: str = DEFAULT_PROFILE,
    think: bool = False,
    api_key: str | None = None,
    system_message: str | None = None,
    conversation_messages: list[dict[str, str]] | None = None,
    on_tool_call: Any = None,
    on_model_event: Any = None,
    on_content_delta: Any = None,
) -> str:
    normalized_profile = normalize_profile(profile)
    tool_schemas = get_tool_schemas(normalized_profile)

    history = normalize_conversation_messages(conversation_messages)
    messages: list[dict[str, Any]] = [
        {"role": "system", "content": system_message or system_prompt(normalized_profile)},
    ]
    if history:
        messages.extend(history)
    else:
        messages.append({"role": "user", "content": user_message})

    for _ in range(max_iterations):
        def forward_model_event(event_name: str, payload: Any) -> None:
            if on_model_event:
                on_model_event(event_name, payload)

            if event_name != "message" or not on_content_delta:
                return

            if not isinstance(payload, dict):
                return

            for choice in payload.get("choices") or []:
                delta = choice.get("delta") or {}
                content = delta.get("content")
                if content:
                    on_content_delta(str(content))

        payload = {
            "model": model,
            "messages": messages,
            "stream": True,
            "think": think,
        }
        if tool_schemas:
            payload["tools"] = tool_schemas
            payload["tool_choice"] = "auto"

        response = api_chat_completion(base_url, payload, api_key=api_key, on_event=forward_model_event)
        choice = (response.get("choices") or [{}])[0]
        message = choice.get("message", {})
        tool_calls = message.get("tool_calls") or []

        if tool_calls:
            messages.append(
                {
                    "role": "assistant",
                    "content": message.get("content", ""),
                    "tool_calls": tool_calls,
                }
            )

            for tool_call in tool_calls:
                tool_name, tool_result = execute_tool_call(tool_call, profile=normalized_profile)
                if on_tool_call:
                    on_tool_call(tool_name, tool_result)
                messages.append(
                    {
                        "role": "tool",
                        "tool_call_id": tool_call.get("id", ""),
                        "name": tool_name,
                        "content": tool_result,
                    }
                )
            continue

        content = (message.get("content") or "").strip()
        if content:
            return content

        reasoning = (message.get("reasoning") or "").strip()
        if reasoning:
            return reasoning

        return "[No output returned by the model]"

    return f"Stopped after {max_iterations} tool iterations without a final answer."


def run_agent_with_trace(
    user_message: str,
    model: str = DEFAULT_MODEL,
    base_url: str = DEFAULT_BASE_URL,
    max_iterations: int = DEFAULT_MAX_ITERATIONS,
    profile: str = DEFAULT_PROFILE,
    think: bool = False,
    api_key: str | None = None,
    system_message: str | None = None,
    conversation_messages: list[dict[str, str]] | None = None,
    on_content_delta: Any = None,
    on_progress_event: Any = None,
    on_tool_event: Any = None,
) -> dict[str, Any]:
    tool_events: list[dict[str, Any]] = []
    model_events: list[dict[str, Any]] = []

    def capture_tool_call(tool_name: str, tool_result: str) -> None:
        parsed_result: Any
        try:
            parsed_result = json.loads(tool_result)
        except json.JSONDecodeError:
            parsed_result = tool_result
        event = {
            "tool_name": tool_name,
            "display_name": format_tool_display_name(tool_name),
            "result": parsed_result,
        }
        if isinstance(parsed_result, dict):
            if "summary" in parsed_result:
                event["summary"] = parsed_result.get("summary")
            if "ok" in parsed_result:
                event["ok"] = parsed_result.get("ok")
        tool_events.append(event)
        if on_tool_event:
            on_tool_event(event)

    def capture_model_event(event_name: str, payload: Any) -> None:
        if event_name != "hermes.tool.progress":
            return
        event: dict[str, Any] = {
            "type": event_name,
            "payload": payload,
        }
        if isinstance(payload, dict):
            if payload.get("tool"):
                event["tool_name"] = payload.get("tool")
            if payload.get("label"):
                event["label"] = payload.get("label")
            if payload.get("status"):
                event["status"] = payload.get("status")
        model_events.append(event)
        if on_progress_event:
            on_progress_event(event)

    answer = run_agent(
        user_message=user_message,
        model=model,
        base_url=base_url,
        max_iterations=max_iterations,
        profile=profile,
        think=think,
        api_key=api_key,
        system_message=system_message,
        conversation_messages=conversation_messages,
        on_tool_call=capture_tool_call,
        on_model_event=capture_model_event,
        on_content_delta=on_content_delta,
    )

    if is_effectively_blank_response(answer):
        tool_summary = summarize_tool_events(tool_events)
        if tool_summary:
            answer = tool_summary

    return {
        "ok": True,
        "prompt": user_message,
        "system_prompt": system_message or system_prompt(profile),
        "model": model,
        "profile": normalize_profile(profile),
        "base_url": normalize_base_url(base_url),
        "answer": answer,
        "tool_events": tool_events,
        "model_events": model_events,
    }

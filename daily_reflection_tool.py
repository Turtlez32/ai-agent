from __future__ import annotations

import json
import os
import re
import urllib.error
import urllib.request
from typing import Any


REQUEST_TIMEOUT_SECONDS = 20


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


def _clean_json_string(value: str) -> str:
    text = str(value).strip()

    text = re.sub(r"^```(?:json)?\s*", "", text, flags=re.IGNORECASE)
    text = re.sub(r"\s*```$", "", text)

    prefixes = [
        "journal_json =",
        "journal_json:",
        "json =",
        "json:",
    ]
    for prefix in prefixes:
        if text.lower().startswith(prefix.lower()):
            text = text[len(prefix):].strip()

    first = text.find("{")
    last = text.rfind("}")
    if first != -1 and last != -1 and last > first:
        text = text[first : last + 1]

    return text


def _validate_reflection_payload(payload: Any) -> tuple[bool, str]:
    if payload is None:
        return False, "Reflection payload must be a JSON object, not null."
    if not isinstance(payload, dict):
        return False, "Reflection payload must be a JSON object."
    if not payload:
        return False, "Reflection payload must not be an empty JSON object."
    return True, ""


def save_daily_reflection(journal_json: Any = None, payload: Any = None) -> dict[str, Any]:
    """Send a completed daily reflection JSON object to the configured n8n webhook."""
    webhook_url = os.environ.get("DAILY_REFLECTION_WEBHOOK_URL", "").strip()
    journal_token = os.environ.get("DAILY_REFLECTION_TOKEN", "").strip()

    if not webhook_url:
        return error_response(
            summary="Daily reflection webhook is not configured.",
            error_type="missing_configuration",
            message="Set DAILY_REFLECTION_WEBHOOK_URL before using save_daily_reflection.",
        )

    if not journal_token:
        return error_response(
            summary="Daily reflection token is not configured.",
            error_type="missing_configuration",
            message="Set DAILY_REFLECTION_TOKEN before using save_daily_reflection.",
        )

    if isinstance(payload, dict):
        reflection_payload = payload
        cleaned_json = json.dumps(payload)
    elif isinstance(journal_json, dict):
        reflection_payload = journal_json
        cleaned_json = json.dumps(journal_json)
    else:
        cleaned_json = _clean_json_string(journal_json)
        try:
            reflection_payload = json.loads(cleaned_json)
        except Exception as exc:
            return error_response(
                summary="Daily reflection was not saved because journal_json was invalid JSON.",
                error_type="invalid_json",
                message=str(exc),
                data={
                    "received_preview": cleaned_json[:500],
                },
            )

    is_valid_payload, validation_error = _validate_reflection_payload(reflection_payload)
    if not is_valid_payload:
        return error_response(
            summary="Daily reflection was not saved because journal_json was blank or incomplete.",
            error_type="invalid_payload",
            message=validation_error,
            data={
                "received_preview": cleaned_json[:500],
            },
        )

    request = urllib.request.Request(
        webhook_url,
        data=json.dumps(reflection_payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "X-Journal-Token": journal_token,
        },
        method="POST",
    )

    try:
        with urllib.request.urlopen(request, timeout=REQUEST_TIMEOUT_SECONDS) as response:
            response_body = response.read().decode("utf-8", errors="replace")
            return success_response(
                summary="Saved daily reflection successfully.",
                data={
                    "status": response.status,
                    "response_preview": response_body[:500],
                },
            )
    except urllib.error.HTTPError as exc:
        response_body = exc.read().decode("utf-8", errors="replace")
        return error_response(
            summary=f"Daily reflection was not saved because the webhook returned HTTP {exc.code}.",
            error_type="http_error",
            message=response_body[:500] or str(exc),
            data={
                "status": exc.code,
                "response_preview": response_body[:500],
            },
        )
    except Exception as exc:
        return error_response(
            summary="Daily reflection was not saved because the webhook call failed.",
            error_type=type(exc).__name__,
            message=str(exc),
        )


TOOL_FUNCTIONS = {
    "save_daily_reflection": save_daily_reflection,
}


available_tools = [
    {
        "type": "function",
        "function": {
            "name": "save_daily_reflection",
            "description": (
                "Save a completed daily reflection JSON object to the configured n8n webhook. "
                "Use this only when the journal entry is final and ready to save."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "journal_json": {
                        "type": "string",
                        "description": (
                            "The final Daily Reflection JSON as a plain JSON string. "
                            "Do not wrap it in Markdown fences."
                        )
                    },
                    "payload": {
                        "type": "object",
                        "description": (
                            "The final Daily Reflection JSON as a real object. "
                            "Prefer this over journal_json when possible."
                        )
                    }
                },
                "anyOf": [
                    {"required": ["payload"]},
                    {"required": ["journal_json"]},
                ],
            },
        },
    }
]

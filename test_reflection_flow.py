import json
import sys
import types
import unittest

from daily_reflection_tool import _validate_reflection_payload

homelab_mcp_server_stub = types.ModuleType("homelab_mcp_server")
homelab_mcp_server_stub.get_homelab_config_path = lambda: {}
homelab_mcp_server_stub.get_homelab_note = lambda name: {}
homelab_mcp_server_stub.list_homelab_checks = lambda: {}
homelab_mcp_server_stub.ping_homelab = lambda: {}
homelab_mcp_server_stub.run_homelab_check = lambda name: {}
sys.modules.setdefault("homelab_mcp_server", homelab_mcp_server_stub)

import homelab_agent
from homelab_agent import (
    DEFAULT_SEARCH_BASE_URL,
    detect_forced_search_query,
    is_effectively_blank_response,
    list_tools_for_profile,
    normalize_conversation_messages,
    search_web,
    summarize_tool_events,
)


class ReflectionFlowTests(unittest.TestCase):
    def test_normalize_conversation_messages_keeps_user_and_agent_history(self) -> None:
        messages = [
            {"role": "user", "content": "I want a guided reflection."},
            {"role": "agent", "content": "What day are we reflecting on?"},
            {"role": "user", "content": "Thursday."},
            {"role": "tool", "content": '{"ok": true}'},
            {"role": "assistant", "content": "Thanks, let's continue."},
            {"role": "user", "content": "   "},
        ]

        normalized = normalize_conversation_messages(messages)

        self.assertEqual(
            normalized,
            [
                {"role": "user", "content": "I want a guided reflection."},
                {"role": "assistant", "content": "What day are we reflecting on?"},
                {"role": "user", "content": "Thursday."},
                {"role": "assistant", "content": "Thanks, let's continue."},
            ],
        )

    def test_validate_reflection_payload_rejects_empty_object(self) -> None:
        is_valid, error_message = _validate_reflection_payload({})

        self.assertFalse(is_valid)
        self.assertIn("must not be an empty JSON object", error_message)

    def test_validate_reflection_payload_accepts_non_empty_object(self) -> None:
        is_valid, error_message = _validate_reflection_payload({"date": "2026-06-11"})

        self.assertTrue(is_valid)
        self.assertEqual(error_message, "")

    def test_chat_profile_exposes_search_tool_only(self) -> None:
        chat_tools = list_tools_for_profile("chat")
        reflection_tools = list_tools_for_profile("reflection")

        self.assertEqual([tool["function"]["name"] for tool in chat_tools], ["search_web"])
        self.assertEqual([tool["function"]["name"] for tool in reflection_tools], ["save_daily_reflection"])

    def test_blank_code_fence_counts_as_blank_response(self) -> None:
        self.assertTrue(is_effectively_blank_response("```json\n\n```"))

    def test_summarize_tool_events_prefers_summary(self) -> None:
        summary = summarize_tool_events(
            [
                {
                    "tool_name": "save_daily_reflection",
                    "display_name": "SAVE DAILY REFLECTION",
                    "summary": "Saved daily reflection successfully.",
                    "ok": True,
                }
            ]
        )

        self.assertEqual(summary, "Saved daily reflection successfully.")

    def test_run_agent_with_trace_uses_tool_summary_when_model_answer_is_blank_code_block(self) -> None:
        original_run_agent = homelab_agent.run_agent

        def fake_run_agent(**kwargs):
            kwargs["on_tool_call"](
                "save_daily_reflection",
                '{"ok": true, "summary": "Saved daily reflection successfully.", "data": {"status": 200}, "error": null}',
            )
            return "```json\n\n```"

        homelab_agent.run_agent = fake_run_agent
        try:
            result = homelab_agent.run_agent_with_trace(
                user_message="lets go with that payload",
                profile="reflection",
            )
        finally:
            homelab_agent.run_agent = original_run_agent

        self.assertEqual(result["answer"], "Saved daily reflection successfully.")

    def test_search_web_normalizes_result_payload(self) -> None:
        original_urlopen = homelab_agent.urllib.request.urlopen

        class FakeResponse:
            status = 200

            def __init__(self, body: str) -> None:
                self._body = body.encode("utf-8")

            def read(self) -> bytes:
                return self._body

            def __enter__(self):
                return self

            def __exit__(self, exc_type, exc, tb) -> None:
                return None

        def fake_urlopen(request, timeout=20):
            self.assertIn("format=json", request.full_url)
            self.assertIn("q=latest+ai+news", request.full_url)
            self.assertIn("categories=general", request.full_url)
            return FakeResponse(
                json.dumps(
                    {
                        "results": [
                            {
                                "title": "Example result",
                                "url": "https://example.com/article",
                                "content": "Grounded search snippet",
                                "engine": "duckduckgo",
                                "category": "general",
                                "publishedDate": "2026-06-12",
                            }
                        ]
                    }
                )
            )

        homelab_agent.urllib.request.urlopen = fake_urlopen
        try:
            result = search_web("latest ai news")
        finally:
            homelab_agent.urllib.request.urlopen = original_urlopen

        self.assertTrue(result["ok"])
        self.assertEqual(result["data"]["source"], DEFAULT_SEARCH_BASE_URL)
        self.assertEqual(result["data"]["results"][0]["title"], "Example result")
        self.assertEqual(result["data"]["results"][0]["engine"], "duckduckgo")

    def test_detect_forced_search_query_for_chat_uses_full_prompt(self) -> None:
        query = detect_forced_search_query(
            "search the web for the latest react 19 changes so you can provide today's current features and summarise them",
            "chat",
        )

        self.assertEqual(
            query,
            "search the web for the latest react 19 changes so you can provide today's current features and summarise them",
        )

    def test_run_agent_forces_search_for_explicit_current_request(self) -> None:
        original_search_web = homelab_agent.search_web
        original_api_chat_completion = homelab_agent.api_chat_completion
        seen_tool_calls = []
        seen_payloads = []

        def fake_search_web(query, categories=None, time_range=None):
            self.assertEqual(
                query,
                "search the web for the latest react 19 changes so you can provide today's current features and summarise them",
            )
            return {
                "ok": True,
                "summary": 'Found 1 search result(s) for "search the web for the latest react 19 changes so you can provide today\'s current features and summarise them".',
                "data": {
                    "query": query,
                    "source": DEFAULT_SEARCH_BASE_URL,
                    "results": [
                        {
                            "title": "React 19 release post",
                            "url": "https://react.dev/blog/example",
                            "content": "Official React 19 features",
                            "engine": "duckduckgo",
                            "category": "general",
                            "publishedDate": "2026-06-12",
                        }
                    ],
                },
                "error": None,
            }

        def fake_api_chat_completion(base_url, payload, api_key=None, on_event=None):
            seen_payloads.append(payload)
            return {
                "choices": [
                    {
                        "message": {
                            "role": "assistant",
                            "content": "React 19 includes the official features from the grounded result.",
                        }
                    }
                ]
            }

        homelab_agent.search_web = fake_search_web
        homelab_agent.api_chat_completion = fake_api_chat_completion
        try:
            answer = homelab_agent.run_agent(
                user_message="search the web for the latest react 19 changes so you can provide today's current features and summarise them",
                profile="chat",
                on_tool_call=lambda tool_name, tool_result: seen_tool_calls.append((tool_name, json.loads(tool_result))),
            )
        finally:
            homelab_agent.search_web = original_search_web
            homelab_agent.api_chat_completion = original_api_chat_completion

        self.assertEqual(answer, "React 19 includes the official features from the grounded result.")
        self.assertEqual(seen_tool_calls[0][0], "search_web")
        self.assertTrue(seen_payloads)
        self.assertEqual(seen_payloads[0]["messages"][-2]["name"], "search_web")
        self.assertIn("Grounded search result JSON", seen_payloads[0]["messages"][-1]["content"])


if __name__ == "__main__":
    unittest.main()

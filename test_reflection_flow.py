import json
import unittest

import homelab_agent
from homelab_agent import (
    execute_named_tool,
    is_effectively_blank_response,
    list_tools_for_profile,
    normalize_conversation_messages,
    summarize_tool_events,
)


class AgentFlowTests(unittest.TestCase):
    def test_normalize_conversation_messages_keeps_user_and_agent_history(self) -> None:
        messages = [
            {"role": "user", "content": "List my plans."},
            {"role": "agent", "content": "Sure, I'll check that."},
            {"role": "user", "content": "Thanks."},
            {"role": "tool", "content": '{"ok": true}'},
            {"role": "assistant", "content": "Here are your plans."},
            {"role": "user", "content": "   "},
        ]

        normalized = normalize_conversation_messages(messages)

        self.assertEqual(
            normalized,
            [
                {"role": "user", "content": "List my plans."},
                {"role": "assistant", "content": "Sure, I'll check that."},
                {"role": "user", "content": "Thanks."},
                {"role": "assistant", "content": "Here are your plans."},
            ],
        )

    def test_profile_local_tools_match_expected_sets(self) -> None:
        ollama_local_tools = list_tools_for_profile("ollama-local")
        ollama_cloud_tools = list_tools_for_profile("ollama-cloud")
        reflection_tools = list_tools_for_profile("reflection")

        self.assertEqual([tool["function"]["name"] for tool in ollama_local_tools], [])
        self.assertEqual([tool["function"]["name"] for tool in ollama_cloud_tools], [])
        self.assertEqual([tool["function"]["name"] for tool in reflection_tools], [])

    def test_blank_code_fence_counts_as_blank_response(self) -> None:
        self.assertTrue(is_effectively_blank_response("```json\n\n```"))

    def test_summarize_tool_events_prefers_summary(self) -> None:
        summary = summarize_tool_events(
            [
                {
                    "tool_name": "mcp__planmanager__plan_list",
                    "display_name": "MCP PLANMANAGER PLAN LIST",
                    "summary": "Listed plans successfully.",
                    "ok": True,
                }
            ]
        )

        self.assertEqual(summary, "Listed plans successfully.")

    def test_run_agent_with_trace_uses_tool_summary_when_model_answer_is_blank_code_block(self) -> None:
        original_run_agent = homelab_agent.run_agent

        def fake_run_agent(**kwargs):
            kwargs["on_tool_call"](
                "mcp__planmanager__plan_list",
                '{"ok": true, "summary": "Listed plans successfully.", "data": [{"id": "abc123"}], "error": null}',
            )
            return "```json\n\n```"

        homelab_agent.run_agent = fake_run_agent
        try:
            result = homelab_agent.run_agent_with_trace(
                user_message="List my plans",
                profile="ollama-cloud",
            )
        finally:
            homelab_agent.run_agent = original_run_agent

        self.assertEqual(result["answer"], "Listed plans successfully.")

    def test_run_agent_executes_json_tool_call_returned_as_content(self) -> None:
        original_api_chat_completion = homelab_agent.api_chat_completion
        seen_tool_calls = []
        seen_payloads = []

        responses = [
            {
                "choices": [
                    {
                        "message": {
                            "role": "assistant",
                            "content": '{"name":"mcp__planmanager__plan_list","arguments":{}}',
                        }
                    }
                ]
            },
            {
                "choices": [
                    {
                        "message": {
                            "role": "assistant",
                            "content": "You have 1 plan available.",
                        }
                    }
                ]
            },
        ]

        def fake_api_chat_completion(base_url, payload, api_key=None, on_event=None):
            seen_payloads.append(payload)
            return responses.pop(0)

        def fake_plan_list():
            return {
                "ok": True,
                "summary": "Listed plans successfully.",
                "data": [{"id": "abc123", "title": "Test Plan"}],
                "error": None,
            }

        homelab_agent.api_chat_completion = fake_api_chat_completion
        original_tool_functions = homelab_agent.REMOTE_MCP_ADAPTER.tool_functions
        homelab_agent.REMOTE_MCP_ADAPTER.tool_functions = lambda profile: {
            "mcp__planmanager__plan_list": fake_plan_list,
        }
        try:
            answer = homelab_agent.run_agent(
                user_message="Use PlanManager to list my plans",
                profile="ollama-cloud",
                on_tool_call=lambda tool_name, tool_result: seen_tool_calls.append((tool_name, json.loads(tool_result))),
            )
        finally:
            homelab_agent.api_chat_completion = original_api_chat_completion
            homelab_agent.REMOTE_MCP_ADAPTER.tool_functions = original_tool_functions

        self.assertEqual(answer, "You have 1 plan available.")
        self.assertEqual(seen_tool_calls[0][0], "mcp__planmanager__plan_list")
        self.assertEqual(seen_payloads[1]["messages"][-1]["name"], "mcp__planmanager__plan_list")

    def test_run_agent_executes_fenced_json_tool_call_returned_as_content(self) -> None:
        original_api_chat_completion = homelab_agent.api_chat_completion
        seen_tool_calls = []

        responses = [
            {
                "choices": [
                    {
                        "message": {
                            "role": "assistant",
                            "content": '```json\n{"name":"mcp__planmanager__plan_list","arguments":{}}\n```',
                        }
                    }
                ]
            },
            {
                "choices": [
                    {
                        "message": {
                            "role": "assistant",
                            "content": "Listed your plans successfully.",
                        }
                    }
                ]
            },
        ]

        def fake_api_chat_completion(base_url, payload, api_key=None, on_event=None):
            return responses.pop(0)

        def fake_plan_list():
            return {
                "ok": True,
                "summary": "Listed plans successfully.",
                "data": [{"id": "abc123", "title": "Test Plan"}],
                "error": None,
            }

        homelab_agent.api_chat_completion = fake_api_chat_completion
        original_tool_functions = homelab_agent.REMOTE_MCP_ADAPTER.tool_functions
        homelab_agent.REMOTE_MCP_ADAPTER.tool_functions = lambda profile: {
            "mcp__planmanager__plan_list": fake_plan_list,
        }
        try:
            answer = homelab_agent.run_agent(
                user_message="Use PlanManager to list my plans",
                profile="ollama-cloud",
                on_tool_call=lambda tool_name, tool_result: seen_tool_calls.append((tool_name, json.loads(tool_result))),
            )
        finally:
            homelab_agent.api_chat_completion = original_api_chat_completion
            homelab_agent.REMOTE_MCP_ADAPTER.tool_functions = original_tool_functions

        self.assertEqual(answer, "Listed your plans successfully.")
        self.assertEqual(seen_tool_calls[0][0], "mcp__planmanager__plan_list")

    def test_execute_named_tool_runs_remote_tool_function(self) -> None:
        def fake_plan_list():
            return {
                "ok": True,
                "summary": "Listed plans successfully.",
                "data": [{"id": "abc123", "title": "Test Plan"}],
                "error": None,
            }

        original_tool_functions = homelab_agent.REMOTE_MCP_ADAPTER.tool_functions
        homelab_agent.REMOTE_MCP_ADAPTER.tool_functions = lambda profile: {
            "mcp__planmanager__plan_list": fake_plan_list,
        }
        try:
            tool_name, result = execute_named_tool("mcp__planmanager__plan_list", {}, profile="ollama-cloud")
        finally:
            homelab_agent.REMOTE_MCP_ADAPTER.tool_functions = original_tool_functions

        self.assertEqual(tool_name, "mcp__planmanager__plan_list")
        self.assertTrue(result["ok"])
        self.assertEqual(result["summary"], "Listed plans successfully.")


if __name__ == "__main__":
    unittest.main()

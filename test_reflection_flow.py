import json
import unittest

import homelab_agent
from homelab_agent import (
    build_system_message,
    _daily_reflection_properties,
    execute_named_tool,
    is_effectively_blank_response,
    is_terminal_workflow_failure,
    latest_tool_failure_summary,
    list_tools_for_profile,
    normalize_conversation_messages,
    summarize_tool_events,
    normalize_notion_page_arguments,
    save_daily_reflection_to_notion,
    validate_mcp_tool_arguments,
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

        expected = ["save_daily_reflection_to_notion"]
        self.assertEqual([tool["function"]["name"] for tool in ollama_local_tools], expected)
        self.assertEqual([tool["function"]["name"] for tool in ollama_cloud_tools], expected)
        self.assertEqual([tool["function"]["name"] for tool in reflection_tools], expected)

    def test_blank_code_fence_counts_as_blank_response(self) -> None:
        self.assertTrue(is_effectively_blank_response("```json\n\n```"))

    def test_custom_system_prompt_keeps_mcp_schema_safety_rules(self) -> None:
        prompt = build_system_message("ollama-cloud", "Write useful pages.")
        self.assertIn("strict contract", prompt)
        self.assertIn("never an array", prompt)

    def test_notion_page_properties_reject_arrays_before_remote_call(self) -> None:
        with self.assertRaisesRegex(ValueError, '"Tags".*must be a scalar'):
            validate_mcp_tool_arguments(
                "mcp__notion__notion-create-pages",
                {"pages": [{"properties": {"Tags": ["work", "urgent"]}}]},
            )

    def test_notion_date_property_requires_expanded_keys_before_remote_call(self) -> None:
        with self.assertRaisesRegex(ValueError, 'date:Date:start'):
            validate_mcp_tool_arguments(
                "mcp__notion__notion-create-pages",
                {"pages": [{"properties": {"Date": "2026-07-14"}}]},
            )

    def test_notion_date_property_is_normalized_from_a_single_value(self) -> None:
        arguments = normalize_notion_page_arguments(
            "mcp__notion__notion-create-pages",
            {"pages": [{"properties": {"Date": ["2026-07-14"]}}]},
        )
        properties = arguments["pages"][0]["properties"]
        self.assertNotIn("Date", properties)
        self.assertEqual(properties["date:Date:start"], "2026-07-14")
        self.assertEqual(properties["date:Date:is_datetime"], 0)

    def test_daily_reflection_writer_constructs_page_parent(self) -> None:
        original_tool_functions = homelab_agent.REMOTE_MCP_ADAPTER.tool_functions
        captured = {}

        def fake_tool_functions(_profile, include_hidden_notion_tools=False):
            def search(**_arguments):
                return {
                    "ok": True,
                    "data": {"content": [{"text": json.dumps({
                        "results": [{"id": "parent-page-id", "title": "Daily Reflection"}],
                    })}]},
                }

            def create_pages(**arguments):
                captured.update(arguments)
                return {"ok": True, "data": {"pages": [{"id": "created-page-id", "url": "https://www.notion.so/created"}]}}

            def fetch(**_arguments):
                return {
                    "ok": True,
                    "data": {"text": '<parent-data-source url="collection://daily-reflections-id" name="Daily Reflections"/>'},
                }

            return {
                "mcp__notion__notion-search": search,
                "mcp__notion__notion-fetch": fetch,
                "mcp__notion__notion-create-pages": create_pages,
            }

        homelab_agent.REMOTE_MCP_ADAPTER.tool_functions = fake_tool_functions
        try:
            result = save_daily_reflection_to_notion("Daily Reflection — 2026-07-14", "Entry", "ollama-cloud", confirmed=True)
        finally:
            homelab_agent.REMOTE_MCP_ADAPTER.tool_functions = original_tool_functions

        self.assertTrue(result["ok"])
        self.assertEqual(result["data"]["outcome"], "created")
        self.assertEqual(result["data"]["page"]["url"], "https://www.notion.so/created")
        self.assertEqual(captured["parent"], {"data_source_id": "daily-reflections-id"})
        self.assertEqual(captured["pages"][0]["properties"], {
            "Name": "Daily Reflection — 2026-07-14",
            "Captured By Agent": "__YES__",
            "date:Date:start": "2026-07-14",
            "date:Date:is_datetime": 0,
        })

    def test_daily_reflection_writer_does_not_create_duplicate_title(self) -> None:
        original_tool_functions = homelab_agent.REMOTE_MCP_ADAPTER.tool_functions
        create_calls = []

        def fake_tool_functions(_profile, include_hidden_notion_tools=False):
            def search(**arguments):
                if arguments["query"] == "Daily Reflection — 2026-07-14":
                    return {"ok": True, "data": {"content": [{"text": json.dumps({
                        "results": [{"id": "existing-page", "title": "Daily Reflection — 2026-07-14", "url": "https://www.notion.so/existing"}],
                    })}]}}
                self.fail("The duplicate check should stop the workflow before parent lookup.")

            def create_pages(**arguments):
                create_calls.append(arguments)
                return {"ok": True}

            return {
                "mcp__notion__notion-search": search,
                "mcp__notion__notion-fetch": lambda **_arguments: self.fail("fetch should not run"),
                "mcp__notion__notion-create-pages": create_pages,
            }

        homelab_agent.REMOTE_MCP_ADAPTER.tool_functions = fake_tool_functions
        try:
            result = save_daily_reflection_to_notion("Daily Reflection — 2026-07-14", "Entry", "ollama-cloud", confirmed=True)
        finally:
            homelab_agent.REMOTE_MCP_ADAPTER.tool_functions = original_tool_functions

        self.assertTrue(result["ok"])
        self.assertEqual(result["data"]["outcome"], "already_exists")
        self.assertEqual(result["data"]["page"]["id"], "existing-page")
        self.assertEqual(create_calls, [])

    def test_daily_reflection_writer_requires_notion_page_confirmation(self) -> None:
        original_tool_functions = homelab_agent.REMOTE_MCP_ADAPTER.tool_functions

        def fake_tool_functions(_profile, include_hidden_notion_tools=False):
            def search(**arguments):
                title = arguments["query"]
                results = [] if title.startswith("Daily Reflection —") else [{"id": "parent-page-id", "title": "Daily Reflection"}]
                return {"ok": True, "data": {"content": [{"text": json.dumps({"results": results})}]}}

            return {
                "mcp__notion__notion-search": search,
                "mcp__notion__notion-fetch": lambda **_arguments: {"ok": True, "data": {"text": '<parent-data-source url="collection://daily-reflections-id"/>'}},
                "mcp__notion__notion-create-pages": lambda **_arguments: {"ok": True, "data": {"pages": []}},
            }

        homelab_agent.REMOTE_MCP_ADAPTER.tool_functions = fake_tool_functions
        try:
            result = save_daily_reflection_to_notion("Daily Reflection — 2026-07-14", "Entry", "ollama-cloud", confirmed=True)
        finally:
            homelab_agent.REMOTE_MCP_ADAPTER.tool_functions = original_tool_functions

        self.assertFalse(result["ok"])
        self.assertEqual(result["error"]["type"], "notion_save_unconfirmed")

    def test_daily_reflection_payload_maps_to_visible_database_fields(self) -> None:
        properties = _daily_reflection_properties(
            "Daily Reflection — 2026-07-14",
            json.dumps({
                "Date": "20260714",
                "Mood": "Excellent",
                "Energy": "High",
                "Productivity": "High",
                "Overall Rating": "Excellent",
                "Main Events": "Completed the integration.",
                "Private": "yes",
                "Sleep Quality": "Good",
                "Stress Level": "Medium",
                "Sleep Stats": "Sleep Score: 82, Duration: 7h 30m",
                "Tags": ["Learning", "New Tag"],
            }),
        )

        self.assertEqual(properties["date:Date:start"], "2026-07-14")
        self.assertEqual(properties["Mood"], "Excellent")
        self.assertEqual(properties["Energy Level"], "High")
        self.assertEqual(properties["Productivity"], "High")
        self.assertEqual(properties["Overall Rating"], "Excellent")
        self.assertEqual(properties["Private"], "__YES__")
        self.assertEqual(properties["Fitbit Sleep Score"], 82)
        self.assertEqual(properties["Sleep Duration Hours"], 7.5)
        self.assertEqual(properties["Sleep Quality"], "Good")
        self.assertEqual(properties["Stress Level"], "Medium")
        self.assertEqual(properties["Tags"], "Learning")
        self.assertEqual(properties["Raw Notes"], "Completed the integration.")
        self.assertEqual(properties["Overall Rating"], "Excellent")

    def test_daily_reflection_rating_is_normalized_to_database_option(self) -> None:
        properties = _daily_reflection_properties("Daily Reflection — 2026-07-14", json.dumps({"Overall Rating": "Great"}))
        self.assertEqual(properties["Overall Rating"], "⭐⭐⭐⭐ Great")

    def test_daily_reflection_selects_are_normalized_and_tags_use_one_scalar_value(self) -> None:
        properties = _daily_reflection_properties(
            "Daily Reflection — 2026-07-14",
            json.dumps({"Stress Level": "medium", "Tags": ["Family", "Work", "Reset"]}),
        )

        self.assertEqual(properties["Stress Level"], "Medium")
        self.assertEqual(properties["Tags"], "Family")

    def test_daily_reflection_proposed_tags_stop_save_before_notion_calls(self) -> None:
        result = save_daily_reflection_to_notion(
            "Daily Reflection — 2026-07-14",
            json.dumps({"Tags": ["Work"], "Proposed New Tags": ["New Project", "New Project"]}),
            "ollama-cloud",
            confirmed=True,
        )

        self.assertFalse(result["ok"])
        self.assertEqual(result["data"]["proposed_tags"], ["New Project"])
        self.assertIn("New Project", result["summary"])

    def test_daily_reflection_requires_review_before_save(self) -> None:
        content = json.dumps({"Date": "2026-07-14", "Mood": "Good"})
        result = save_daily_reflection_to_notion("Daily Reflection — 2026-07-14", content, "ollama-cloud")

        self.assertTrue(result["ok"])
        self.assertEqual(result["data"]["outcome"], "review_required")
        self.assertEqual(json.loads(result["data"]["content"]), json.loads(content))

    def test_review_normalizes_model_payload_keys_and_removes_placeholders(self) -> None:
        result = save_daily_reflection_to_notion(
            "Daily Reflection — 2026-07-14",
            json.dumps({"date": "20260714", "main_events": "A productive day.", "mood": "Not provided", "work_notes": "Closed a task."}),
            "ollama-cloud",
        )
        review_payload = json.loads(result["data"]["content"])

        self.assertEqual(review_payload["Date"], "20260714")
        self.assertEqual(review_payload["Main Events"], "A productive day.")
        self.assertEqual(review_payload["Work Notes"], "Closed a task.")
        self.assertNotIn("Mood", review_payload)

    def test_daily_reflection_prompt_explains_proposed_tags_workflow(self) -> None:
        prompt = build_system_message("reflection", "Use this tag allow list: Work, Family.")

        self.assertIn("Proposed New Tags", prompt)
        self.assertIn("do not save yet", prompt)

    def test_daily_reflection_workflow_failure_is_not_retried(self) -> None:
        error = is_terminal_workflow_failure(
            "save_daily_reflection_to_notion",
            json.dumps({"ok": False, "summary": "Tags require an adapter."}),
        )
        self.assertEqual(error, "Tags require an adapter.")

    def test_last_tool_validation_failure_is_used_when_model_response_is_empty(self) -> None:
        summary = latest_tool_failure_summary([
            {"role": "tool", "content": json.dumps({
                "ok": False,
                "summary": "Date must use date:Date:start.",
                "error": {"type": "validation_error"},
            })}
        ])
        self.assertEqual(summary, "Date must use date:Date:start.")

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

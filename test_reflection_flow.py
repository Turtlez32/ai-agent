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
    extract_latest_reflection_payload,
    is_effectively_blank_response,
    is_reflection_save_approval,
    normalize_conversation_messages,
    sanitize_reflection_response,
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

    def test_run_agent_uses_custom_reflection_prompt_without_backend_override(self) -> None:
        captured_payloads = []
        original_api_chat_completion = homelab_agent.api_chat_completion

        def fake_api_chat_completion(base_url, payload, api_key=None, on_event=None):
            captured_payloads.append(payload)
            return {
                "choices": [
                    {
                        "message": {
                            "role": "assistant",
                            "content": "What would you like to reflect on first?",
                        }
                    }
                ]
            }

        homelab_agent.api_chat_completion = fake_api_chat_completion
        try:
            answer = homelab_agent.run_agent(
                user_message="guided",
                profile="reflection",
                system_message="Use my custom reflection prompt and ask one question at a time.",
                conversation_messages=[
                    {"role": "user", "content": "I want to do a guided reflection."},
                    {"role": "assistant", "content": "Sure."},
                    {"role": "user", "content": "guided"},
                ],
            )
        finally:
            homelab_agent.api_chat_completion = original_api_chat_completion

        self.assertEqual(answer, "What would you like to reflect on first?")
        self.assertEqual(len(captured_payloads), 1)
        self.assertEqual(
            captured_payloads[0]["messages"][0],
            {"role": "system", "content": "Use my custom reflection prompt and ask one question at a time."},
        )
        self.assertEqual(
            captured_payloads[0]["messages"][1:],
            [
                {"role": "user", "content": "I want to do a guided reflection."},
                {"role": "assistant", "content": "Sure."},
                {"role": "user", "content": "guided"},
            ],
        )

    def test_sanitize_reflection_response_keeps_only_first_question_from_numbered_dump(self) -> None:
        content = (
            "11. What felt hardest today?\n"
            "12. What are you avoiding?\n"
            "13. What do you need tomorrow?"
        )

        sanitized = sanitize_reflection_response(content, "reflection")

        self.assertEqual(sanitized, "What felt hardest today?")

    def test_sanitize_reflection_response_keeps_intro_and_first_question_only(self) -> None:
        content = (
            "Let's keep going gently.\n\n"
            "What felt most important today?\n"
            "What drained you?\n"
            "What do you want tomorrow to feel like?"
        )

        sanitized = sanitize_reflection_response(content, "reflection")

        self.assertEqual(sanitized, "Let's keep going gently.\n\nWhat felt most important today?")

    def test_blank_code_fence_counts_as_blank_response(self) -> None:
        self.assertTrue(is_effectively_blank_response("```json\n\n```"))

    def test_summarize_tool_events_prefers_summary(self) -> None:
        summary = summarize_tool_events([
            {"tool_name": "save_daily_reflection", "display_name": "SAVE DAILY REFLECTION", "summary": "Saved daily reflection successfully.", "ok": True}
        ])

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

    def test_extract_latest_reflection_payload_uses_latest_assistant_json(self) -> None:
        payload = extract_latest_reflection_payload([
            {"role": "assistant", "content": "Old payload\n```json\n{\"date\":\"2026-06-10\"}\n```"},
            {"role": "user", "content": "please revise it"},
            {"role": "assistant", "content": "Updated payload\n```json\n{\"date\":\"2026-06-11\",\"summary\":\"Better\"}\n```"},
        ])

        self.assertEqual(payload, '{"date":"2026-06-11","summary":"Better"}')

    def test_reflection_save_approval_matches_payload_confirmation_phrase(self) -> None:
        self.assertTrue(is_reflection_save_approval("lets go with that payload"))

    def test_reflection_save_approval_matches_broader_confirmation_phrase(self) -> None:
        self.assertTrue(is_reflection_save_approval("that looks good, save it"))

    def test_reflection_save_approval_rejects_revision_request(self) -> None:
        self.assertFalse(is_reflection_save_approval("please revise that payload"))

    def test_run_agent_saves_latest_payload_directly_on_approval(self) -> None:
        original_save_daily_reflection = homelab_agent.save_daily_reflection
        original_api_chat_completion = homelab_agent.api_chat_completion
        saved_payloads = []

        def fake_save_daily_reflection(journal_json):
            saved_payloads.append(journal_json)
            return {"ok": True, "summary": "Saved daily reflection successfully.", "data": {"status": 200}, "error": None}

        def fail_api_chat_completion(*args, **kwargs):
            raise AssertionError("Model call should be skipped when approval can save the latest payload directly.")

        homelab_agent.save_daily_reflection = fake_save_daily_reflection
        homelab_agent.api_chat_completion = fail_api_chat_completion
        try:
            tool_results = []

            def capture_tool_call(tool_name, tool_result):
                tool_results.append((tool_name, tool_result))

            answer = homelab_agent.run_agent(
                user_message="lets go with that payload",
                profile="reflection",
                conversation_messages=[
                    {"role": "assistant", "content": "Here is the final payload:\n```json\n{\"date\":\"2026-06-11\",\"summary\":\"Ready\"}\n```"},
                    {"role": "user", "content": "lets go with that payload"},
                ],
                on_tool_call=capture_tool_call,
            )
        finally:
            homelab_agent.save_daily_reflection = original_save_daily_reflection
            homelab_agent.api_chat_completion = original_api_chat_completion

        self.assertEqual(answer, "Saved daily reflection successfully.")
        self.assertEqual(saved_payloads, ['{"date":"2026-06-11","summary":"Ready"}'])
        self.assertEqual(len(tool_results), 1)
        self.assertEqual(tool_results[0][0], "save_daily_reflection")

    def test_run_agent_returns_explicit_error_when_approval_has_no_payload(self) -> None:
        original_api_chat_completion = homelab_agent.api_chat_completion

        def fail_api_chat_completion(*args, **kwargs):
            raise AssertionError("Model call should be skipped when approval intent is detected.")

        homelab_agent.api_chat_completion = fail_api_chat_completion
        try:
            answer = homelab_agent.run_agent(
                user_message="that looks good, save it",
                profile="reflection",
                conversation_messages=[
                    {"role": "assistant", "content": "Here is the final write-up without JSON."},
                    {"role": "user", "content": "that looks good, save it"},
                ],
            )
        finally:
            homelab_agent.api_chat_completion = original_api_chat_completion

        self.assertIn("could not find a valid JSON payload", answer)


if __name__ == "__main__":
    unittest.main()

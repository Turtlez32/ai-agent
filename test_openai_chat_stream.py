import json
import unittest

from openai_chat_stream import parse_chat_completions_sse


class ParseChatCompletionsSSETests(unittest.TestCase):
    def test_accumulates_content_tool_calls_and_hermes_progress(self) -> None:
        first_chunk = json.dumps({
            "id": "chatcmpl-1",
            "object": "chat.completion.chunk",
            "created": 1710000000,
            "model": "hermes-agent",
            "choices": [{"index": 0, "delta": {"role": "assistant"}, "finish_reason": None}],
        })
        progress_chunk = json.dumps({"tool": "terminal", "label": "Running ls", "status": "start"})
        tool_chunk_a = json.dumps({
            "id": "chatcmpl-1",
            "object": "chat.completion.chunk",
            "created": 1710000000,
            "model": "hermes-agent",
            "choices": [{
                "index": 0,
                "delta": {
                    "tool_calls": [{
                        "index": 0,
                        "id": "call_1",
                        "type": "function",
                        "function": {"name": "list_files", "arguments": '{"path":'},
                    }],
                },
                "finish_reason": None,
            }],
        })
        tool_chunk_b = json.dumps({
            "id": "chatcmpl-1",
            "object": "chat.completion.chunk",
            "created": 1710000000,
            "model": "hermes-agent",
            "choices": [{
                "index": 0,
                "delta": {
                    "tool_calls": [{
                        "index": 0,
                        "function": {"arguments": '"."}'},
                    }],
                },
            }],
        })
        content_chunk = json.dumps({
            "id": "chatcmpl-1",
            "object": "chat.completion.chunk",
            "created": 1710000000,
            "model": "hermes-agent",
            "choices": [{"index": 0, "delta": {"content": "Done."}, "finish_reason": None}],
        })
        finish_chunk = json.dumps({
            "id": "chatcmpl-1",
            "object": "chat.completion.chunk",
            "created": 1710000000,
            "model": "hermes-agent",
            "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}],
            "usage": {"prompt_tokens": 10, "completion_tokens": 4, "total_tokens": 14},
        })
        raw_lines = [
            f"data: {first_chunk}\n".encode("utf-8"),
            b"\n",
            b'event: hermes.tool.progress\n',
            f"data: {progress_chunk}\n".encode("utf-8"),
            b"\n",
            f"data: {tool_chunk_a}\n".encode("utf-8"),
            b"\n",
            f"data: {tool_chunk_b}\n".encode("utf-8"),
            b"\n",
            f"data: {content_chunk}\n".encode("utf-8"),
            b"\n",
            f"data: {finish_chunk}\n".encode("utf-8"),
            b"\n",
            b"data: [DONE]\n",
            b"\n",
        ]
        seen_events: list[tuple[str, object]] = []

        response = parse_chat_completions_sse(raw_lines, on_event=lambda name, payload: seen_events.append((name, payload)))

        self.assertEqual(response["id"], "chatcmpl-1")
        self.assertEqual(response["model"], "hermes-agent")
        self.assertEqual(response["usage"]["total_tokens"], 14)
        self.assertEqual(len(response["choices"]), 1)

        message = response["choices"][0]["message"]
        self.assertEqual(message["role"], "assistant")
        self.assertEqual(message["content"], "Done.")
        self.assertEqual(message["tool_calls"][0]["function"]["name"], "list_files")
        self.assertEqual(message["tool_calls"][0]["function"]["arguments"], '{"path":"."}')
        self.assertEqual(seen_events[0][0], "message")
        self.assertEqual(seen_events[1][0], "hermes.tool.progress")
        self.assertEqual(seen_events[1][1]["tool"], "terminal")


if __name__ == "__main__":
    unittest.main()

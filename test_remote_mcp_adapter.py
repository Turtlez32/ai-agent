import json
import unittest
from email.message import Message

from mcp_config import MCPServerConfig
from remote_mcp_adapter import (
    StreamableHTTPMCPClient,
    _decode_mcp_body,
    local_tool_name,
    normalize_tool_result,
)


class FakeResponse:
    def __init__(self, payload=None, headers=None, status=200):
        self.payload = b"" if payload is None else json.dumps(payload).encode("utf-8")
        self.headers = Message()
        for name, value in (headers or {}).items():
            self.headers[name] = value
        if "Content-Type" not in self.headers:
            self.headers["Content-Type"] = "application/json"
        self.status = status

    def read(self):
        return self.payload

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False


class FakeOpener:
    def __init__(self, responses):
        self.responses = list(responses)
        self.requests = []

    def __call__(self, request, timeout):
        self.requests.append((request, timeout))
        return self.responses.pop(0)


class StreamableHTTPMCPClientTests(unittest.TestCase):
    def server(self):
        return MCPServerConfig(
            name="homelab",
            url="http://mcp.example.test/mcp",
            enabled=True,
            profiles=("homelab",),
            token="secret-token",
        )

    def test_initializes_session_and_lists_tools(self):
        opener = FakeOpener([
            FakeResponse(
                {
                    "jsonrpc": "2.0",
                    "id": 1,
                    "result": {
                        "protocolVersion": "2025-06-18",
                        "capabilities": {"tools": {"listChanged": False}},
                        "serverInfo": {"name": "test-server", "version": "1.0"},
                    },
                },
                {"MCP-Session-Id": "session-123"},
            ),
            FakeResponse(),
            FakeResponse({
                "jsonrpc": "2.0",
                "id": 2,
                "result": {
                    "tools": [{
                        "name": "ping",
                        "description": "Ping server.",
                        "inputSchema": {"type": "object", "properties": {}},
                    }]
                },
            }),
        ])

        initialize_result, tools = StreamableHTTPMCPClient(
            self.server(),
            opener=opener,
        ).list_tools()

        self.assertEqual(initialize_result["serverInfo"]["name"], "test-server")
        self.assertEqual(tools[0]["name"], "ping")
        self.assertEqual(opener.requests[1][0].headers["Mcp-session-id"], "session-123")
        self.assertEqual(opener.requests[2][0].headers["Authorization"], "Bearer secret-token")

    def test_decodes_streamable_http_sse_response(self):
        body = (
            b"event: message\n"
            b'data: {"jsonrpc":"2.0","id":1,"result":{"tools":[]}}\n\n'
        )

        payload = _decode_mcp_body(body, "text/event-stream")

        self.assertEqual(payload["result"]["tools"], [])

    def test_namespaces_and_sanitizes_remote_tool_names(self):
        self.assertEqual(
            local_tool_name("home-lab", "get status"),
            "mcp__home-lab__get_status",
        )

    def test_normalizes_structured_content_only_tool_result(self):
        raw_result = {
            "structuredContent": {
                "plans": [{"slug": "abc123", "title": "Test Plan"}],
            },
            "content": [
                {
                    "type": "text",
                    "text": "Here are your active plans.",
                }
            ],
            "isError": False,
        }

        normalized = normalize_tool_result(raw_result, "plan_list completed successfully.")

        self.assertTrue(normalized["ok"])
        self.assertEqual(normalized["summary"], "Here are your active plans.")
        self.assertEqual(normalized["data"], {"plans": [{"slug": "abc123", "title": "Test Plan"}]})
        self.assertIsNone(normalized["error"])

    def test_normalizes_json_text_payload_without_ok_field(self):
        normalized = normalize_tool_result(
            {
                "plans": [{"slug": "xyz789", "title": "Another Plan"}],
            },
            "plan_list completed successfully.",
        )

        self.assertTrue(normalized["ok"])
        self.assertEqual(normalized["summary"], "plan_list completed successfully.")
        self.assertEqual(normalized["data"], {"plans": [{"slug": "xyz789", "title": "Another Plan"}]})
        self.assertIsNone(normalized["error"])

    def test_normalizes_embedded_notion_api_error_as_failure(self):
        normalized = normalize_tool_result(
            {
                "name": "APIResponseError",
                "status": 400,
                "body": json.dumps({"message": "Date type must be expanded: Date."}),
            },
            "notion-create-pages completed successfully.",
        )

        self.assertFalse(normalized["ok"])
        self.assertEqual(normalized["summary"], "Date type must be expanded: Date.")
        self.assertEqual(normalized["error"]["type"], "mcp_tool_error")


if __name__ == "__main__":
    unittest.main()

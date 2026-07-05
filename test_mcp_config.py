import json
import tempfile
import unittest
from unittest import mock
from pathlib import Path

from mcp_config import DEFAULT_PLANMANAGER_URL, get_mcp_status, load_mcp_config


class MCPConfigTests(unittest.TestCase):
    def write_config(self, payload):
        temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(temp_dir.cleanup)
        path = Path(temp_dir.name) / "mcp.json"
        path.write_text(json.dumps(payload), encoding="utf-8")
        return path

    def test_loads_non_secret_config_and_resolves_token_from_environment(self):
        path = self.write_config({
            "servers": {
                "planmanager": {
                    "enabled": True,
                    "url": "https://plans.turtlez.au/api/mcp/",
                    "token_env": "PLANMANAGER_MCP_TOKEN",
                }
            }
        })

        config = load_mcp_config(path, {"PLANMANAGER_MCP_TOKEN": "secret-token"})

        server = config["planmanager"]
        self.assertEqual(server.url, DEFAULT_PLANMANAGER_URL)
        self.assertEqual(server.token, "secret-token")
        self.assertTrue(server.configured)

    def test_token_is_never_read_from_the_config_document(self):
        path = self.write_config({
            "servers": {
                "planmanager": {
                    "enabled": True,
                    "url": DEFAULT_PLANMANAGER_URL,
                    "token_env": "PLANMANAGER_MCP_TOKEN",
                    "token": "must-not-be-used",
                }
            }
        })

        server = load_mcp_config(path, {})["planmanager"]

        self.assertEqual(server.token, "")
        self.assertFalse(server.configured)

    def test_rejects_non_http_server_urls(self):
        path = self.write_config({
            "servers": {
                "planmanager": {
                    "enabled": True,
                    "url": "file:///tmp/mcp.sock",
                }
            }
        })

        with self.assertRaisesRegex(ValueError, "HTTP or HTTPS"):
            load_mcp_config(path, {})

    def test_health_status_reports_readiness_without_exposing_token(self):
        path = self.write_config({
            "servers": {
                "planmanager": {
                    "enabled": True,
                    "url": DEFAULT_PLANMANAGER_URL,
                    "token_env": "PLANMANAGER_MCP_TOKEN",
                }
            }
        })

        with mock.patch.dict(
            "os.environ",
            {
                "AGENTDESK_MCP_CONFIG": str(path),
                "PLANMANAGER_MCP_TOKEN": "secret-token",
            },
            clear=True,
        ):
            status = get_mcp_status()

        self.assertTrue(status["servers"]["planmanager"]["ready"])
        self.assertTrue(status["servers"]["planmanager"]["token_configured"])
        self.assertNotIn("secret-token", json.dumps(status))


if __name__ == "__main__":
    unittest.main()

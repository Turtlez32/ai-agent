import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from mcp_config import DEFAULT_SERVERS, get_mcp_status, load_mcp_config


class MCPConfigTests(unittest.TestCase):
    def write_config(self, payload):
        temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(temp_dir.cleanup)
        path = Path(temp_dir.name) / "mcp.json"
        path.write_text(json.dumps(payload), encoding="utf-8")
        return path

    def test_loads_multiple_servers_and_resolves_tokens_from_secret_map(self):
        path = self.write_config({
            "servers": {
                "planmanager": {
                    "enabled": True,
                    "url": "https://plans.turtlez.au/api/mcp/",
                    "profiles": ["ollama-cloud"],
                },
                "homelab": {
                    "enabled": True,
                    "url": "http://10.3.40.23:8000/mcp",
                    "profiles": ["ollama-local"],
                },
            }
        })
        environ = {
            "AGENTDESK_MCP_SECRETS": json.dumps({
                "planmanager": "plan-token",
                "homelab": "home-token",
            })
        }

        config = load_mcp_config(path, environ)

        self.assertEqual(config["planmanager"].url, DEFAULT_SERVERS["planmanager"]["url"])
        self.assertEqual(config["homelab"].token, "home-token")
        self.assertTrue(config["planmanager"].supports_profile("ollama-local"))
        self.assertTrue(config["planmanager"].supports_profile("ollama-cloud"))
        self.assertFalse(config["planmanager"].supports_profile("homelab"))
        self.assertTrue(config["homelab"].configured)

    def test_built_in_server_profiles_are_merged_forward_from_defaults(self):
        path = self.write_config({
            "servers": {
                "planmanager": {
                    "enabled": True,
                    "url": DEFAULT_SERVERS["planmanager"]["url"],
                    "profiles": ["ollama-cloud"],
                }
            }
        })

        server = load_mcp_config(path, {})["planmanager"]

        self.assertEqual(server.profiles, ("ollama-local", "ollama-cloud", "reflection"))

    def test_token_is_never_read_from_the_config_document(self):
        path = self.write_config({
            "servers": {
                "planmanager": {
                    "enabled": True,
                    "url": DEFAULT_SERVERS["planmanager"]["url"],
                    "profiles": ["ollama-cloud"],
                    "token": "must-not-be-used",
                }
            }
        })

        server = load_mcp_config(path, {})["planmanager"]

        self.assertEqual(server.token, "")
        self.assertFalse(server.configured)

    def test_oauth_server_uses_an_encrypted_secret_map_token(self):
        path = self.write_config({
            "servers": {
                "notion": {
                    "enabled": True,
                    "url": "https://mcp.notion.com/mcp",
                    "auth": "oauth",
                    "profiles": ["ollama-cloud"],
                }
            }
        })

        server = load_mcp_config(path, {
            "AGENTDESK_MCP_SECRETS": json.dumps({"notion": "oauth-access-token"}),
        })["notion"]

        self.assertEqual(server.auth, "oauth")
        self.assertTrue(server.configured)

    def test_rejects_unknown_mcp_auth_type(self):
        path = self.write_config({
            "servers": {
                "custom": {
                    "enabled": True,
                    "url": "https://mcp.example.test/mcp",
                    "auth": "api-key",
                    "profiles": ["ollama-local"],
                }
            }
        })
        with self.assertRaisesRegex(ValueError, "bearer or oauth"):
            load_mcp_config(path, {})

    def test_rejects_non_http_server_urls(self):
        path = self.write_config({
            "servers": {
                "custom": {
                    "enabled": True,
                    "url": "file:///tmp/mcp.sock",
                    "profiles": ["ollama-local"],
                }
            }
        })

        with self.assertRaisesRegex(ValueError, "HTTP or HTTPS"):
            load_mcp_config(path, {})

    def test_health_status_reports_readiness_without_exposing_tokens(self):
        path = self.write_config({
            "servers": {
                "custom": {
                    "enabled": True,
                    "url": "https://mcp.example.test/mcp",
                    "profiles": ["ollama-local", "ollama-cloud"],
                }
            }
        })

        with mock.patch.dict(
            "os.environ",
            {
                "AGENTDESK_MCP_CONFIG": str(path),
                "AGENTDESK_MCP_SECRETS": json.dumps({"custom": "secret-token"}),
            },
            clear=True,
        ):
            status = get_mcp_status()

        self.assertTrue(status["servers"]["custom"]["ready"])
        self.assertEqual(status["servers"]["custom"]["profiles"], ["ollama-local", "ollama-cloud"])
        self.assertNotIn("secret-token", json.dumps(status))


if __name__ == "__main__":
    unittest.main()

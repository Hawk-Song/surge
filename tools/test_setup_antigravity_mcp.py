#!/usr/bin/env python3
"""Unit tests for tools/setup_antigravity_mcp.py."""

from __future__ import annotations

import json
import stat
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import setup_antigravity_mcp as mcp_setup  # noqa: E402


class TestSetupAntigravityMcp(unittest.TestCase):
    def test_validate_lan_host_accepts_private_and_local(self) -> None:
        self.assertEqual(mcp_setup.validate_lan_host("192.168.1.25"), "192.168.1.25")
        self.assertEqual(mcp_setup.validate_lan_host("10.0.0.8"), "10.0.0.8")
        self.assertEqual(mcp_setup.validate_lan_host("172.16.4.2"), "172.16.4.2")
        self.assertEqual(mcp_setup.validate_lan_host("127.0.0.1"), "127.0.0.1")
        self.assertEqual(mcp_setup.validate_lan_host("localhost"), "127.0.0.1")
        self.assertEqual(mcp_setup.validate_lan_host("iPhone-Duo.local"), "iPhone-Duo.local")

    def test_validate_lan_host_rejects_public_ip(self) -> None:
        with self.assertRaises(ValueError):
            mcp_setup.validate_lan_host("8.8.8.8")
        with self.assertRaises(ValueError):
            mcp_setup.validate_lan_host("1.1.1.1")
        with self.assertRaises(ValueError):
            mcp_setup.validate_lan_host("example.com")

    def test_validate_api_key_rules(self) -> None:
        key = mcp_setup.generate_api_key()
        self.assertGreaterEqual(len(key), 24)
        self.assertEqual(mcp_setup.validate_api_key(key), key)
        with self.assertRaises(ValueError):
            mcp_setup.validate_api_key("short")
        with self.assertRaises(ValueError):
            mcp_setup.validate_api_key("bad@key-with-at-sign-123456")

    def test_merge_preserves_existing_servers_and_writes_0600(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            cfg = Path(td) / "mcp_config.json"
            mod_dir = Path(td) / "mods"
            cfg.write_text(
                json.dumps({"mcpServers": {"existing-tool": {"command": "echo"}}}),
                encoding="utf-8",
            )
            rc = mcp_setup.main(
                [
                    "--target",
                    "both",
                    "--iphone-ip",
                    "192.168.1.42",
                    "--iphone-key",
                    "iPhoneTestSecretKey_1234567890",
                    "--mac-key",
                    "MacTestSecretKey_1234567890123",
                    "--config-path",
                    str(cfg),
                    "--write-private-modules-dir",
                    str(mod_dir),
                ]
            )
            self.assertEqual(rc, 0)
            data = json.loads(cfg.read_text(encoding="utf-8"))
            self.assertIn("existing-tool", data["mcpServers"])
            self.assertEqual(
                data["mcpServers"]["surge-iphone"]["serverUrl"],
                "http://192.168.1.42:6171/v1/mcp",
            )
            self.assertEqual(
                data["mcpServers"]["surge-iphone"]["headers"]["X-Key"],
                "iPhoneTestSecretKey_1234567890",
            )
            self.assertEqual(
                data["mcpServers"]["surge-mac"]["serverUrl"],
                "http://127.0.0.1:6171/v1/mcp",
            )
            self.assertTrue((cfg.parent / "mcp_config.json.bak").exists())
            mode = stat.S_IMODE(cfg.stat().st_mode)
            self.assertEqual(mode, 0o600)

            iphone_mod = (mod_dir / "SurgeMCP-iPhoneDuo.sgmodule").read_text(encoding="utf-8")
            mac_mod = (mod_dir / "SurgeMCP-Mac.sgmodule").read_text(encoding="utf-8")
            self.assertIn("http-api = iPhoneTestSecretKey_1234567890@0.0.0.0:6171", iphone_mod)
            self.assertIn("http-api-mcp = true", iphone_mod)
            self.assertIn("http-api = MacTestSecretKey_1234567890123@127.0.0.1:6171", mac_mod)

    def test_dry_run_does_not_write(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            cfg = Path(td) / "mcp_config.json"
            rc = mcp_setup.main(
                [
                    "--target",
                    "mac",
                    "--config-path",
                    str(cfg),
                    "--dry-run",
                ]
            )
            self.assertEqual(rc, 0)
            self.assertFalse(cfg.exists())


if __name__ == "__main__":
    unittest.main(verbosity=2)

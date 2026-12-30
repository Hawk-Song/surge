#!/usr/bin/env python3
"""
One-click Antigravity MCP setup tool for Surge 6 (iPhone Duo / iOS & macOS).

Generates strong random HTTP API keys and safely merges Streamable HTTP MCP entries
into Antigravity's `mcp_config.json` (`~/.gemini/config/mcp_config.json` by default)
without clobbering existing MCP servers.

Supports:
  - `--target iphone` : Connect Antigravity (App / CLI / IDE + Remote Control) to Surge iOS 6 on iPhone Duo over LAN Wi-Fi
  - `--target mac`    : Connect local Antigravity to Surge Mac 6 on loopback (127.0.0.1)
  - `--target both`   : Configure both `surge-iphone` and `surge-mac` with independent random keys

SECURITY:
  - Refuses public/non-LAN IPs by default (Surge HTTP API grants full control and must never be exposed publicly).
  - Writes config & optional private `.sgmodule` files with mode 0600 on POSIX systems.
  - Never commits or places secrets inside tracked repository paths.
"""

from __future__ import annotations

import argparse
import datetime as dt
import ipaddress
import json
import os
import re
import secrets
import shutil
import stat
import sys
import tempfile
from pathlib import Path
from typing import Any

DEFAULT_GLOBAL_CONFIG = Path.home() / ".gemini" / "config" / "mcp_config.json"
DEFAULT_PORT = 6171
DEFAULT_TIMEOUT_SECONDS = 180
MIN_KEY_LENGTH = 16
LOCAL_HOSTNAME_RE = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.local$", re.IGNORECASE)
SAFE_KEY_RE = re.compile(r"^[A-Za-z0-9._~-]{16,128}$")


def generate_api_key() -> str:
    """Generate a 32-char URL-safe random key compatible with Surge http-api syntax."""
    return secrets.token_urlsafe(24)


def validate_api_key(key: str, *, allow_weak: bool = False) -> str:
    cleaned = key.strip()
    if not cleaned:
        raise ValueError("API key cannot be empty.")
    if any(ch in cleaned for ch in ("@", " ", "\t", "\r", "\n", ":", '"', "'")):
        raise ValueError("API key must not contain whitespace, quotes, '@', or ':'.")
    if not allow_weak and len(cleaned) < MIN_KEY_LENGTH:
        raise ValueError(f"API key must be at least {MIN_KEY_LENGTH} characters (pass --allow-weak-key to override).")
    return cleaned


def validate_lan_host(host: str, *, allow_non_lan: bool = False) -> str:
    """Validate that the Surge target host is a loopback, private LAN IP, or mDNS `.local` name."""
    cleaned = host.strip()
    if not cleaned:
        raise ValueError("Host/IP cannot be empty.")
    if cleaned.lower() == "localhost":
        return "127.0.0.1"
    if LOCAL_HOSTNAME_RE.match(cleaned):
        return cleaned

    try:
        ip = ipaddress.ip_address(cleaned)
    except ValueError as exc:
        if allow_non_lan:
            return cleaned
        raise ValueError(
            f"Invalid LAN host {cleaned!r}. Provide a private LAN IPv4 (e.g. 192.168.1.20), "
            "loopback IP, or `.local` hostname."
        ) from exc

    is_safe_local = ip.is_private or ip.is_loopback or ip.is_link_local
    if not is_safe_local and not allow_non_lan:
        raise ValueError(
            f"Refusing non-LAN IP {cleaned!r}: Surge HTTP API / MCP grants full engine control and "
            "must NOT be exposed to the public internet (Surge iOS also restricts 0.0.0.0 to local Wi-Fi)."
        )
    return str(ip)


def validate_port(port: int) -> int:
    if not (1 <= port <= 65535):
        raise ValueError(f"Port must be between 1 and 65535, got {port}.")
    return port


def format_host_port(host: str, port: int) -> str:
    try:
        ip = ipaddress.ip_address(host)
        if ip.version == 6:
            return f"[{host}]:{port}"
    except ValueError:
        pass
    return f"{host}:{port}"


def build_mcp_server_entry(
    host: str,
    port: int,
    api_key: str,
    *,
    use_tls: bool = False,
    timeout_seconds: int = DEFAULT_TIMEOUT_SECONDS,
) -> dict[str, Any]:
    scheme = "https" if use_tls else "http"
    return {
        "serverUrl": f"{scheme}://{format_host_port(host, port)}/v1/mcp",
        "headers": {
            "X-Key": api_key,
        },
        "timeoutSeconds": timeout_seconds,
    }


def render_private_sgmodule(
    *,
    device_label: str,
    api_key: str,
    listen_ip: str,
    port: int,
    use_tls: bool,
) -> str:
    today = dt.date.today().isoformat()
    tls_str = "true" if use_tls else "false"
    return "\n".join(
        [
            f"#!name=Surge 6 MCP Server（本机私有 · {device_label}）",
            f"#!desc=由 tools/setup_antigravity_mcp.py 生成的设备私有 MCP 开关模块（含强随机密钥，严禁上传或提交至公开 Git 仓库）。用完建议关闭开关。",
            "#!category=调试工具",
            f"#!date={today}",
            "",
            "[General]",
            f"http-api = {api_key}@{listen_ip}:{port}",
            "http-api-mcp = true",
            f"http-api-tls = {tls_str}",
            "",
        ]
    )


def merge_mcp_config(existing: dict[str, Any] | None, updates: dict[str, dict[str, Any]]) -> dict[str, Any]:
    merged: dict[str, Any] = dict(existing) if isinstance(existing, dict) else {}
    servers = merged.get("mcpServers")
    if not isinstance(servers, dict):
        servers = {}
    else:
        servers = dict(servers)
    for name, cfg in updates.items():
        servers[name] = cfg
    merged["mcpServers"] = servers
    return merged


def load_existing_json(path: Path) -> dict[str, Any]:
    if not path.exists():
        return {}
    raw = path.read_text(encoding="utf-8").strip()
    if not raw:
        return {}
    data = json.loads(raw)
    if not isinstance(data, dict):
        raise ValueError(f"Existing config {path} is not a JSON object.")
    return data


def atomic_write_secret_file(path: Path, content: str, *, make_backup: bool = False) -> Path | None:
    """Write text atomically with restrictive 0600 permissions on POSIX."""
    path.parent.mkdir(parents=True, exist_ok=True)
    backup_path: Path | None = None
    if make_backup and path.exists():
        backup_path = path.with_name(path.name + ".bak")
        shutil.copy2(path, backup_path)
        try:
            os.chmod(backup_path, stat.S_IRUSR | stat.S_IWUSR)
        except OSError:
            pass

    fd, tmp_name = tempfile.mkstemp(prefix=f".{path.name}.", dir=str(path.parent))
    tmp_path = Path(tmp_name)
    try:
        try:
            os.chmod(fd, stat.S_IRUSR | stat.S_IWUSR)
        except OSError:
            pass
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(content)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp_path, path)
    except Exception:
        try:
            tmp_path.unlink(missing_ok=True)
        except OSError:
            pass
        raise
    return backup_path


def format_agy_cli_command(name: str, entry: dict[str, Any]) -> str:
    url = entry["serverUrl"]
    key = entry["headers"]["X-Key"]
    return f'agy mcp add --type http -H "X-Key: {key}" {name} {url}'


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(
        description="Configure Surge 6 native MCP Server (/v1/mcp) for Google Antigravity (iPhone Duo / Mac)."
    )
    p.add_argument(
        "--target",
        choices=("iphone", "mac", "both"),
        default="iphone",
        help="Which Surge instance(s) to register in Antigravity (default: iphone).",
    )
    p.add_argument(
        "--iphone-ip",
        default="",
        help="LAN IPv4 or .local hostname of your iPhone Duo on the same Wi-Fi (e.g. 192.168.1.25).",
    )
    p.add_argument("--iphone-port", type=int, default=DEFAULT_PORT, help=f"Surge iOS HTTP API port (default: {DEFAULT_PORT}).")
    p.add_argument("--mac-port", type=int, default=DEFAULT_PORT, help=f"Surge Mac HTTP API port (default: {DEFAULT_PORT}).")
    p.add_argument("--iphone-key", default="", help="Custom API key for iPhone Surge (auto-generated if omitted).")
    p.add_argument("--mac-key", default="", help="Custom API key for Mac Surge (auto-generated if omitted).")
    p.add_argument(
        "--tls",
        action="store_true",
        help="Use HTTPS (http-api-tls = true). Client must trust Surge MITM CA (NODE_EXTRA_CA_CERTS).",
    )
    p.add_argument(
        "--timeout",
        type=int,
        default=DEFAULT_TIMEOUT_SECONDS,
        help=f"Antigravity MCP timeoutSeconds (default: {DEFAULT_TIMEOUT_SECONDS}).",
    )
    p.add_argument(
        "--config-path",
        type=Path,
        default=DEFAULT_GLOBAL_CONFIG,
        help=f"Path to Antigravity mcp_config.json (default: {DEFAULT_GLOBAL_CONFIG}).",
    )
    p.add_argument(
        "--workspace-config",
        action="store_true",
        help="Write to ./.agents/mcp_config.json (gitignored) instead of global ~/.gemini/config/mcp_config.json.",
    )
    p.add_argument(
        "--write-private-modules-dir",
        type=Path,
        default=None,
        help="Optional directory (e.g. ~/Desktop) to emit ready-to-import private SurgeMCP-*.sgmodule file(s).",
    )
    p.add_argument("--dry-run", action="store_true", help="Print resulting configuration without writing any files.")
    p.add_argument("--allow-non-lan", action="store_true", help="Allow non-LAN host/IP (NOT recommended).")
    p.add_argument("--allow-weak-key", action="store_true", help="Allow API keys shorter than 16 chars (NOT recommended).")
    return p.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    config_path = Path(".agents/mcp_config.json") if args.workspace_config else args.config_path.expanduser()

    updates: dict[str, dict[str, Any]] = {}
    module_specs: list[dict[str, Any]] = []

    if args.target in ("iphone", "both"):
        if not args.iphone_ip:
            print(
                "❌ Error: --iphone-ip is required when --target is 'iphone' or 'both' "
                "(find it in iPhone Settings -> Wi-Fi -> IP Address, e.g. 192.168.1.25).",
                file=sys.stderr,
            )
            return 2
        iphone_host = validate_lan_host(args.iphone_ip, allow_non_lan=args.allow_non_lan)
        iphone_port = validate_port(args.iphone_port)
        iphone_key = (
            validate_api_key(args.iphone_key, allow_weak=args.allow_weak_key)
            if args.iphone_key
            else generate_api_key()
        )
        updates["surge-iphone"] = build_mcp_server_entry(
            iphone_host,
            iphone_port,
            iphone_key,
            use_tls=args.tls,
            timeout_seconds=args.timeout,
        )
        module_specs.append(
            {
                "filename": "SurgeMCP-iPhoneDuo.sgmodule",
                "device_label": "iPhone Duo",
                "api_key": iphone_key,
                "listen_ip": "0.0.0.0",
                "port": iphone_port,
                "server_name": "surge-iphone",
                "endpoint": updates["surge-iphone"]["serverUrl"],
            }
        )

    if args.target in ("mac", "both"):
        mac_port = validate_port(args.mac_port)
        mac_key = (
            validate_api_key(args.mac_key, allow_weak=args.allow_weak_key)
            if args.mac_key
            else generate_api_key()
        )
        updates["surge-mac"] = build_mcp_server_entry(
            "127.0.0.1",
            mac_port,
            mac_key,
            use_tls=args.tls,
            timeout_seconds=args.timeout,
        )
        module_specs.append(
            {
                "filename": "SurgeMCP-Mac.sgmodule",
                "device_label": "Mac",
                "api_key": mac_key,
                "listen_ip": "127.0.0.1",
                "port": mac_port,
                "server_name": "surge-mac",
                "endpoint": updates["surge-mac"]["serverUrl"],
            }
        )

    existing = load_existing_json(config_path) if config_path.exists() else {}
    merged = merge_mcp_config(existing, updates)
    rendered_json = json.dumps(merged, indent=2, ensure_ascii=False) + "\n"

    if args.dry_run:
        print(f"🔎 [DRY RUN] Target Antigravity MCP config: {config_path}")
        print(json.dumps({"mcpServers": updates}, indent=2, ensure_ascii=False))
    else:
        backup = atomic_write_secret_file(config_path, rendered_json, make_backup=True)
        print(f"✅ Updated Antigravity MCP config: {config_path} (chmod 0600)")
        if backup:
            print(f"   Backup saved to: {backup}")

    if args.write_private_modules_dir is not None:
        out_dir = args.write_private_modules_dir.expanduser()
        for spec in module_specs:
            mod_text = render_private_sgmodule(
                device_label=spec["device_label"],
                api_key=spec["api_key"],
                listen_ip=spec["listen_ip"],
                port=spec["port"],
                use_tls=args.tls,
            )
            mod_path = out_dir / spec["filename"]
            if args.dry_run:
                print(f"\n🔎 [DRY RUN] Would write private module: {mod_path}")
            else:
                atomic_write_secret_file(mod_path, mod_text)
                print(f"✅ Wrote private Surge module (chmod 0600, NEVER commit!): {mod_path}")

    print("\n================ 下一步：在 Surge 6 中填入参数并开启 ================")
    for spec in module_specs:
        print(f"\n📱/💻 [{spec['device_label']}] -> MCP Server ID: `{spec['server_name']}`")
        print(f"   Endpoint  : {spec['endpoint']}")
        print(f"   api_key   : {spec['api_key']}")
        print(f"   listen_ip : {spec['listen_ip']}")
        print(f"   port      : {spec['port']}")
        print(f"   enable_tls: {'true' if args.tls else 'false'}")
        print("   导入参数化公开模块 URL:")
        print("     https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/debug/SurgeMCPServer.sgmodule")
        print("   等效 Antigravity CLI 命令:")
        print(f"     {format_agy_cli_command(spec['server_name'], updates[spec['server_name']])}")

    print("\n================ 验证与安全建议 ================")
    print("1. 在 Antigravity CLI 运行 `/mcp` 或 `agy mcp list`（或在 Antigravity App -> Plugins -> Installed -> MCP Servers）查看连接状态。")
    print("2. 若在 iPhone Duo 上通过 Antigravity Mobile 远程使用，请在 Mac/电脑端开启 Settings -> Environments -> Remote Control 并扫码配对。")
    print("3. 权限安全：Antigravity 默认对未授权 MCP 工具采用 Ask 审批模式；建议保持破坏性工具（stop / replace_profile_section）为 Ask。")
    print("4. 调试结束后，在 Surge「模块」中一键关闭 `Surge 6 MCP Server` 开关即可立即停用监听。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

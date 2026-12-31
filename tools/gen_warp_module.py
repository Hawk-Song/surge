#!/usr/bin/env python3
"""
Generate a device-local private Surge .sgmodule for Cloudflare WARP WireGuard.

The generated module provides a `[WireGuard cloudflare-warp]` section that
overrides the secret-free placeholder in `Surge-AdBlock-US.conf` cleanly while
keeping `Surge-AdBlock-US.conf` managed (#!MANAGED-CONFIG) and public-repo safe.

Two modes are supported:
  1. Direct free Cloudflare WARP registration (default / --register):
     python3 tools/gen_warp_module.py --device iPhone -o ~/Desktop/CloudflareWARP-iPhone.sgmodule
  2. Convert an existing wgcf profile (offline / future-proof):
     python3 tools/gen_warp_module.py --from-wgcf wgcf-profile.conf --device Mac -o ~/Desktop/CloudflareWARP-Mac.sgmodule

SECURITY: Never commit generated CloudflareWARP-*.sgmodule files or wgcf-account.toml
to a public Git repository. Each device (iPhone / Mac) should generate its own keypair.
"""

from __future__ import annotations

import argparse
import base64
import datetime as dt
import http.client
import json
import os
import re
import shutil
import ssl
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any

WARP_API_HOST = "api.cloudflareclient.com"
WARP_API_VERSION = "v0a5641"
WARP_USER_AGENT = "1.1.1.1/6.38.9-5641 (Android 16.0.0)"
WARP_CLIENT_VERSION = "a-6.38.9-5641"
WARP_DEFAULT_PUBLIC_KEY = "bmXOC+F1FxEMF9dyiK2H5/1SUtzH0JuVo51h2wPfgyo="
WARP_DEFAULT_ENDPOINT = "engage.cloudflareclient.com:2408"
WARP_DEFAULT_MTU = 1280
WARP_DEFAULT_DNS_V4 = ("1.1.1.1", "1.0.0.1")
WARP_DEFAULT_DNS_V6 = ("2606:4700:4700::1111", "2606:4700:4700::1001")
SECTION_NAME = "cloudflare-warp"


def generate_x25519_keypair() -> tuple[str, str]:
    """Generate a WireGuard-compatible X25519 (private_b64, public_b64) keypair."""
    # Prefer Python cryptography if installed (fast, no subprocess).
    try:
        from cryptography.hazmat.primitives import serialization
        from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey

        priv = X25519PrivateKey.generate()
        priv_raw = priv.private_bytes(
            encoding=serialization.Encoding.Raw,
            format=serialization.PrivateFormat.Raw,
            encryption_algorithm=serialization.NoEncryption(),
        )
        pub_raw = priv.public_key().public_bytes(
            encoding=serialization.Encoding.Raw,
            format=serialization.PublicFormat.Raw,
        )
        return (
            base64.b64encode(priv_raw).decode("ascii"),
            base64.b64encode(pub_raw).decode("ascii"),
        )
    except ImportError:
        pass

    # Fallback 1: `wg genkey` / `wg pubkey` if wireguard-tools is installed.
    wg_bin = shutil.which("wg")
    if wg_bin:
        priv_b64 = subprocess.check_output([wg_bin, "genkey"], text=True).strip()
        pub_b64 = subprocess.check_output([wg_bin, "pubkey"], input=priv_b64 + "\n", text=True).strip()
        return priv_b64, pub_b64

    # Fallback 2: OpenSSL >= 1.1.1 (preinstalled on macOS/Linux).
    openssl_bin = shutil.which("openssl")
    if openssl_bin:
        with tempfile.TemporaryDirectory() as td:
            pem = Path(td) / "x25519.pem"
            subprocess.check_call(
                [openssl_bin, "genpkey", "-algorithm", "X25519", "-out", str(pem)],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            priv_der = subprocess.check_output(
                [openssl_bin, "pkey", "-in", str(pem), "-outform", "DER"],
                stderr=subprocess.DEVNULL,
            )
            pub_der = subprocess.check_output(
                [openssl_bin, "pkey", "-in", str(pem), "-pubout", "-outform", "DER"],
                stderr=subprocess.DEVNULL,
            )
            # X25519 PKCS#8 DER ends with the 32-byte raw private key; SPKI DER ends with 32-byte raw public key.
            return (
                base64.b64encode(priv_der[-32:]).decode("ascii"),
                base64.b64encode(pub_der[-32:]).decode("ascii"),
            )

    raise RuntimeError(
        "No X25519 generator available. Install `cryptography`, `wireguard-tools`, or `openssl`."
    )


def decode_client_id(raw_client_id: str | None) -> str | None:
    """
    Convert Cloudflare WARP `client_id` into Surge's `d1/d2/d3` decimal notation.

    Accepts:
      - 4-char Base64 (e.g. 'Uwy7' -> '83/12/235')
      - 6-char hex (e.g. '530ceb' -> '83/12/235')
      - slash-separated 3 decimals (e.g. '83/12/235')
      - comma/bracket list (e.g. '[83, 12, 235]')
    """
    if not raw_client_id:
        return None
    val = raw_client_id.strip()
    if not val:
        return None

    # Slash-separated decimals
    if re.fullmatch(r"\d{1,3}/\d{1,3}/\d{1,3}", val):
        parts = [int(p) for p in val.split("/")]
        if all(0 <= p <= 255 for p in parts):
            return f"{parts[0]}/{parts[1]}/{parts[2]}"
        raise ValueError(f"client_id octets out of range (0-255): {val}")

    # Bracket or comma list of 3 integers
    m_list = re.fullmatch(r"\[?\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\]?", val)
    if m_list:
        parts = [int(m_list.group(i)) for i in (1, 2, 3)]
        if all(0 <= p <= 255 for p in parts):
            return f"{parts[0]}/{parts[1]}/{parts[2]}"
        raise ValueError(f"client_id octets out of range (0-255): {val}")

    # 6-char hex (with optional 0x prefix)
    hex_candidate = val[2:] if val.lower().startswith("0x") else val
    if re.fullmatch(r"[0-9a-fA-F]{6}", hex_candidate):
        raw = bytes.fromhex(hex_candidate)
        return f"{raw[0]}/{raw[1]}/{raw[2]}"

    # 4-char Base64 representing 3 bytes (Cloudflare API format)
    try:
        padded = val + ("=" * (-len(val) % 4))
        raw = base64.b64decode(padded, validate=True)
        if len(raw) == 3:
            return f"{raw[0]}/{raw[1]}/{raw[2]}"
    except Exception:
        pass

    raise ValueError(f"Unsupported Cloudflare WARP client_id format: {val!r}")


def strip_cidr(addr: str | None) -> str | None:
    if not addr:
        return None
    s = addr.strip()
    if not s:
        return None
    return s.split("/", 1)[0].strip()


def normalize_endpoint(endpoint: str | None) -> str:
    if not endpoint or not endpoint.strip():
        return WARP_DEFAULT_ENDPOINT
    ep = endpoint.strip()
    # Cloudflare API sometimes returns `engage.cloudflareclient.com:0` -> default UDP 2408.
    if ep.endswith(":0"):
        return ep[:-2] + ":2408"
    if ":" not in ep:
        return f"{ep}:2408"
    return ep


def register_warp_device(
    device_model: str = "PC",
    timeout: int = 15,
) -> dict[str, Any]:
    """Register a fresh anonymous free Cloudflare WARP WireGuard device."""
    priv_b64, pub_b64 = generate_x25519_keypair()
    tos = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")

    payload = json.dumps(
        {
            "fcm_token": "",
            "install_id": "",
            "key": pub_b64,
            "locale": "en_US",
            "model": device_model,
            "tos": tos,
            "serial_number": "",
            "os_version": "16.0.0",
            "key_type": "curve25519",
            "tunnel_type": "wireguard",
        }
    ).encode("utf-8")

    # Match wgcf v2.3.1 TLS 1.2 + cipher preference for api.cloudflareclient.com
    ctx = ssl.create_default_context()
    ctx.minimum_version = ssl.TLSVersion.TLSv1_2
    ctx.maximum_version = ssl.TLSVersion.TLSv1_2
    try:
        ctx.set_ciphers("ECDHE-ECDSA-AES256-GCM-SHA384:ECDHE-RSA-AES256-GCM-SHA384")
    except ssl.SSLError:
        pass

    conn = http.client.HTTPSConnection(WARP_API_HOST, 443, timeout=timeout, context=ctx)
    try:
        conn.request(
            "POST",
            f"/{WARP_API_VERSION}/reg",
            body=payload,
            headers={
                "Host": WARP_API_HOST,
                "User-Agent": WARP_USER_AGENT,
                "CF-Client-Version": WARP_CLIENT_VERSION,
                "Content-Type": "application/json; charset=UTF-8",
                "Connection": "Keep-Alive",
            },
        )
        resp = conn.getresponse()
        raw_body = resp.read()
    finally:
        conn.close()

    if resp.status != 200:
        snippet = raw_body.decode("utf-8", errors="replace")[:300]
        raise RuntimeError(
            f"Cloudflare WARP registration failed (HTTP {resp.status}): {snippet}\n"
            "Tip: You can also run `wgcf register && wgcf generate` and convert it with "
            "`python3 tools/gen_warp_module.py --from-wgcf wgcf-profile.conf`."
        )

    data = json.loads(raw_body.decode("utf-8"))
    cfg = data.get("config") or {}
    iface = (cfg.get("interface") or {}).get("addresses") or {}
    peers = cfg.get("peers") or []
    peer0 = peers[0] if peers else {}
    ep_obj = peer0.get("endpoint") or {}
    ep_host = ep_obj.get("host") or ep_obj.get("v4") or ep_obj.get("v6") or WARP_DEFAULT_ENDPOINT

    return {
        "device_id": data.get("id", ""),
        "private_key": priv_b64,
        "public_key": peer0.get("public_key") or WARP_DEFAULT_PUBLIC_KEY,
        "self_ip": strip_cidr(iface.get("v4")) or "172.16.0.2",
        "self_ip_v6": strip_cidr(iface.get("v6")),
        "client_id": decode_client_id(cfg.get("client_id")),
        "endpoint": normalize_endpoint(ep_host),
        "mtu": WARP_DEFAULT_MTU,
    }


def parse_wgcf_profile(text: str, client_id_override: str | None = None) -> dict[str, Any]:
    """Parse a WireGuard `.conf` produced by `wgcf generate` into WARP fields."""
    section: str | None = None
    priv_key: str | None = None
    pub_key: str | None = None
    self_ip: str | None = None
    self_ip_v6: str | None = None
    endpoint: str | None = None
    mtu: int = WARP_DEFAULT_MTU
    client_id_raw: str | None = None

    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or line.startswith(";"):
            continue
        if line.startswith("[") and line.endswith("]"):
            section = line[1:-1].strip().lower()
            continue
        if "=" not in line:
            continue
        k, v = [p.strip() for p in line.split("=", 1)]
        kl = k.lower()
        if section == "interface":
            if kl == "privatekey":
                priv_key = v
            elif kl == "address":
                for token in v.split(","):
                    addr = strip_cidr(token)
                    if not addr:
                        continue
                    if ":" in addr:
                        self_ip_v6 = addr
                    else:
                        self_ip = addr
            elif kl == "mtu":
                try:
                    mtu = max(576, min(1420, int(v)))
                except ValueError:
                    pass
        elif section == "peer":
            if kl == "publickey":
                pub_key = v
            elif kl == "endpoint":
                endpoint = v
            elif kl in ("reserved", "client-id", "client_id"):
                client_id_raw = v

    if not priv_key:
        raise ValueError("Missing PrivateKey in [Interface] section of WireGuard profile")

    return {
        "private_key": priv_key,
        "public_key": pub_key or WARP_DEFAULT_PUBLIC_KEY,
        "self_ip": self_ip or "172.16.0.2",
        "self_ip_v6": self_ip_v6,
        "client_id": decode_client_id(client_id_override or client_id_raw),
        "endpoint": normalize_endpoint(endpoint),
        "mtu": mtu,
    }


def render_sgmodule(
    cfg: dict[str, Any],
    *,
    device_label: str = "iPhone",
    keystore_name: str | None = None,
    endpoint_override: str | None = None,
    mtu_override: int | None = None,
    prefer_ipv6: bool = False,
) -> str:
    """Render a Surge `.sgmodule` overriding `[WireGuard cloudflare-warp]`."""
    self_ip = strip_cidr(cfg.get("self_ip")) or "172.16.0.2"
    self_ip_v6 = strip_cidr(cfg.get("self_ip_v6"))
    pub_key = (cfg.get("public_key") or WARP_DEFAULT_PUBLIC_KEY).strip()
    endpoint = normalize_endpoint(endpoint_override or cfg.get("endpoint"))
    mtu = mtu_override if mtu_override is not None else int(cfg.get("mtu") or WARP_DEFAULT_MTU)
    if not (576 <= mtu <= 1420):
        raise ValueError(f"MTU must be between 576 and 1420, got {mtu}")

    client_id = decode_client_id(cfg.get("client_id"))

    dns_entries = list(WARP_DEFAULT_DNS_V4)
    if self_ip_v6:
        dns_entries.extend(WARP_DEFAULT_DNS_V6)
    dns_line = ", ".join(dns_entries)

    peer_parts = [
        f"public-key = {pub_key}",
        'allowed-ips = "0.0.0.0/0, ::/0"',
        f"endpoint = {endpoint}",
    ]
    if client_id:
        peer_parts.append(f"client-id = {client_id}")
    peer_line = f"peer = ({', '.join(peer_parts)})"

    lines = [
        f"#!name=Cloudflare WARP 私有密钥 ({device_label})",
        f"#!desc=为 Surge-AdBlock-US.conf 的「☁️ Cloudflare WARP」提供 {device_label} 专属 WireGuard 凭据（本机私有，切勿上传公开仓库）。",
        "#!category=Privacy",
        "",
        f"[WireGuard {SECTION_NAME}]",
    ]
    if keystore_name:
        lines.append(f"private-key-keystore-name = {keystore_name}")
    else:
        priv = (cfg.get("private_key") or "").strip()
        if not priv:
            raise ValueError("Missing private_key when keystore_name is not specified")
        lines.append(f"private-key = {priv}")

    lines.append(f"self-ip = {self_ip}")
    if self_ip_v6:
        lines.append(f"self-ip-v6 = {self_ip_v6}")
    lines.append(f"dns-server = {dns_line}")
    if prefer_ipv6 and self_ip_v6:
        lines.append("prefer-ipv6 = true")
    lines.append(f"mtu = {mtu}")
    lines.append(peer_line)
    lines.append("")
    return "\n".join(lines)


def build_arg_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        description="Generate a private local Surge .sgmodule for Cloudflare WARP WireGuard."
    )
    src = p.add_mutually_exclusive_group()
    src.add_argument(
        "--register",
        action="store_true",
        help="Register a fresh free Cloudflare WARP WireGuard device via Cloudflare API (default).",
    )
    src.add_argument(
        "--from-wgcf",
        type=Path,
        metavar="WGCF_CONF",
        help="Convert an existing wgcf-profile.conf (offline, no API call).",
    )
    p.add_argument(
        "--client-id",
        default=None,
        help="Optional Cloudflare client_id (Base64 / hex / d1/d2/d3) when converting from wgcf.",
    )
    p.add_argument(
        "--device",
        default="iPhone",
        help="Device label shown in module #!name (e.g. iPhone, Mac). Default: iPhone",
    )
    p.add_argument(
        "--endpoint",
        default=None,
        help=f"Override WireGuard peer endpoint (default: {WARP_DEFAULT_ENDPOINT}; alt ports: 500, 1701, 4500).",
    )
    p.add_argument(
        "--mtu",
        type=int,
        default=None,
        help=f"Override tunnel MTU (576-1420, default: {WARP_DEFAULT_MTU}).",
    )
    p.add_argument(
        "--keystore",
        nargs="?",
        const="cloudflare-warp-key",
        default=None,
        metavar="KEY_NAME",
        help="Emit private-key-keystore-name=<KEY_NAME> (Surge 6.1+) and print raw private key to stderr instead of embedding it.",
    )
    p.add_argument(
        "--prefer-ipv6",
        action="store_true",
        help="Enable prefer-ipv6 = true inside [WireGuard cloudflare-warp].",
    )
    p.add_argument(
        "-o",
        "--output",
        type=Path,
        default=None,
        help="Write generated .sgmodule to path (0600 permissions) instead of stdout.",
    )
    return p


def main(argv: list[str] | None = None) -> int:
    parser = build_arg_parser()
    args = parser.parse_args(argv)

    if args.from_wgcf:
        cfg = parse_wgcf_profile(
            args.from_wgcf.read_text(encoding="utf-8"),
            client_id_override=args.client_id,
        )
    else:
        cfg = register_warp_device(device_model=args.device)
        if args.client_id:
            cfg["client_id"] = decode_client_id(args.client_id)

    module_text = render_sgmodule(
        cfg,
        device_label=args.device,
        keystore_name=args.keystore,
        endpoint_override=args.endpoint,
        mtu_override=args.mtu,
        prefer_ipv6=args.prefer_ipv6,
    )

    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        flags = os.O_WRONLY | os.O_CREAT | os.O_TRUNC
        fd = os.open(str(args.output), flags, 0o600)
        try:
            if hasattr(os, "fchmod"):
                os.fchmod(fd, 0o600)
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                fd = -1
                fh.write(module_text)
        finally:
            if fd >= 0:
                os.close(fd)
        print(f"Wrote private Surge WARP module to: {args.output}", file=sys.stderr)
    else:
        sys.stdout.write(module_text)

    if args.keystore:
        print(
            f"\n[Keystore] Add this WireGuard private key in Surge Keystore as `{args.keystore}`:\n"
            f"{cfg['private_key']}",
            file=sys.stderr,
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

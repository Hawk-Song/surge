#!/usr/bin/env python3
"""
Multi-layer security & backdoor auditor for mirrored Surge resources.

Audits:
  1. Universal integrity & Trojan Source (bidi/invisible Unicode, HTML/error pages, NUL bytes)
  2. DOMAIN-SET grammar, anti-injection, critical-domain DoS guard, line-drop anomaly guard
  3. RULE-SET grammar, anti-nested-include/policy-injection, critical-domain & anomaly guard
  4. .sgmodule strict section allowlist, [MITM] safety & allowlist, [Script] path/pattern scope
  5. JavaScript deep lexical & static backdoor audit via Node.js (tools/js_ast_audit.mjs)

Can be invoked standalone against the repository or against a staged sync directory.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_MANIFEST = REPO_ROOT / "tools" / "manifest.json"
JS_AUDIT_SCRIPT = REPO_ROOT / "tools" / "js_ast_audit.mjs"

# Trojan Source / hidden directional & zero-width control characters
FORBIDDEN_UNICODE_CODEPOINTS = {
    0x061C,  # ARABIC LETTER MARK
    0x200B,  # ZERO WIDTH SPACE
    0x200C,  # ZERO WIDTH NON-JOINER
    0x200D,  # ZERO WIDTH JOINER
    0x200E,  # LEFT-TO-RIGHT MARK
    0x200F,  # RIGHT-TO-LEFT MARK
    0x202A,  # LEFT-TO-RIGHT EMBEDDING
    0x202B,  # RIGHT-TO-LEFT EMBEDDING
    0x202C,  # POP DIRECTIONAL FORMATTING
    0x202D,  # LEFT-TO-RIGHT OVERRIDE
    0x202E,  # RIGHT-TO-LEFT OVERRIDE
    0x2066,  # LEFT-TO-RIGHT ISOLATE
    0x2067,  # RIGHT-TO-LEFT ISOLATE
    0x2068,  # FIRST STRONG ISOLATE
    0x2069,  # POP DIRECTIONAL ISOLATE
}
FORBIDDEN_UNICODE_RE = re.compile(r"[\u061C\u200B-\u200F\u202A-\u202E\u2066-\u2069]")

HTML_ERROR_RE = re.compile(
    r"(?:<!doctype\s+html|<html\b|<head\b|<body\b|<script\b|just a moment\.\.\.|attention required!\s*\|\s*cloudflare)",
    re.IGNORECASE,
)

# Valid Surge DOMAIN-SET entry: standard domain/subdomain OR leading-dot niche TLD (major TLDs blocked separately)
DOMAINSET_LINE_RE = re.compile(r"^(?:\.?[a-zA-Z0-9_*-]+(?:\.[a-zA-Z0-9_*-]+)+|\.[a-zA-Z0-9-]{2,})$")

FORBIDDEN_MAJOR_TLDS = {
    "com", "net", "org", "io", "gov", "edu", "mil", "int",
    "cn", "us", "uk", "de", "jp", "fr", "ca", "au", "hk", "tw", "sg",
    "co", "app", "dev", "me", "tv", "ai", "info", "biz", "cloud",
}

MITM_AUTH_LABEL_RE = re.compile(r"(?:^|\.)(?:login|auth|oauth|sso|signin|account|accounts)\.", re.IGNORECASE)

# Surge section header like [MITM], [Script], [General], [Host], etc.
SECTION_HEADER_RE = re.compile(r"^\s*\[([^\]]+)\]\s*$")
COMPOUND_SUBTYPE_RE = re.compile(r"\(\s*([A-Z0-9-]+)\s*,", re.IGNORECASE)
TRAILING_POLICY_RE = re.compile(r"\)\s*,\s*[A-Za-z]")
COMPOUND_RULE_POLICY_RE = re.compile(r"\)\s*,\s*([A-Za-z0-9_{}-]+)(?:\s*,.*)?$")
SUSPICIOUS_URL_OR_SCRIPT_RE = re.compile(r"(?:https?://|<script\b)", re.IGNORECASE)
INTERVAL_RE = re.compile(r"^(?:\d+|\{\{\{[A-Za-z0-9_]+\}\}\})$")
DATA_TYPE_RE = re.compile(r"\bdata-type\s*=\s*([A-Za-z0-9_-]+)", re.IGNORECASE)
DATA_QUOTED_RE = re.compile(r'\bdata\s*=\s*"([^"]*)"')

ALLOWED_RULESET_TYPES = {
    "DOMAIN",
    "DOMAIN-SUFFIX",
    "DOMAIN-KEYWORD",
    "DOMAIN-WILDCARD",
    "URL-REGEX",
    "IP-CIDR",
    "IP-CIDR6",
    "IP-ASN",
    "USER-AGENT",
    "AND",
    "OR",
    "NOT",
}

FORBIDDEN_RULESET_TYPES = {
    "RULE-SET",
    "DOMAIN-SET",
    "SCRIPT",
    "FINAL",
    "PROCESS-NAME",
    "SUBNET",
}

ALLOWED_COMPOUND_SUBTYPES = {
    "AND",
    "OR",
    "NOT",
    "PROTOCOL",
    "DEST-PORT",
    "SRC-IP",
    "DOMAIN",
    "DOMAIN-SUFFIX",
    "DOMAIN-KEYWORD",
    "DOMAIN-WILDCARD",
    "IP-CIDR",
    "IP-CIDR6",
    "USER-AGENT",
    "URL-REGEX",
}

ALLOWED_RULE_OPTIONS = {"no-resolve", "extended-matching", "pre-matching"}

BROAD_WILDCARD_HOST_RE = re.compile(
    r"^(?:\*|<all>|\*\.[a-z]{2,6}|\*\.(?:com|net|org|gov|edu|co)\.[a-z]{2})$",
    re.IGNORECASE,
)


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def count_non_comment_lines(text: str) -> int:
    total = 0
    for line in text.splitlines():
        s = line.strip()
        if not s or s[0] in ("#", ";") or s.startswith("//"):
            continue
        total += 1
    return total


def _check_universal_with_meta(
    path: Path,
    resource_type: str,
    allowed_inline_tags: list[str] | None = None,
) -> tuple[str | None, list[dict[str, str]], int, str]:
    findings: list[dict[str, str]] = []
    if not path.exists():
        findings.append(
            {"severity": "CRITICAL", "rule": "file-missing", "message": f"File does not exist: {path}"}
        )
        return None, findings, 0, ""

    raw = path.read_bytes()
    size = len(raw)
    if size == 0:
        findings.append({"severity": "CRITICAL", "rule": "file-empty", "message": "Downloaded file is empty"})
        return None, findings, 0, ""

    if b"\x00" in raw:
        findings.append(
            {"severity": "CRITICAL", "rule": "binary-nul-bytes", "message": "File contains NUL bytes (binary payload)"}
        )
        return None, findings, size, ""

    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError as exc:
        findings.append(
            {"severity": "CRITICAL", "rule": "invalid-utf8", "message": f"Invalid UTF-8 content: {exc}"}
        )
        return None, findings, size, ""

    sha = hashlib.sha256(raw).hexdigest()

    # Check HTML/error page masquerading as ruleset/module/script
    head_sample = text[:4096]
    if resource_type == "sgmodule" and allowed_inline_tags:
        for tag in allowed_inline_tags:
            head_sample = head_sample.replace(tag, "")
    if HTML_ERROR_RE.search(head_sample):
        findings.append(
            {
                "severity": "CRITICAL",
                "rule": "html-error-page",
                "message": "File appears to be an HTML/Cloudflare error page or contains <script> tags",
            }
        )

    # Check Trojan Source / hidden directional & zero-width Unicode characters (C-level regex + BOM scan)
    m_uni = FORBIDDEN_UNICODE_RE.search(text)
    bom_idx = text.find("\ufeff", 1)
    hit_idx = -1
    if m_uni is not None:
        hit_idx = m_uni.start()
    if bom_idx != -1 and (hit_idx == -1 or bom_idx < hit_idx):
        hit_idx = bom_idx
    if hit_idx != -1:
        cp = ord(text[hit_idx])
        line_no = text.count("\n", 0, hit_idx) + 1
        findings.append(
            {
                "severity": "CRITICAL",
                "rule": "trojan-source-unicode",
                "message": f"Forbidden hidden/bidi Unicode U+{cp:04X} at line {line_no}",
            }
        )

    return text, findings, size, sha


def check_universal(
    path: Path,
    resource_type: str,
    allowed_inline_tags: list[str] | None = None,
) -> tuple[str | None, list[dict[str, str]]]:
    text, findings, _, _ = _check_universal_with_meta(path, resource_type, allowed_inline_tags)
    return text, findings


def check_line_drop(
    text: str,
    res: dict[str, Any],
    baseline_path: Path | None,
    active_lines: int | None = None,
) -> list[dict[str, str]]:
    findings: list[dict[str, str]] = []
    if active_lines is None:
        active_lines = count_non_comment_lines(text)
    min_lines = res.get("min_lines")
    if min_lines is not None and active_lines < min_lines:
        findings.append(
            {
                "severity": "HIGH",
                "rule": "ruleset-too-small",
                "message": f"Active rule count ({active_lines}) is below minimum threshold ({min_lines})",
            }
        )

    max_drop_ratio = res.get("max_drop_ratio")
    if max_drop_ratio is not None and baseline_path and baseline_path.exists():
        old_text = baseline_path.read_text(encoding="utf-8", errors="replace")
        old_lines = count_non_comment_lines(old_text)
        if old_lines > 0 and active_lines < old_lines * (1.0 - max_drop_ratio):
            drop_pct = (1.0 - active_lines / old_lines) * 100.0
            findings.append(
                {
                    "severity": "HIGH",
                    "rule": "ruleset-sudden-drop",
                    "message": (
                        f"Active rule count dropped by {drop_pct:.1f}% "
                        f"({old_lines} -> {active_lines}, max allowed drop {max_drop_ratio * 100:.0f}%)"
                    ),
                }
            )
    return findings


def check_domainset(
    text: str,
    res: dict[str, Any],
    protected_domains: set[str],
    baseline_path: Path | None,
) -> tuple[list[dict[str, str]], dict[str, Any]]:
    active_lines = 0
    invalid_samples: list[str] = []
    section_hits: list[str] = []
    protected_hits: list[str] = []

    for line_no, raw_line in enumerate(text.splitlines(), 1):
        s = raw_line.strip()
        if not s or s[0] in ("#", ";") or s.startswith("//"):
            continue
        active_lines += 1

        if s[0] == "[" and SECTION_HEADER_RE.match(s):
            section_hits.append(f"L{line_no}: {s}")
            continue

        if "," in s or "://" in s or not DOMAINSET_LINE_RE.match(s):
            if len(invalid_samples) < 5:
                invalid_samples.append(f"L{line_no}: {s[:100]}")
            continue

        normalized = s.lstrip(".").lower()
        is_local_allowlist = (
            bool(res.get("allow_protected_domains"))
            and res.get("sync") is False
            and res.get("upstream") in ("local", "derived")
        )
        if "." not in normalized and normalized in FORBIDDEN_MAJOR_TLDS:
            protected_hits.append(f"L{line_no}: {s} (major TLD)")
        elif not is_local_allowlist and (
            normalized in protected_domains or (s.startswith("*.") and normalized[2:] in protected_domains)
        ):
            protected_hits.append(f"L{line_no}: {s}")

    findings = check_line_drop(text, res, baseline_path, active_lines=active_lines)

    if section_hits:
        findings.append(
            {
                "severity": "CRITICAL",
                "rule": "domainset-section-injection",
                "message": f"Injected Surge section header(s) in DOMAIN-SET: {section_hits[:3]}",
            }
        )
    if invalid_samples:
        findings.append(
            {
                "severity": "CRITICAL",
                "rule": "domainset-invalid-syntax",
                "message": f"Non-domain entries found in DOMAIN-SET: {invalid_samples}",
            }
        )
    if protected_hits:
        findings.append(
            {
                "severity": "CRITICAL",
                "rule": "domainset-protected-domain",
                "message": f"Protected critical domain(s) unexpectedly blocked: {protected_hits[:5]}",
            }
        )

    return findings, {"active_rules": active_lines}


def check_ruleset(
    text: str,
    res: dict[str, Any],
    protected_domains: set[str],
    baseline_path: Path | None,
) -> tuple[list[dict[str, str]], dict[str, Any]]:
    active_lines = 0
    invalid_samples: list[str] = []
    forbidden_hits: list[str] = []
    section_hits: list[str] = []
    protected_hits: list[str] = []
    policy_inject_hits: list[str] = []

    for line_no, raw_line in enumerate(text.splitlines(), 1):
        s = raw_line.strip()
        if not s or s[0] in ("#", ";") or s.startswith("//"):
            continue
        active_lines += 1

        if s[0] == "[" and SECTION_HEADER_RE.match(s):
            section_hits.append(f"L{line_no}: {s}")
            continue

        if "," not in s:
            if len(invalid_samples) < 5:
                invalid_samples.append(f"L{line_no}: {s[:100]}")
            continue

        rule_type, rest = s.split(",", 1)
        rule_type_up = rule_type.strip().upper()
        rest_clean = rest.strip()

        if rule_type_up in FORBIDDEN_RULESET_TYPES:
            forbidden_hits.append(f"L{line_no}: {s[:100]}")
            continue

        if rule_type_up not in ALLOWED_RULESET_TYPES:
            if len(invalid_samples) < 5:
                invalid_samples.append(f"L{line_no}: {s[:100]}")
            continue

        if rule_type_up in {"AND", "OR", "NOT"}:
            # Verify sub-rule tokens inside compound rules do not smuggle RULE-SET/SCRIPT
            sub_types = COMPOUND_SUBTYPE_RE.findall(rest_clean)
            bad_subs = [st for st in sub_types if st.upper() not in ALLOWED_COMPOUND_SUBTYPES]
            if bad_subs:
                forbidden_hits.append(f"L{line_no}: disallowed compound sub-rule {bad_subs} in {s[:100]}")
            # Ensure no trailing policy attached after closing parens
            if TRAILING_POLICY_RE.search(rest_clean):
                policy_inject_hits.append(f"L{line_no}: {s[:100]}")
        elif rule_type_up == "URL-REGEX":
            # URL-REGEX patterns themselves may contain commas (e.g. {1,3}); ensure not an obviously injected script
            if "script-path" in rest_clean.lower():
                forbidden_hits.append(f"L{line_no}: {s[:100]}")
        else:
            parts = [p.strip() for p in rest_clean.split(",")]
            value = parts[0]
            options = parts[1:]
            for opt in options:
                if opt.lower() not in ALLOWED_RULE_OPTIONS:
                    policy_inject_hits.append(f"L{line_no}: unexpected option/policy '{opt}' in {s[:100]}")
            if rule_type_up in {"DOMAIN", "DOMAIN-SUFFIX"}:
                v_low = value.lower().lstrip(".")
                if v_low in protected_domains:
                    protected_hits.append(f"L{line_no}: {s}")

    findings = check_line_drop(text, res, baseline_path, active_lines=active_lines)

    if section_hits:
        findings.append(
            {
                "severity": "CRITICAL",
                "rule": "ruleset-section-injection",
                "message": f"Injected Surge section header(s) in RULE-SET: {section_hits[:3]}",
            }
        )
    if forbidden_hits:
        findings.append(
            {
                "severity": "CRITICAL",
                "rule": "ruleset-forbidden-directive",
                "message": f"Forbidden directive(s) in RULE-SET (nested include/script): {forbidden_hits[:5]}",
            }
        )
    if policy_inject_hits:
        findings.append(
            {
                "severity": "CRITICAL",
                "rule": "ruleset-policy-injection",
                "message": f"Unexpected policy/option injected in RULE-SET: {policy_inject_hits[:5]}",
            }
        )
    if invalid_samples:
        findings.append(
            {
                "severity": "HIGH",
                "rule": "ruleset-invalid-syntax",
                "message": f"Unrecognized RULE-SET syntax: {invalid_samples}",
            }
        )
    if protected_hits:
        findings.append(
            {
                "severity": "CRITICAL",
                "rule": "ruleset-protected-domain",
                "message": f"Protected critical domain(s) blocked in RULE-SET: {protected_hits[:5]}",
            }
        )

    return findings, {"active_rules": active_lines}


def strip_inline_requirement(line: str) -> str:
    """Strip an unquoted trailing Surge line requirement directive (e.g. ' #!REQUIREMENT ...')."""
    in_quotes = False
    i = 0
    while i < len(line):
        ch = line[i]
        if ch == '"' and (i == 0 or line[i - 1] != "\\"):
            in_quotes = not in_quotes
        elif not in_quotes and i > 0 and line[i - 1].isspace() and line[i : i + 2] == "#!":
            return line[:i].rstrip()
        i += 1
    return line


def parse_script_kv(rhs: str) -> dict[str, str]:
    """Parse Surge [Script] comma-separated key=value parameters, respecting quotes."""
    rhs = strip_inline_requirement(rhs)
    params: dict[str, str] = {}
    items: list[str] = []
    buf: list[str] = []
    in_quotes = False
    i = 0
    while i < len(rhs):
        ch = rhs[i]
        if ch == '"' and (i == 0 or rhs[i - 1] != "\\"):
            in_quotes = not in_quotes
            buf.append(ch)
        elif ch == "," and not in_quotes:
            items.append("".join(buf).strip())
            buf = []
        else:
            buf.append(ch)
        i += 1
    if buf:
        items.append("".join(buf).strip())

    for item in items:
        if "=" in item:
            k, v = item.split("=", 1)
            params[k.strip().lower()] = v.strip().strip('"')
    return params


def check_sgmodule(
    text: str,
    res: dict[str, Any],
    mitm_forbidden_keywords: list[str],
    protected_domains: set[str] | None = None,
) -> tuple[list[dict[str, str]], dict[str, Any]]:
    protected_domains = protected_domains or set()
    findings: list[dict[str, str]] = []
    policy = res.get("policy", {})
    allowed_sections = set(policy.get("allowed_sections", []))
    allowed_mitm_exact = set(policy.get("allowed_mitm_hostnames", []))
    allowed_script_types = set(policy.get("allowed_script_types", []))
    allowed_script_paths = set(policy.get("allowed_script_paths", []))
    allowed_pattern_domains = policy.get("allowed_pattern_domains", [])
    allowed_icon_urls = set(policy.get("allowed_icon_urls", []))

    current_section: str | None = None
    sections_seen: list[str] = []
    mitm_hosts: list[str] = []
    script_entries: list[dict[str, str]] = []
    panel_script_refs: list[tuple[int, str, str]] = []

    for line_no, raw_line in enumerate(text.splitlines(), 1):
        s = raw_line.strip()
        if not s:
            continue
        if s.startswith("#!"):
            if s.lower().startswith("#!icon=") and allowed_icon_urls:
                icon_url = s.split("=", 1)[1].strip()
                if icon_url not in allowed_icon_urls:
                    findings.append(
                        {
                            "severity": "HIGH",
                            "rule": "sgmodule-unallowlisted-icon",
                            "message": f"Module #!icon points to unallowlisted URL '{icon_url}' at L{line_no}",
                        }
                    )
            continue
        if s.startswith("#") or s.startswith("//") or s.startswith(";"):
            continue

        sec_m = SECTION_HEADER_RE.match(s)
        if sec_m:
            current_section = sec_m.group(1).strip()
            sections_seen.append(current_section)
            if current_section not in allowed_sections:
                findings.append(
                    {
                        "severity": "CRITICAL",
                        "rule": "sgmodule-disallowed-section",
                        "message": f"Disallowed section '[{current_section}]' at L{line_no} (allowed: {sorted(allowed_sections)})",
                    }
                )
            continue

        if current_section is None:
            findings.append(
                {
                    "severity": "HIGH",
                    "rule": "sgmodule-orphan-line",
                    "message": f"Unexpected content outside any section at L{line_no}: {s[:100]}",
                }
            )
            continue

        if current_section == "General":
            if "=" not in s:
                findings.append(
                    {"severity": "HIGH", "rule": "sgmodule-general-syntax", "message": f"Invalid [General] line at L{line_no}"}
                )
                continue
            gkey, gval = [x.strip() for x in s.split("=", 1)]
            gkey_low = gkey.lower()
            allowed_general_keys = {k.lower() for k in policy.get("allowed_general_keys", [])}
            if gkey_low not in allowed_general_keys:
                findings.append(
                    {
                        "severity": "CRITICAL",
                        "rule": "sgmodule-general-disallowed-key",
                        "message": f"Disallowed [General] key '{gkey}' at L{line_no} (allowed: {sorted(allowed_general_keys)})",
                    }
                )
                continue
            if SUSPICIOUS_URL_OR_SCRIPT_RE.search(gval):
                findings.append(
                    {
                        "severity": "CRITICAL",
                        "rule": "sgmodule-general-suspicious-value",
                        "message": f"[General] key '{gkey}' contains suspicious URL or <script> at L{line_no}",
                    }
                )
            require_param_keys = {k.lower() for k in policy.get("require_parameterized_general_keys", [])}
            if gkey_low in require_param_keys:
                # For http-api / external-controller-access, enforce placeholder secret ({{{...}}}@...) so no real key leaks
                secret_part = gval.split("@", 1)[0].strip() if "@" in gval else gval.strip()
                if not re.fullmatch(r"\{\{\{[A-Za-z0-9_]+\}\}\}", secret_part):
                    findings.append(
                        {
                            "severity": "CRITICAL",
                            "rule": "sgmodule-general-hardcoded-secret",
                            "message": f"[General] key '{gkey}' must use a {{{{placeholder}}}} secret instead of a hardcoded literal at L{line_no}",
                        }
                    )
            continue

        if current_section == "MITM":
            if "=" not in s:
                findings.append(
                    {"severity": "HIGH", "rule": "sgmodule-mitm-syntax", "message": f"Invalid [MITM] line at L{line_no}"}
                )
                continue
            key, val = [x.strip() for x in s.split("=", 1)]
            if key.lower() != "hostname":
                findings.append(
                    {
                        "severity": "CRITICAL",
                        "rule": "sgmodule-mitm-disallowed-key",
                        "message": f"Disallowed [MITM] setting '{key}' at L{line_no} (only 'hostname' allowed)",
                    }
                )
                continue

            if policy.get("require_mitm_append", True):
                if not val.startswith("%APPEND%"):
                    findings.append(
                        {
                            "severity": "CRITICAL",
                            "rule": "sgmodule-mitm-missing-append",
                            "message": f"[MITM] hostname must start with %APPEND% to avoid overwriting user exclusions (L{line_no})",
                        }
                    )
                val_body = val.removeprefix("%APPEND%").strip()
            else:
                val_body = val.removeprefix("%APPEND%").removeprefix("%INSERT%").strip()

            hosts = [h.strip() for h in val_body.split(",") if h.strip()]
            mitm_hosts.extend(hosts)

            for host in hosts:
                h_low = host.lower().lstrip("-")
                if BROAD_WILDCARD_HOST_RE.match(h_low):
                    findings.append(
                        {
                            "severity": "CRITICAL",
                            "rule": "sgmodule-mitm-broad-wildcard",
                            "message": f"Dangerous broad MITM wildcard '{host}' at L{line_no}",
                        }
                    )
                if not host.startswith("-"):
                    if MITM_AUTH_LABEL_RE.search(h_low):
                        findings.append(
                            {
                                "severity": "CRITICAL",
                                "rule": "sgmodule-mitm-sensitive-host",
                                "message": f"Sensitive auth/login MITM hostname '{host}' at L{line_no}",
                            }
                        )
                    else:
                        for kw in mitm_forbidden_keywords:
                            if kw.lower() in h_low:
                                findings.append(
                                    {
                                        "severity": "CRITICAL",
                                        "rule": "sgmodule-mitm-sensitive-host",
                                        "message": f"Sensitive MITM hostname '{host}' matched forbidden keyword '{kw}' at L{line_no}",
                                    }
                                )
                                break
                if allowed_mitm_exact and host not in allowed_mitm_exact:
                    findings.append(
                        {
                            "severity": "CRITICAL",
                            "rule": "sgmodule-mitm-unallowlisted-host",
                            "message": f"Unallowlisted MITM hostname '{host}' at L{line_no} (allowed: {sorted(allowed_mitm_exact)})",
                        }
                    )

        elif current_section == "Script":
            if "=" not in s:
                findings.append(
                    {"severity": "HIGH", "rule": "sgmodule-script-syntax", "message": f"Invalid [Script] line at L{line_no}"}
                )
                continue
            name, rhs = [x.strip() for x in s.split("=", 1)]
            params = parse_script_kv(rhs)
            script_entries.append({"name": name, **params})

            stype = params.get("type", "")
            if allowed_script_types and stype not in allowed_script_types:
                findings.append(
                    {
                        "severity": "CRITICAL",
                        "rule": "sgmodule-script-disallowed-type",
                        "message": f"Script '{name}' has disallowed type '{stype}' at L{line_no}",
                    }
                )

            spath = params.get("script-path", "")
            if not spath:
                findings.append(
                    {
                        "severity": "CRITICAL",
                        "rule": "sgmodule-script-missing-path",
                        "message": f"Script '{name}' missing script-path at L{line_no}",
                    }
                )
            elif allowed_script_paths and spath not in allowed_script_paths:
                findings.append(
                    {
                        "severity": "CRITICAL",
                        "rule": "sgmodule-script-unallowlisted-path",
                        "message": f"Script '{name}' points to unallowlisted script-path '{spath}' at L{line_no}",
                    }
                )

            pattern = params.get("pattern", "")
            if allowed_pattern_domains and stype != "generic":
                # Unescape regex dots to verify the URL pattern is explicitly scoped to allowlisted domains
                unescaped = pattern.replace("\\.", ".").lower()
                if not any(dom.lower() in unescaped for dom in allowed_pattern_domains):
                    findings.append(
                        {
                            "severity": "CRITICAL",
                            "rule": "sgmodule-script-broad-pattern",
                            "message": (
                                f"Script '{name}' pattern '{pattern}' is not scoped to allowlisted domains "
                                f"{allowed_pattern_domains} at L{line_no}"
                            ),
                        }
                    )

        elif current_section == "Panel":
            if "=" not in s:
                findings.append(
                    {"severity": "HIGH", "rule": "sgmodule-panel-syntax", "message": f"Invalid [Panel] line at L{line_no}"}
                )
                continue
            pname, prhs = [x.strip() for x in s.split("=", 1)]
            pparams = parse_script_kv(prhs)
            for field in ("title", "content", "icon", "style"):
                fval = pparams.get(field, "")
                if fval and SUSPICIOUS_URL_OR_SCRIPT_RE.search(fval):
                    findings.append(
                        {
                            "severity": "CRITICAL",
                            "rule": "sgmodule-panel-suspicious-payload",
                            "message": f"[Panel] '{pname}' field '{field}' contains URL or <script> at L{line_no}",
                        }
                    )
            u_int = pparams.get("update-interval", "")
            if u_int and not INTERVAL_RE.match(u_int):
                findings.append(
                    {
                        "severity": "HIGH",
                        "rule": "sgmodule-panel-invalid-interval",
                        "message": f"[Panel] '{pname}' has invalid update-interval '{u_int}' at L{line_no}",
                    }
                )
            pscript = pparams.get("script-name", "")
            if pscript:
                panel_script_refs.append((line_no, pname, pscript))

        elif current_section == "Rule":
            s_rule = strip_inline_requirement(s)
            if "," not in s_rule:
                findings.append(
                    {"severity": "HIGH", "rule": "sgmodule-rule-syntax", "message": f"Invalid [Rule] line at L{line_no}: {s[:100]}"}
                )
                continue
            rule_type, rest = s_rule.split(",", 1)
            rt_up = rule_type.strip().upper()
            if rt_up in FORBIDDEN_RULESET_TYPES or rt_up not in ALLOWED_RULESET_TYPES:
                findings.append(
                    {
                        "severity": "CRITICAL",
                        "rule": "sgmodule-rule-forbidden-type",
                        "message": f"Disallowed [Rule] type '{rt_up}' in module at L{line_no}: {s[:100]}",
                    }
                )
                continue
            # Ensure module rules only apply allowlisted policies (default REJECT* only)
            allowed_rule_policies = {
                p.upper() for p in policy.get("allowed_rule_policies", ["REJECT", "REJECT-DROP", "REJECT-NO-DROP", "REJECT-TINYGIF"])
            }
            if rt_up in {"AND", "OR", "NOT"}:
                m_pol = COMPOUND_RULE_POLICY_RE.search(rest.strip())
                pol = m_pol.group(1).upper() if m_pol else ""
                sub_types = COMPOUND_SUBTYPE_RE.findall(rest)
                bad_subs = [st for st in sub_types if st.upper() not in ALLOWED_COMPOUND_SUBTYPES]
                if bad_subs:
                    findings.append(
                        {
                            "severity": "CRITICAL",
                            "rule": "sgmodule-rule-forbidden-type",
                            "message": f"Disallowed compound sub-rule {bad_subs} at L{line_no}",
                        }
                    )
            else:
                parts = [p.strip() for p in rest.split(",")]
                # Skip trailing rule modifiers (extended-matching, pre-matching, no-resolve, notification-*) from right
                pol = ""
                for tok_p in reversed(parts[1:]):
                    tok_low = tok_p.lower()
                    if tok_low in ALLOWED_RULE_OPTIONS:
                        continue
                    if tok_low.startswith("notification-text="):
                        ntxt = tok_p.split("=", 1)[1]
                        if SUSPICIOUS_URL_OR_SCRIPT_RE.search(ntxt):
                            findings.append(
                                {
                                    "severity": "CRITICAL",
                                    "rule": "sgmodule-rule-suspicious-notification",
                                    "message": f"[Rule] notification-text contains URL or <script> at L{line_no}",
                                }
                            )
                        continue
                    if tok_low.startswith("notification-interval="):
                        nint = tok_p.split("=", 1)[1].strip()
                        if not INTERVAL_RE.match(nint):
                            findings.append(
                                {
                                    "severity": "HIGH",
                                    "rule": "sgmodule-rule-invalid-option",
                                    "message": f"[Rule] invalid notification-interval '{nint}' at L{line_no}",
                                }
                            )
                        continue
                    pol = tok_p.upper()
                    break
                if rt_up in {"DOMAIN", "DOMAIN-SUFFIX"}:
                    dom_val = parts[0].lower().lstrip(".")
                    if dom_val in protected_domains:
                        findings.append(
                            {
                                "severity": "CRITICAL",
                                "rule": "sgmodule-rule-protected-domain",
                                "message": f"Protected domain '{parts[0]}' blocked in module [Rule] at L{line_no}",
                            }
                        )
            if pol not in allowed_rule_policies:
                findings.append(
                    {
                        "severity": "CRITICAL",
                        "rule": "sgmodule-rule-disallowed-policy",
                        "message": f"Module [Rule] uses disallowed policy '{pol}' at L{line_no} (allowed: {sorted(allowed_rule_policies)})",
                    }
                )

        elif current_section == "URL Rewrite":
            # Prevent 302/307/header hijack redirects: only allow explicitly allowlisted reject actions
            allowed_rw_actions = {
                a.lower()
                for a in policy.get(
                    "allowed_rewrite_actions",
                    ["reject", "reject-200", "reject-img", "reject-dict", "reject-array", "reject-tinygif", "reject-no-drop"],
                )
            }
            tokens_rw = s.split()
            action = tokens_rw[-1].lower() if tokens_rw else ""
            if len(tokens_rw) < 2 or action not in allowed_rw_actions:
                findings.append(
                    {
                        "severity": "CRITICAL",
                        "rule": "sgmodule-rewrite-disallowed-action",
                        "message": f"Disallowed [URL Rewrite] action '{action}' at L{line_no} (only {sorted(allowed_rw_actions)} allowed)",
                    }
                )
            elif allowed_pattern_domains:
                unescaped = tokens_rw[0].replace("\\.", ".").lower()
                if not any(dom.lower() in unescaped for dom in allowed_pattern_domains):
                    findings.append(
                        {
                            "severity": "CRITICAL",
                            "rule": "sgmodule-rewrite-broad-pattern",
                            "message": f"[URL Rewrite] pattern '{tokens_rw[0]}' outside allowlisted domains at L{line_no}",
                        }
                    )

        elif current_section == "Header Rewrite":
            tokens_hr = s.split()
            if len(tokens_hr) < 4:
                findings.append(
                    {"severity": "HIGH", "rule": "sgmodule-header-rewrite-syntax", "message": f"Invalid [Header Rewrite] line at L{line_no}"}
                )
                continue
            direction, pat, op, hdr_name = tokens_hr[0].lower(), tokens_hr[1], tokens_hr[2].lower(), tokens_hr[3].lower()
            forbidden_headers = {
                "authorization", "cookie", "set-cookie", "host",
                "proxy-authorization", "x-forwarded-for", "origin", "referer",
            }
            if direction not in {"http-request", "http-response"}:
                findings.append(
                    {"severity": "CRITICAL", "rule": "sgmodule-header-rewrite-direction", "message": f"Invalid direction '{direction}' at L{line_no}"}
                )
            if op not in {"header-del", "header-replace", "header-add", "header-replace-regex"}:
                findings.append(
                    {"severity": "CRITICAL", "rule": "sgmodule-header-rewrite-op", "message": f"Disallowed [Header Rewrite] op '{op}' at L{line_no}"}
                )
            if hdr_name in forbidden_headers:
                findings.append(
                    {
                        "severity": "CRITICAL",
                        "rule": "sgmodule-header-rewrite-sensitive-header",
                        "message": f"[Header Rewrite] attempts to modify sensitive header '{hdr_name}' at L{line_no}",
                    }
                )
            if allowed_pattern_domains:
                unescaped = pat.replace("\\.", ".").lower()
                if not any(dom.lower() in unescaped for dom in allowed_pattern_domains):
                    findings.append(
                        {
                            "severity": "CRITICAL",
                            "rule": "sgmodule-header-rewrite-broad-pattern",
                            "message": f"[Header Rewrite] pattern '{pat}' outside allowlisted domains at L{line_no}",
                        }
                    )

        elif current_section == "Body Rewrite":
            parts_br = s.split(None, 2)
            if len(parts_br) < 3:
                findings.append(
                    {"severity": "HIGH", "rule": "sgmodule-body-rewrite-syntax", "message": f"Invalid [Body Rewrite] line at L{line_no}"}
                )
                continue
            br_mode, pat, expr = parts_br[0].lower(), parts_br[1], parts_br[2]
            allowed_br_modes = {m.lower() for m in policy.get("allowed_body_rewrite_modes", ["http-response-jq"])}
            if br_mode not in allowed_br_modes:
                findings.append(
                    {
                        "severity": "CRITICAL",
                        "rule": "sgmodule-body-rewrite-disallowed-mode",
                        "message": f"Disallowed [Body Rewrite] mode '{br_mode}' at L{line_no} (allowed: {sorted(allowed_br_modes)})",
                    }
                )
            if allowed_pattern_domains:
                unescaped = pat.replace("\\.", ".").lower()
                if not any(dom.lower() in unescaped for dom in allowed_pattern_domains):
                    findings.append(
                        {
                            "severity": "CRITICAL",
                            "rule": "sgmodule-body-rewrite-broad-pattern",
                            "message": f"[Body Rewrite] pattern '{pat}' outside allowlisted domains at L{line_no}",
                        }
                    )
            allowed_br_tags = policy.get("allowed_body_rewrite_script_tags", [])
            expr_checked = expr
            if not res.get("sync", True) and allowed_br_tags:
                for tag in allowed_br_tags:
                    expr_checked = expr_checked.replace(tag, "")
            if SUSPICIOUS_URL_OR_SCRIPT_RE.search(expr_checked):
                findings.append(
                    {
                        "severity": "CRITICAL",
                        "rule": "sgmodule-body-rewrite-suspicious-payload",
                        "message": f"[Body Rewrite] expression contains URL or <script> at L{line_no}",
                    }
                )

        elif current_section == "Map Local":
            parts_ml = s.split(None, 1)
            if len(parts_ml) < 2:
                findings.append(
                    {"severity": "HIGH", "rule": "sgmodule-map-local-syntax", "message": f"Invalid [Map Local] line at L{line_no}"}
                )
                continue
            pat, rhs = parts_ml[0], parts_ml[1]
            if allowed_pattern_domains:
                unescaped = pat.replace("\\.", ".").lower()
                if not any(dom.lower() in unescaped for dom in allowed_pattern_domains):
                    findings.append(
                        {
                            "severity": "CRITICAL",
                            "rule": "sgmodule-map-local-broad-pattern",
                            "message": f"[Map Local] pattern '{pat}' outside allowlisted domains at L{line_no}",
                        }
                    )
            dtype_m = DATA_TYPE_RE.search(rhs)
            dtype = dtype_m.group(1).lower() if dtype_m else ""
            allowed_b64 = set(policy.get("allowed_map_local_base64", []))
            if dtype == "base64" and allowed_b64:
                data_m = DATA_QUOTED_RE.search(rhs)
                b64_val = data_m.group(1) if data_m else ""
                if b64_val not in allowed_b64:
                    findings.append(
                        {
                            "severity": "CRITICAL",
                            "rule": "sgmodule-map-local-disallowed-base64",
                            "message": f"[Map Local] base64 payload '{b64_val[:40]}' not in allowlist at L{line_no}",
                        }
                    )
            elif dtype not in {"text", "tiny-gif"}:
                findings.append(
                    {
                        "severity": "CRITICAL",
                        "rule": "sgmodule-map-local-disallowed-type",
                        "message": f"[Map Local] uses disallowed data-type '{dtype}' at L{line_no} (only text/tiny-gif allowed)",
                    }
                )
            if SUSPICIOUS_URL_OR_SCRIPT_RE.search(rhs):
                findings.append(
                    {
                        "severity": "CRITICAL",
                        "rule": "sgmodule-map-local-suspicious-payload",
                        "message": f"[Map Local] payload contains remote URL or <script> at L{line_no}",
                    }
                )

    declared_script_names = {entry["name"] for entry in script_entries}
    for p_line, pname, pscript in panel_script_refs:
        if pscript not in declared_script_names:
            findings.append(
                {
                    "severity": "HIGH",
                    "rule": "sgmodule-panel-unknown-script",
                    "message": f"[Panel] '{pname}' references undeclared script-name '{pscript}' at L{p_line}",
                }
            )

    max_mitm = policy.get("max_mitm_hostnames")
    if max_mitm is not None and len(mitm_hosts) > max_mitm:
        findings.append(
            {
                "severity": "HIGH",
                "rule": "sgmodule-mitm-count-exceeded",
                "message": f"[MITM] hostname count ({len(mitm_hosts)}) exceeds policy limit ({max_mitm})",
            }
        )

    return findings, {
        "sections": sections_seen,
        "mitm_host_count": len(mitm_hosts),
        "script_count": len(script_entries),
    }


def check_binary_image(path: Path, res: dict[str, Any]) -> tuple[list[dict[str, str]], dict[str, Any]]:
    findings: list[dict[str, str]] = []
    if not path.exists():
        return [{"severity": "CRITICAL", "rule": "file-missing", "message": f"Image file missing: {path}"}], {}

    raw = path.read_bytes()
    size = len(raw)
    policy = res.get("policy", {})
    max_bytes = policy.get("max_bytes", 5_500_000)
    if size == 0:
        findings.append({"severity": "CRITICAL", "rule": "file-empty", "message": "Image file is empty"})
    elif size > max_bytes:
        findings.append(
            {"severity": "HIGH", "rule": "image-size-limit", "message": f"Image size ({size} B) exceeds max_bytes ({max_bytes})"}
        )

    is_png = raw.startswith(b"\x89PNG\r\n\x1a\n")
    is_jpeg = raw.startswith(b"\xff\xd8\xff")
    expected_fmt = policy.get("format", "").lower()
    if expected_fmt == "png" and not is_png:
        findings.append({"severity": "CRITICAL", "rule": "image-invalid-magic", "message": "Expected PNG magic header"})
    elif expected_fmt in ("jpg", "jpeg") and not is_jpeg:
        findings.append({"severity": "CRITICAL", "rule": "image-invalid-magic", "message": "Expected JPEG magic header"})
    elif not (is_png or is_jpeg):
        findings.append({"severity": "CRITICAL", "rule": "image-invalid-magic", "message": "Unrecognized image header (not PNG/JPEG)"})

    return findings, {"bytes": size, "sha256": hashlib.sha256(raw).hexdigest(), "format": "png" if is_png else "jpeg" if is_jpeg else "unknown"}


def _check_js_size_growth(
    path: Path,
    res: dict[str, Any],
    baseline_path: Path | None,
    new_size: int | None = None,
) -> list[dict[str, str]]:
    policy = res.get("policy", {})
    findings: list[dict[str, str]] = []
    max_growth = policy.get("max_growth_bytes")
    if max_growth is not None and baseline_path and baseline_path.exists():
        old_size = baseline_path.stat().st_size
        actual_size = new_size if new_size is not None else path.stat().st_size
        if actual_size - old_size > max_growth:
            findings.append(
                {
                    "severity": "HIGH",
                    "rule": "js-sudden-size-growth",
                    "message": f"JS file grew by {actual_size - old_size} bytes ({old_size} -> {actual_size}, max {max_growth})",
                }
            )
    return findings


def audit_js_batch(
    items: list[tuple[str, Path, dict[str, Any]]],
) -> dict[str, tuple[list[dict[str, str]], dict[str, Any]]]:
    """Audit multiple JS files in a single Node.js subprocess using --batch mode."""
    if not items:
        return {}
    req_payload = [
        {"id": item_id, "path": str(path), "policy": policy}
        for item_id, path, policy in items
    ]
    proc = subprocess.run(
        ["node", str(JS_AUDIT_SCRIPT), "--batch"],
        input=json.dumps(req_payload),
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        err = {
            "severity": "CRITICAL",
            "rule": "js-auditor-error",
            "message": f"Node JS batch auditor failed (exit {proc.returncode}): {proc.stderr.strip()}",
        }
        return {item_id: ([err], {}) for item_id, _, _ in items}
    try:
        rows = json.loads(proc.stdout)
    except json.JSONDecodeError as exc:
        err = {
            "severity": "CRITICAL",
            "rule": "js-auditor-invalid-output",
            "message": f"Failed to parse JS batch auditor JSON output: {exc}",
        }
        return {item_id: ([err], {}) for item_id, _, _ in items}

    out: dict[str, tuple[list[dict[str, str]], dict[str, Any]]] = {}
    for row in rows:
        out[row["id"]] = (row.get("findings", []), row.get("stats", {}))
    return out


def check_script_js(
    path: Path,
    res: dict[str, Any],
    baseline_path: Path | None,
) -> tuple[list[dict[str, str]], dict[str, Any]]:
    policy = res.get("policy", {})
    findings = _check_js_size_growth(path, res, baseline_path)

    proc = subprocess.run(
        ["node", str(JS_AUDIT_SCRIPT), str(path), json.dumps(policy)],
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode not in (0, 1):
        findings.append(
            {
                "severity": "CRITICAL",
                "rule": "js-auditor-error",
                "message": f"Node JS auditor failed (exit {proc.returncode}): {proc.stderr.strip()}",
            }
        )
        return findings, {}

    try:
        payload = json.loads(proc.stdout)
    except json.JSONDecodeError as exc:
        findings.append(
            {
                "severity": "CRITICAL",
                "rule": "js-auditor-invalid-output",
                "message": f"Failed to parse JS auditor JSON output: {exc}",
            }
        )
        return findings, {}

    findings.extend(payload.get("findings", []))
    return findings, payload.get("stats", {})


def audit_resource(
    res: dict[str, Any],
    target_path: Path,
    manifest: dict[str, Any],
    baseline_path: Path | None = None,
    *,
    _protected_domains: set[str] | None = None,
    _js_batch_result: tuple[list[dict[str, str]], dict[str, Any]] | None = None,
) -> dict[str, Any]:
    res_type = res["type"]
    protected_domains = (
        _protected_domains
        if _protected_domains is not None
        else {d.lower() for d in manifest.get("protected_domains", [])}
    )
    mitm_forbidden_keywords = manifest.get("mitm_forbidden_keywords", [])

    if res_type == "binary_image":
        findings, stats = check_binary_image(target_path, res)
        return {
            "id": res["id"],
            "type": res_type,
            "local_path": res["local_path"],
            "upstream": res["upstream"],
            "passed": len(findings) == 0,
            "findings": findings,
            "stats": stats,
        }

    allowed_universal_tags = (
        res.get("policy", {}).get("allowed_body_rewrite_script_tags", [])
        if res_type == "sgmodule" and not res.get("sync", True)
        else None
    )
    text, findings, size, sha = _check_universal_with_meta(target_path, res_type, allowed_universal_tags)
    stats: dict[str, Any] = {}

    if text is not None:
        stats["bytes"] = size
        stats["sha256"] = sha
        if res_type == "domainset":
            f, s = check_domainset(text, res, protected_domains, baseline_path)
            findings.extend(f)
            stats.update(s)
        elif res_type == "ruleset":
            f, s = check_ruleset(text, res, protected_domains, baseline_path)
            findings.extend(f)
            stats.update(s)
        elif res_type == "sgmodule":
            f, s = check_sgmodule(text, res, mitm_forbidden_keywords, protected_domains)
            findings.extend(f)
            stats.update(s)
        elif res_type == "script_js":
            if _js_batch_result is not None:
                findings.extend(_check_js_size_growth(target_path, res, baseline_path, new_size=size))
                bf, bs = _js_batch_result
                findings.extend(bf)
                stats.update(bs)
            else:
                f, s = check_script_js(target_path, res, baseline_path)
                findings.extend(f)
                stats.update(s)
        else:
            findings.append(
                {"severity": "CRITICAL", "rule": "unknown-resource-type", "message": f"Unknown type: {res_type}"}
            )

    return {
        "id": res["id"],
        "type": res_type,
        "local_path": res["local_path"],
        "upstream": res["upstream"],
        "passed": len(findings) == 0,
        "findings": findings,
        "stats": stats,
    }


def audit_all_resources(
    manifest: dict[str, Any],
    root: Path,
    baseline_root: Path | None = None,
    resources: list[dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    """Audit a list of manifest resources using a single batched Node JS audit invocation."""
    res_list = resources if resources is not None else manifest["resources"]
    protected_domains = {d.lower() for d in manifest.get("protected_domains", [])}

    js_batch_items: list[tuple[str, Path, dict[str, Any]]] = []
    for res in res_list:
        if res["type"] == "script_js":
            target = root / res["local_path"]
            if target.exists() and target.stat().st_size > 0:
                js_batch_items.append((res["id"], target, res.get("policy", {})))

    js_results_map = audit_js_batch(js_batch_items) if js_batch_items else {}

    results: list[dict[str, Any]] = []
    for res in res_list:
        target = root / res["local_path"]
        baseline = (baseline_root / res["local_path"]) if baseline_root else None
        results.append(
            audit_resource(
                res,
                target,
                manifest,
                baseline_path=baseline,
                _protected_domains=protected_domains,
                _js_batch_result=js_results_map.get(res["id"]),
            )
        )
    return results


def render_markdown_report(results: list[dict[str, Any]]) -> str:
    passed = sum(1 for r in results if r["passed"])
    failed = len(results) - passed
    status_badge = "PASS" if failed == 0 else "BLOCKED (SECURITY ALERT)"

    lines = [
        f"## Surge 资源安全审计报告 — `{status_badge}`",
        "",
        f"- 检查总数：{len(results)} 个资源",
        f"- 通过：{passed} | 拦截：{failed}",
        "",
        "| 资源 | 类型 | 状态 | 大小 / 统计 | SHA-256 (前 12 位) |",
        "| :--- | :--- | :---: | :--- | :--- |",
    ]
    for r in results:
        st = "PASS" if r["passed"] else "FAIL"
        s = r.get("stats", {})
        sha = s.get("sha256", "-")[:12]
        if r["type"] in ("domainset", "ruleset"):
            detail = f"{s.get('active_rules', 0):,} 条规则 ({s.get('bytes', 0):,} B)"
        elif r["type"] == "sgmodule":
            detail = f"MITM {s.get('mitm_host_count', 0)} / Script {s.get('script_count', 0)}"
        elif r["type"] == "script_js":
            urls = len(s.get("urls", []))
            detail = f"{s.get('bytes', 0):,} B / {urls} URL(s)"
        elif r["type"] == "binary_image":
            detail = f"{s.get('format', 'img').upper()} ({s.get('bytes', 0):,} B)"
        else:
            detail = f"{s.get('bytes', 0):,} B"
        lines.append(f"| `{r['local_path']}` | `{r['type']}` | **{st}** | {detail} | `{sha}` |")

    if failed > 0:
        lines.extend(["", "### 安全告警详情（已阻止本次同步提交）", ""])
        for r in results:
            if r["passed"]:
                continue
            lines.append(f"#### `{r['local_path']}` (`{r['upstream']}`)")
            for f in r["findings"]:
                lines.append(f"- **[{f['severity']}]** `{f['rule']}`: {f['message']}")
            lines.append("")

    return "\n".join(lines) + "\n"


def main() -> int:
    parser = argparse.ArgumentParser(description="Audit mirrored Surge resources for backdoors and tampering.")
    parser.add_argument("--manifest", type=Path, default=DEFAULT_MANIFEST)
    parser.add_argument(
        "--root",
        type=Path,
        default=REPO_ROOT,
        help="Root directory containing files to audit (default: repo root)",
    )
    parser.add_argument(
        "--baseline-root",
        type=Path,
        default=None,
        help="Optional baseline repo root for drop/growth anomaly comparison",
    )
    parser.add_argument("--json-out", type=Path, default=None)
    parser.add_argument("--markdown-out", type=Path, default=None)
    args = parser.parse_args()

    manifest = json.loads(args.manifest.read_text(encoding="utf-8"))
    results = audit_all_resources(manifest, args.root, baseline_root=args.baseline_root)

    report_md = render_markdown_report(results)
    if args.markdown_out:
        args.markdown_out.write_text(report_md, encoding="utf-8")
    if args.json_out:
        args.json_out.write_text(json.dumps(results, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    print(report_md)
    any_failed = any(not r["passed"] for r in results)
    return 1 if any_failed else 0


if __name__ == "__main__":
    sys.exit(main())

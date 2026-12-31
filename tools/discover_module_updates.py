#!/usr/bin/env python3
"""
Multi-source Surge App module update discovery, structured diffing, and static security pre-auditor.

Designed for local-first execution (no GitHub Actions required):
  1. Run locally on demand (or via local cron / launchd) -> generates Markdown & JSON summary reports.
  2. Optional AI review -> consumes structured JSON output to deeply review, merge, and test locally.

Security guarantees:
  - Never executes downloaded third-party JavaScript (parse-only audit via tools/js_ast_audit.mjs).
  - Never modifies repository files.
  - Never reads or prints credential files (uses GITHUB_TOKEN/GH_TOKEN env or `gh api` CLI).
"""

from __future__ import annotations

import argparse
import concurrent.futures
import datetime as dt
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent
TOOLS_DIR = Path(__file__).resolve().parent
DEFAULT_WATCH_SOURCES = TOOLS_DIR / "watch_sources.json"
DEFAULT_MANIFEST = TOOLS_DIR / "manifest.json"
JS_AUDIT_SCRIPT = TOOLS_DIR / "js_ast_audit.mjs"

if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import security_audit  # noqa: E402
import sync_resources  # noqa: E402

RISKY_SGMODULE_SECTIONS = {"General", "Proxy", "Proxy Group", "Host", "Replica", "Panel"}
SERVERLESS_HINTS = (
    "workers.dev",
    "pages.dev",
    "vercel.app",
    "netlify.app",
    "fly.dev",
    "onrender.com",
    "clawcloud",
    "trycloudflare.com",
)

JS_ROUTE_STRING_RE = re.compile(
    r"""["'`](/[a-z0-9_.-]+(?:/[a-z0-9_.-]+){1,4})\??["'`]""",
    re.IGNORECASE,
)
IGNORE_ENDPOINT_TOKENS = {
    "/api",
    "/api/sns",
    "/api/v1",
    "/api/v2",
    "/api/v3",
    "/http",
    "/https",
    "/text/plain",
    "/application/json",
    "/format/png",
    "/format/jpg",
    "/format/webp",
    "/frame/0",
}

ZERO_TRUST_JS_POLICY = {
    "max_bytes": 500000,
    "allowed_urls": [],
    "allowed_domains": [],
    "max_api_counts": {
        "$httpClient": 0,
        "$task.fetch": 0,
        "$persistentStore": 20,
        "$prefs": 20,
        "$notification": 5,
        "$notify": 5,
        "$environment": 10,
        "$httpAPI": 0,
        "fromCharCode": 0,
        "fetch_call_outside_method_def": 0,
        "redirect_done_url": 0,
    },
}

HARD_BACKDOOR_RULES = {
    "js-forbidden-api",
    "js-dynamic-function",
    "js-constructor-escape",
    "js-dynamic-import",
    "js-timer-string-eval",
    "js-send-beacon",
    "js-dynamic-global-lookup",
    "js-obfuscation",
    "js-encoded-string-obfuscation",
    "js-hidden-base64-payload",
    "js-large-base64-blob",
    "js-sensitive-credential-access",
    "js-mutating-http-api",
    "js-split-url-fragment",
    "js-exfil-host-hint",
    "js-unexpected-fetch-call",
    "js-syntax-invalid",
    "js-auditor-error",
}


def parse_iso_datetime(value: str | None) -> dt.datetime | None:
    if not value:
        return None
    s = value.strip()
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    try:
        parsed = dt.datetime.fromisoformat(s)
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=dt.timezone.utc)
        return parsed.astimezone(dt.timezone.utc)
    except ValueError:
        return None


def fmt_date(value: str | None) -> str:
    parsed = parse_iso_datetime(value)
    return parsed.strftime("%Y-%m-%d") if parsed else "unknown"


def get_local_git_last_commit_iso(paths: list[str]) -> str | None:
    existing = [p for p in paths if (REPO_ROOT / p).exists()]
    if not existing:
        return None
    try:
        res = subprocess.run(
            ["git", "log", "-1", "--format=%cI", "--", *existing],
            cwd=str(REPO_ROOT),
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        )
        out = res.stdout.strip()
        return out or None
    except Exception:
        return None


def normalize_api_token(raw: str) -> str:
    token = raw.replace("\\/", "/").replace("\\.", ".")
    token = re.sub(r"/v(?:\d+|\\d\+|\[0-9\]\+)/", "/", token)
    token = re.sub(r"//+", "/", token).rstrip("/").lower()
    return token


def expand_regex_alternations(pattern: str) -> list[str]:
    """Expand simple non-nested regex alternations like (?:a|b|c) into concrete path strings."""
    cleaned = pattern.replace("\\/", "/").replace("\\.", ".")
    cleaned = re.sub(r"\(\?>", "(?:", cleaned)
    m = re.search(r"\((?:\?:)?([^()|]+(?:\|[^()|]+)+)\)", cleaned)
    if not m:
        return [cleaned]
    options = m.group(1).split("|")
    if len(options) > 12:
        return [cleaned]
    results: list[str] = []
    for opt in options:
        candidate = cleaned[: m.start()] + opt + cleaned[m.end() :]
        results.extend(expand_regex_alternations(candidate))
        if len(results) >= 32:
            break
    return results


def extract_endpoints_from_pattern(pattern: str) -> set[str]:
    endpoints: set[str] = set()
    expanded = expand_regex_alternations(pattern)
    for item in expanded:
        # Strip scheme & host portion before first path slash
        no_scheme = re.sub(r"^(?:\(\?i\))?\^?https?\??://[^/]+", "", item)
        no_query = re.split(r"(?:\\\?|\?|\$|\\b|\(\?:\\\?)", no_scheme, maxsplit=1)[0]
        # Strip remaining regex metacharacters cleanly
        cleaned = re.sub(r"\\d\+?", "1", no_query)
        cleaned = re.sub(r"\\w\+?", "x", cleaned)
        cleaned = re.sub(r"\[[^\]]+\]\+?", "1", cleaned)
        cleaned = re.sub(r"[()*+?^$\\]", "", cleaned)
        norm = normalize_api_token(cleaned)
        if norm.startswith("/") and len(norm) >= 4 and norm not in IGNORE_ENDPOINT_TOKENS:
            # Strip /api/sns prefix so v1/v2/v6 paths compare cleanly
            short = re.sub(r"^/api/sns", "", norm)
            short = re.sub(r"^/v\d+", "", short)
            if short.startswith("/") and len(short) >= 4 and short not in IGNORE_ENDPOINT_TOKENS:
                endpoints.add(short)
    return endpoints


def extract_js_endpoints(text: str) -> set[str]:
    endpoints: set[str] = set()
    for m in JS_ROUTE_STRING_RE.finditer(text):
        raw = m.group(1)
        if any(ext in raw.lower() for ext in (".png", ".jpg", ".gif", ".mp4", ".js", ".css", ".html")):
            continue
        norm = normalize_api_token(raw)
        short = re.sub(r"^/api/sns", "", norm)
        short = re.sub(r"^/v\d+", "", short)
        if short.startswith("/") and len(short) >= 4 and short not in IGNORE_ENDPOINT_TOKENS:
            if not re.match(r"^/(?:imageView2|redImage|format|stream|h265|h264)", short, re.IGNORECASE):
                endpoints.add(short)
    return endpoints


def extract_sgmodule_features(text: str) -> dict[str, Any]:
    metadata: dict[str, str] = {}
    sections: list[str] = []
    rule_domains: set[str] = set()
    mitm_hosts: set[str] = set()
    endpoints: set[str] = set()
    script_urls: list[str] = []
    surge6_features: set[str] = set()

    current_section: str | None = None
    for raw_line in text.splitlines():
        s = raw_line.strip()
        if not s:
            continue
        if s.startswith("#!"):
            if "=" in s:
                k, v = s[2:].split("=", 1)
                metadata[k.strip().lower()] = v.strip()
            continue
        if s.startswith("#") or s.startswith("//") or s.startswith(";"):
            continue

        sec_m = security_audit.SECTION_HEADER_RE.match(s)
        if sec_m:
            current_section = sec_m.group(1).strip()
            if current_section not in sections:
                sections.append(current_section)
            continue

        if current_section == "Rule":
            if "pre-matching" in s.lower():
                surge6_features.add("pre-matching")
            if "extended-matching" in s.lower():
                surge6_features.add("extended-matching")
            if "," in s:
                rtype, rest = s.split(",", 1)
                rt_up = rtype.strip().upper()
                if rt_up in {"DOMAIN", "DOMAIN-SUFFIX", "DOMAIN-KEYWORD", "DOMAIN-WILDCARD"}:
                    parts = [p.strip() for p in rest.split(",")]
                    val = parts[0].lower()
                    pol = ""
                    for tok in reversed(parts[1:]):
                        if tok.lower() not in security_audit.ALLOWED_RULE_OPTIONS:
                            pol = tok.upper()
                            break
                    if val and pol.startswith("REJECT"):
                        rule_domains.add(f"{rt_up}:{val}")
        elif current_section == "MITM":
            if "=" in s:
                key, val = [x.strip() for x in s.split("=", 1)]
                if key.lower() == "hostname":
                    val_clean = val.removeprefix("%APPEND%").removeprefix("%INSERT%").strip()
                    for host in val_clean.split(","):
                        h = host.strip().lower()
                        if h and not h.startswith("-"):
                            mitm_hosts.add(h)
        elif current_section in {"URL Rewrite", "Rewrite"}:
            tokens = s.split()
            if tokens:
                endpoints.update(extract_endpoints_from_pattern(tokens[0]))
        elif current_section == "Map Local":
            tokens = s.split()
            if tokens:
                endpoints.update(extract_endpoints_from_pattern(tokens[0]))
        elif current_section == "Body Rewrite":
            tokens = s.split()
            if len(tokens) >= 2:
                if tokens[0].lower() == "http-response-jq":
                    surge6_features.add("http-response-jq")
                endpoints.update(extract_endpoints_from_pattern(tokens[1]))
        elif current_section == "Script":
            if re.match(r"^http-(?:request|response)\s+", s, re.IGNORECASE):
                # Loon .lpx script syntax: http-response ^https://... script-path=...
                m_lpx = re.match(r"^http-(?:request|response)\s+(\S+)", s, re.IGNORECASE)
                if m_lpx:
                    endpoints.update(extract_endpoints_from_pattern(m_lpx.group(1)))
                m_sp = re.search(r"\bscript-path\s*=\s*([^\s,]+)", s, re.IGNORECASE)
                if m_sp and m_sp.group(1) not in script_urls:
                    script_urls.append(m_sp.group(1))
            elif "=" in s:
                _, rhs = s.split("=", 1)
                params = security_audit.parse_script_kv(rhs.strip())
                pat = params.get("pattern", "")
                if pat:
                    endpoints.update(extract_endpoints_from_pattern(pat))
                spath = params.get("script-path", "")
                if spath and spath not in script_urls:
                    script_urls.append(spath)

    return {
        "metadata": metadata,
        "sections": sections,
        "rule_domains": sorted(rule_domains),
        "mitm_hosts": sorted(mitm_hosts),
        "endpoints": sorted(endpoints),
        "script_urls": script_urls,
        "surge6_features": sorted(surge6_features),
    }


def pre_audit_sgmodule(
    text: str,
    mitm_forbidden_keywords: list[str],
    protected_domains: set[str],
) -> dict[str, Any]:
    """Static safety pre-audit for an untrusted candidate .sgmodule."""
    issues: list[dict[str, str]] = []
    warnings: list[dict[str, str]] = []

    if "\x00" in text:
        issues.append({"severity": "CRITICAL", "rule": "binary-nul-bytes", "message": "Contains NUL bytes"})
    if security_audit.HTML_ERROR_RE.search(text[:4096]):
        issues.append({"severity": "CRITICAL", "rule": "html-error-page", "message": "Looks like HTML/error page"})
    m_uni = security_audit.FORBIDDEN_UNICODE_RE.search(text)
    if m_uni is not None:
        cp = ord(m_uni.group(0))
        issues.append({"severity": "CRITICAL", "rule": "trojan-source-unicode", "message": f"Hidden bidi/zero-width U+{cp:04X}"})

    current_section: str | None = None
    for line_no, raw_line in enumerate(text.splitlines(), 1):
        s = raw_line.strip()
        if not s or s.startswith("#") or s.startswith("//") or s.startswith(";"):
            continue
        sec_m = security_audit.SECTION_HEADER_RE.match(s)
        if sec_m:
            current_section = sec_m.group(1).strip()
            if current_section in RISKY_SGMODULE_SECTIONS:
                issues.append(
                    {"severity": "HIGH", "rule": "risky-section", "message": f"Contains [{current_section}] at L{line_no}"}
                )
            continue

        if current_section == "MITM" and "=" in s:
            key, val = [x.strip() for x in s.split("=", 1)]
            if key.lower() != "hostname":
                issues.append({"severity": "CRITICAL", "rule": "mitm-disallowed-key", "message": f"[MITM] sets '{key}' at L{line_no}"})
                continue
            val_body = val.removeprefix("%APPEND%").removeprefix("%INSERT%").strip()
            for host in [h.strip() for h in val_body.split(",") if h.strip()]:
                h_low = host.lower().lstrip("-")
                if security_audit.BROAD_WILDCARD_HOST_RE.match(h_low):
                    issues.append({"severity": "CRITICAL", "rule": "mitm-broad-wildcard", "message": f"Broad MITM wildcard '{host}' at L{line_no}"})
                if not host.startswith("-"):
                    if security_audit.MITM_AUTH_LABEL_RE.search(h_low):
                        issues.append({"severity": "CRITICAL", "rule": "mitm-auth-host", "message": f"Auth/login MITM host '{host}' at L{line_no}"})
                    for kw in mitm_forbidden_keywords:
                        if kw.lower() in h_low:
                            issues.append({"severity": "CRITICAL", "rule": "mitm-sensitive-host", "message": f"Sensitive MITM host '{host}' ({kw}) at L{line_no}"})
                            break

        elif current_section == "URL Rewrite":
            tokens = s.split()
            action = tokens[-1].lower() if tokens else ""
            if action in {"302", "307", "header"} or re.search(r"https?://", " ".join(tokens[1:]), re.IGNORECASE):
                issues.append({"severity": "CRITICAL", "rule": "rewrite-redirect", "message": f"Suspicious [URL Rewrite] redirect at L{line_no}: {s[:100]}"})

        elif current_section == "Header Rewrite":
            tokens = s.split()
            if len(tokens) >= 4 and tokens[3].lower() in {"authorization", "cookie", "set-cookie", "host", "proxy-authorization"}:
                issues.append({"severity": "CRITICAL", "rule": "header-rewrite-sensitive", "message": f"Modifies sensitive header '{tokens[3]}' at L{line_no}"})

        elif current_section == "Map Local":
            parts = s.split(None, 1)
            if len(parts) == 2 and security_audit.SUSPICIOUS_URL_OR_SCRIPT_RE.search(parts[1]):
                issues.append({"severity": "CRITICAL", "rule": "map-local-remote", "message": f"[Map Local] references remote URL/<script> at L{line_no}"})

        elif current_section == "Rule" and "," in s:
            rtype, rest = s.split(",", 1)
            rt_up = rtype.strip().upper()
            if rt_up in security_audit.FORBIDDEN_RULESET_TYPES:
                issues.append({"severity": "CRITICAL", "rule": "rule-forbidden-type", "message": f"Disallowed [Rule] type {rt_up} at L{line_no}"})
            elif rt_up in {"DOMAIN", "DOMAIN-SUFFIX"}:
                parts = [p.strip() for p in rest.split(",")]
                dom = parts[0].lower().lstrip(".")
                if dom in protected_domains:
                    issues.append({"severity": "CRITICAL", "rule": "rule-protected-domain", "message": f"Targets protected domain '{dom}' at L{line_no}"})
                pol = ""
                for tok in reversed(parts[1:]):
                    if tok.lower() not in security_audit.ALLOWED_RULE_OPTIONS:
                        pol = tok.upper()
                        break
                if pol and not pol.startswith("REJECT"):
                    warnings.append({"severity": "INFO", "rule": "rule-non-reject", "message": f"Uses policy '{pol}' on {dom} (L{line_no})"})

    status = "HIGH_RISK" if issues else "CLEAN"
    return {"status": status, "issues": issues, "warnings": warnings}


def _classify_js_audit(
    js_path: Path,
    raw_findings: list[dict[str, Any]],
    stats: dict[str, Any],
    stripped_clean: bool = False,
) -> dict[str, Any]:
    urls = stats.get("urls", [])
    domains = stats.get("domains", [])
    serverless_hits = sorted(
        {
            u
            for u in [*urls, *domains]
            if any(hint in u.lower() for hint in SERVERLESS_HINTS)
        }
    )
    hard_findings = [f for f in raw_findings if f.get("rule") in HARD_BACKDOOR_RULES]

    if not raw_findings:
        status = "CLEAN"
    elif stripped_clean:
        status = "CLEAN_AFTER_STRIP_ENV"
    elif serverless_hits:
        status = "EXTERNAL_WORKER_OR_SERVERLESS"
    elif hard_findings:
        status = "HIGH_RISK"
    elif urls or domains or stats.get("api_counts", {}).get("$httpClient", 0) > 0:
        status = "EXTERNAL_DEPS"
    else:
        status = "REVIEW_REQUIRED"

    return {
        "status": status,
        "bytes": stats.get("bytes", js_path.stat().st_size),
        "urls": urls[:15],
        "domains": domains[:15],
        "serverless_hits": serverless_hits[:10],
        "finding_rules": sorted({f.get("rule", "unknown") for f in raw_findings}),
        "finding_samples": [
            f"{f.get('severity', '?')}:{f.get('rule', '?')} - {f.get('message', '')[:120]}"
            for f in raw_findings[:5]
        ],
    }


def pre_audit_js_batch(js_paths: list[Path]) -> list[dict[str, Any]]:
    """Run parse-only js_ast_audit.mjs in --batch mode for multiple candidate JS files."""
    if not js_paths:
        return []
    batch_items = [(str(i), p, ZERO_TRUST_JS_POLICY) for i, p in enumerate(js_paths)]
    raw_map = security_audit.audit_js_batch(batch_items)

    # Second-pass batch for any files that had findings and contain Chavy Env()
    strip_candidates: list[tuple[int, Path, str]] = []
    for idx, p in enumerate(js_paths):
        findings, _ = raw_map.get(str(idx), ([], {}))
        if findings:
            text = p.read_text(encoding="utf-8", errors="replace")
            if "function Env(" in text and "box.dat" in text:
                strip_candidates.append((idx, p, text))

    stripped_clean_map: dict[int, dict[str, Any]] = {}
    if strip_candidates:
        with tempfile.TemporaryDirectory(prefix="xhs-strip-batch-") as tmp:
            tmp_dir = Path(tmp)
            strip_items: list[tuple[str, Path, dict[str, Any]]] = []
            for idx, p, text in strip_candidates:
                copied = tmp_dir / f"{idx}_{p.name}"
                copied.write_text(text, encoding="utf-8")
                try:
                    sync_resources.apply_sanitizers(copied, ["strip_chavy_env"])
                    strip_items.append((str(idx), copied, ZERO_TRUST_JS_POLICY))
                except Exception:
                    pass
            if strip_items:
                s_map = security_audit.audit_js_batch(strip_items)
                for idx_s, (sf, ss) in s_map.items():
                    if not sf:
                        stripped_clean_map[int(idx_s)] = ss

    out: list[dict[str, Any]] = []
    for idx, p in enumerate(js_paths):
        raw_findings, stats = raw_map.get(str(idx), ([], {}))
        stripped_clean = idx in stripped_clean_map
        if stripped_clean:
            stats = stripped_clean_map[idx] or stats
        out.append(_classify_js_audit(p, raw_findings, stats, stripped_clean=stripped_clean))
    return out


def pre_audit_js_file(js_path: Path) -> dict[str, Any]:
    """Run parse-only js_ast_audit.mjs on a single candidate JS file without executing it."""
    return pre_audit_js_batch([js_path])[0]


def compute_candidate_diff(
    local_mod_features: dict[str, Any],
    local_js_endpoints: set[str],
    cand_mod_features: dict[str, Any] | None,
    cand_js_endpoints: set[str],
    ignored_rules: set[str] | None = None,
    ignored_endpoints: set[str] | None = None,
) -> dict[str, Any]:
    ignored_rules_norm = {r.strip() for r in (ignored_rules or set()) if r.strip()}
    ignored_ep_norm = {e.strip().lower() for e in (ignored_endpoints or set()) if e.strip()}

    local_rules = set(local_mod_features.get("rule_domains", [])) | ignored_rules_norm
    local_mitm = set(local_mod_features.get("mitm_hosts", []))
    local_endpoints = set(local_mod_features.get("endpoints", [])) | local_js_endpoints | ignored_ep_norm

    cand_rules = set(cand_mod_features.get("rule_domains", [])) if cand_mod_features else set()
    cand_mitm = set(cand_mod_features.get("mitm_hosts", [])) if cand_mod_features else set()
    cand_endpoints = (set(cand_mod_features.get("endpoints", [])) if cand_mod_features else set()) | cand_js_endpoints

    # Precompile local DOMAIN-WILDCARD regexes once outside the candidate loop
    local_wildcard_res = [
        re.compile("^" + re.escape(r.split(":", 1)[1]).replace(r"\*", "[^.]+") + "$")
        for r in local_rules
        if r.startswith("DOMAIN-WILDCARD:")
    ]

    def is_covered_by_local_rule(rule_entry: str) -> bool:
        if rule_entry in local_rules:
            return True
        if ":" not in rule_entry:
            return False
        rtype, val = rule_entry.split(":", 1)
        if rtype == "DOMAIN":
            for wc_re in local_wildcard_res:
                if wc_re.match(val):
                    return True
        return False

    new_rules = sorted(r for r in cand_rules if not is_covered_by_local_rule(r))
    new_mitm = sorted(h for h in cand_mitm if h not in local_mitm)

    # Endpoint comparison: consider an endpoint covered if it's a substring/superstring of a local endpoint
    def is_endpoint_covered(ep: str) -> bool:
        if ep in local_endpoints:
            return True
        for lep in local_endpoints:
            if ep.endswith(lep) or lep.endswith(ep):
                return True
        return False

    new_endpoints = sorted(ep for ep in cand_endpoints if not is_endpoint_covered(ep))

    return {
        "new_rule_domains": new_rules[:25],
        "new_mitm_hosts": new_mitm[:15],
        "new_api_endpoints": new_endpoints[:25],
        "has_novel_signals": bool(new_rules or new_endpoints),
    }


class GitHubClient:
    """GitHub REST API helper using GITHUB_TOKEN/GH_TOKEN env, cached `gh auth token`, or `gh api` fallback."""

    def __init__(self) -> None:
        self.token = os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN") or ""
        self.has_gh = shutil.which("gh") is not None
        self.rate_limited = False
        if not self.token and self.has_gh:
            try:
                res = subprocess.run(
                    ["gh", "auth", "token"],
                    capture_output=True,
                    text=True,
                    timeout=5,
                    check=False,
                )
                tok = res.stdout.strip()
                if res.returncode == 0 and tok:
                    self.token = tok
            except Exception:
                pass

    def api_get_json(self, path: str) -> Any | None:
        if self.token:
            url = f"https://api.github.com/{path.lstrip('/')}"
            req = urllib.request.Request(
                url,
                headers={
                    "Accept": "application/vnd.github+json",
                    "Authorization": f"Bearer {self.token}",
                    "User-Agent": "Hawk-Song-Surge-Discovery/1.0",
                    "X-GitHub-Api-Version": "2022-11-28",
                },
            )
            try:
                with urllib.request.urlopen(req, timeout=20) as resp:
                    return json.loads(resp.read().decode("utf-8"))
            except urllib.error.HTTPError as exc:
                if exc.code in (403, 429):
                    self.rate_limited = True
                return None
            except Exception:
                return None

        if self.has_gh:
            try:
                res = subprocess.run(
                    ["gh", "api", path.lstrip("/")],
                    capture_output=True,
                    text=True,
                    timeout=20,
                    check=False,
                )
                if res.returncode == 0 and res.stdout.strip():
                    return json.loads(res.stdout)
                if "rate limit" in (res.stderr or "").lower():
                    self.rate_limited = True
                return None
            except Exception:
                return None

        # Unauthenticated fallback (60 req/hr)
        url = f"https://api.github.com/{path.lstrip('/')}"
        req = urllib.request.Request(
            url,
            headers={
                "Accept": "application/vnd.github+json",
                "User-Agent": "Hawk-Song-Surge-Discovery/1.0",
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=20) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            if exc.code in (403, 429):
                self.rate_limited = True
            return None
        except Exception:
            return None

    def get_latest_file_commit(self, repo: str, branch: str, file_path: str) -> dict[str, str] | None:
        q_branch = urllib.parse.quote(branch, safe="")
        q_path = urllib.parse.quote(file_path, safe="")
        data = self.api_get_json(f"repos/{repo}/commits?sha={q_branch}&path={q_path}&per_page=1")
        if not isinstance(data, list) or not data:
            return None
        c = data[0]
        commit = c.get("commit", {})
        committer = commit.get("committer") or commit.get("author") or {}
        msg = (commit.get("message") or "").splitlines()[0][:120]
        return {
            "sha": str(c.get("sha", ""))[:7],
            "date": str(committer.get("date", "")),
            "message": msg,
            "html_url": str(c.get("html_url", "")),
        }

    def fetch_raw_text(self, repo: str, branch: str, file_path: str) -> str | None:
        q_branch = urllib.parse.quote(branch, safe="/")
        q_path = urllib.parse.quote(file_path, safe="/")
        url = f"https://raw.githubusercontent.com/{repo}/{q_branch}/{q_path}"
        req = urllib.request.Request(url, headers={"User-Agent": "Hawk-Song-Surge-Discovery/1.0"})
        try:
            with urllib.request.urlopen(req, timeout=20) as resp:
                data = resp.read(1_000_000)
                return data.decode("utf-8", errors="replace")
        except Exception:
            return None

    def search_code(self, query: str, per_page: int = 8) -> list[dict[str, Any]]:
        q = urllib.parse.quote(f"{query} -repo:Hawk-Song/surge", safe="")
        data = self.api_get_json(f"search/code?q={q}&per_page={per_page}")
        if not isinstance(data, dict):
            return []
        items = data.get("items")
        return items if isinstance(items, list) else []

    def get_repo_meta(self, repo: str) -> dict[str, Any] | None:
        data = self.api_get_json(f"repos/{repo}")
        return data if isinstance(data, dict) else None


def inspect_module(
    mod_cfg: dict[str, Any],
    gh: GitHubClient,
    mitm_forbidden_keywords: list[str],
    protected_domains: set[str],
    recent_days: int,
    include_search: bool,
    tmp_dir: Path,
    *,
    sleep_after_search: bool = True,
) -> dict[str, Any]:
    mod_id = mod_cfg["id"]
    local_mod_path = REPO_ROOT / mod_cfg["local_module"]
    local_scripts = mod_cfg.get("local_scripts", [])
    ignored_rules = set(mod_cfg.get("ignored_rules", []))
    ignored_endpoints = set(mod_cfg.get("ignored_endpoints", []))

    local_mod_text = local_mod_path.read_text(encoding="utf-8", errors="replace") if local_mod_path.exists() else ""
    local_mod_features = extract_sgmodule_features(local_mod_text)

    local_js_endpoints: set[str] = set()
    for sp in local_scripts:
        p = REPO_ROOT / sp
        if p.exists():
            local_js_endpoints.update(extract_js_endpoints(p.read_text(encoding="utf-8", errors="replace")))

    local_last_commit = get_local_git_last_commit_iso([mod_cfg["local_module"], *local_scripts])
    local_dt = parse_iso_datetime(local_last_commit)
    now_utc = dt.datetime.now(dt.timezone.utc)
    recent_cutoff = now_utc - dt.timedelta(days=recent_days)

    sources = mod_cfg.get("watch_sources", [])
    known_repos = {src["repo"].lower() for src in sources}

    def fetch_source(src_idx: int, src: dict[str, Any]) -> dict[str, Any]:
        repo = src["repo"]
        branch = src["branch"]
        mod_path = src.get("module_path", "")
        script_paths = src.get("script_paths", [])

        mod_commit = gh.get_latest_file_commit(repo, branch, mod_path) if mod_path else None
        script_commits: dict[str, dict[str, str] | None] = {}
        for sp in script_paths:
            script_commits[sp] = gh.get_latest_file_commit(repo, branch, sp)

        all_dates = [
            d
            for d in [
                parse_iso_datetime(mod_commit["date"]) if mod_commit else None,
                *(parse_iso_datetime(c["date"]) if c else None for c in script_commits.values()),
            ]
            if d is not None
        ]
        latest_dt = max(all_dates) if all_dates else None
        latest_date_iso = latest_dt.isoformat() if latest_dt else None

        updated_after_local = bool(latest_dt and local_dt and latest_dt > local_dt)
        is_recent = bool(latest_dt and latest_dt >= recent_cutoff)
        should_inspect_content = updated_after_local or is_recent or mod_cfg.get("owned_locally", False)

        cand_mod_features: dict[str, Any] | None = None
        mod_audit: dict[str, Any] | None = None
        staged_js: list[tuple[str, Path]] = []
        cand_js_endpoints: set[str] = set()

        if should_inspect_content:
            if mod_path:
                cand_mod_text = gh.fetch_raw_text(repo, branch, mod_path)
                if cand_mod_text:
                    cand_mod_features = extract_sgmodule_features(cand_mod_text)
                    mod_audit = pre_audit_sgmodule(cand_mod_text, mitm_forbidden_keywords, protected_domains)
            for idx, sp in enumerate(script_paths):
                cand_js_text = gh.fetch_raw_text(repo, branch, sp)
                if cand_js_text:
                    cand_js_endpoints.update(extract_js_endpoints(cand_js_text))
                    js_file = tmp_dir / f"{mod_id}_{src_idx}_{repo.replace('/', '_')}_{idx}.js"
                    js_file.write_text(cand_js_text, encoding="utf-8")
                    staged_js.append((sp, js_file))

        return {
            "src": src,
            "mod_commit": mod_commit,
            "script_commits": script_commits,
            "latest_date_iso": latest_date_iso,
            "updated_after_local": updated_after_local,
            "is_recent": is_recent,
            "should_inspect_content": should_inspect_content,
            "cand_mod_features": cand_mod_features,
            "mod_audit": mod_audit,
            "staged_js": staged_js,
            "cand_js_endpoints": cand_js_endpoints,
        }

    # Fetch all watched sources concurrently
    fetched_sources: list[dict[str, Any]] = []
    if sources:
        with concurrent.futures.ThreadPoolExecutor(max_workers=min(8, len(sources))) as pool:
            futs = [pool.submit(fetch_source, idx, src) for idx, src in enumerate(sources)]
            fetched_sources = [f.result() for f in futs]

    # Run a single batched Node JS AST audit across all candidate scripts for this module
    all_js_paths: list[Path] = []
    for fs_item in fetched_sources:
        for _, p in fs_item["staged_js"]:
            all_js_paths.append(p)
    all_js_audits = pre_audit_js_batch(all_js_paths)
    js_cursor = 0

    watched_results: list[dict[str, Any]] = []
    module_actionable = False

    for fs_item in fetched_sources:
        src = fs_item["src"]
        js_audits: list[dict[str, Any]] = []
        for sp, _ in fs_item["staged_js"]:
            audit = all_js_audits[js_cursor]
            js_cursor += 1
            audit["path"] = sp
            js_audits.append(audit)

        diff = (
            compute_candidate_diff(
                local_mod_features,
                local_js_endpoints,
                fs_item["cand_mod_features"],
                fs_item["cand_js_endpoints"],
                ignored_rules=ignored_rules,
                ignored_endpoints=ignored_endpoints,
            )
            if fs_item["should_inspect_content"]
            else {"new_rule_domains": [], "new_mitm_hosts": [], "new_api_endpoints": [], "has_novel_signals": False}
        )

        mod_audit = fs_item["mod_audit"]
        js_statuses = [a["status"] for a in js_audits]
        if (mod_audit and mod_audit["status"] == "HIGH_RISK") or "HIGH_RISK" in js_statuses:
            sec_status = "HIGH_RISK"
        elif "EXTERNAL_WORKER_OR_SERVERLESS" in js_statuses:
            sec_status = "EXTERNAL_WORKER_OR_SERVERLESS"
        elif "EXTERNAL_DEPS" in js_statuses or "REVIEW_REQUIRED" in js_statuses:
            sec_status = "REVIEW_REQUIRED"
        elif "CLEAN_AFTER_STRIP_ENV" in js_statuses:
            sec_status = "CLEAN_AFTER_STRIP_ENV"
        elif mod_audit or js_audits:
            sec_status = "CLEAN"
        else:
            sec_status = "NOT_FETCHED"

        is_primary_synced = (not mod_cfg.get("owned_locally", False)) and ("当前主上游" in src.get("label", ""))
        src_actionable = False
        if sec_status != "HIGH_RISK":
            if fs_item["updated_after_local"]:
                if mod_cfg.get("owned_locally", False) or not is_primary_synced or diff["has_novel_signals"]:
                    src_actionable = True

        if src_actionable:
            module_actionable = True

        watched_results.append(
            {
                "label": src["label"],
                "repo": src["repo"],
                "branch": src["branch"],
                "module_path": src.get("module_path", ""),
                "script_paths": src.get("script_paths", []),
                "notes": src.get("notes", ""),
                "latest_commit_date": fs_item["latest_date_iso"],
                "module_commit": fs_item["mod_commit"],
                "script_commits": {k: v for k, v in fs_item["script_commits"].items() if v},
                "updated_after_local": fs_item["updated_after_local"],
                "is_recent": fs_item["is_recent"],
                "security_status": sec_status,
                "module_audit": mod_audit,
                "js_audits": js_audits,
                "diff": diff,
                "actionable": src_actionable,
            }
        )

    # Optional GitHub global code discovery for brand-new community modules
    discovered_candidates: list[dict[str, Any]] = []
    if include_search and not gh.rate_limited:
        seen_new_repos: set[str] = set()
        for query in mod_cfg.get("github_search_queries", [])[:1]:
            items = gh.search_code(query, per_page=8)
            for item in items:
                repo_info = item.get("repository") or {}
                full_name = str(repo_info.get("full_name", ""))
                if not full_name or full_name.lower() in known_repos or full_name.lower() in seen_new_repos:
                    continue
                if repo_info.get("fork"):
                    continue
                seen_new_repos.add(full_name.lower())
                meta = gh.get_repo_meta(full_name)
                if not meta or meta.get("fork") or meta.get("archived"):
                    continue
                pushed_at = meta.get("pushed_at")
                pushed_dt = parse_iso_datetime(pushed_at)
                stars = int(meta.get("stargazers_count") or 0)
                if pushed_dt and pushed_dt >= (now_utc - dt.timedelta(days=180)):
                    file_path = str(item.get("path", ""))
                    default_branch = str(meta.get("default_branch", "main"))
                    file_commit = gh.get_latest_file_commit(full_name, default_branch, file_path)
                    fc_dt = parse_iso_datetime(file_commit["date"]) if file_commit else None
                    is_fresh = bool(fc_dt and fc_dt >= recent_cutoff)
                    cand_entry = {
                        "repo": full_name,
                        "branch": default_branch,
                        "path": file_path,
                        "stars": stars,
                        "pushed_at": pushed_at,
                        "file_commit": file_commit,
                        "html_url": str(item.get("html_url", "")),
                        "is_fresh": is_fresh,
                    }
                    # Quick pre-audit & diff if recently updated
                    if is_fresh:
                        raw_mod = gh.fetch_raw_text(full_name, default_branch, file_path)
                        if raw_mod:
                            feats = extract_sgmodule_features(raw_mod)
                            cand_entry["module_audit"] = pre_audit_sgmodule(
                                raw_mod, mitm_forbidden_keywords, protected_domains
                            )
                            cand_entry["diff"] = compute_candidate_diff(
                                local_mod_features,
                                local_js_endpoints,
                                feats,
                                set(),
                                ignored_rules=ignored_rules,
                                ignored_endpoints=ignored_endpoints,
                            )
                            newer_than_local = bool(fc_dt and (not local_dt or fc_dt > local_dt))
                            if (
                                newer_than_local
                                and cand_entry["module_audit"]["status"] != "HIGH_RISK"
                                and cand_entry["diff"]["has_novel_signals"]
                                and stars >= 5
                            ):
                                module_actionable = True
                    discovered_candidates.append(cand_entry)
                if len(discovered_candidates) >= 4:
                    break
            # Respect GitHub code search rate limit (10 req/min -> <= 1 req per 6.2s), skip trailing sleep
            if sleep_after_search:
                time.sleep(6.2)

    return {
        "id": mod_id,
        "name": mod_cfg["name"],
        "priority": mod_cfg.get("priority", "normal"),
        "owned_locally": mod_cfg.get("owned_locally", False),
        "local_module": mod_cfg["local_module"],
        "local_scripts": local_scripts,
        "local_last_commit": local_last_commit,
        "actionable": module_actionable,
        "watched_sources": watched_results,
        "discovered_candidates": discovered_candidates,
    }


def render_markdown_report(report: dict[str, Any]) -> str:
    local_owned_ids = [f"`{m['id']}`" for m in report["modules"] if m.get("owned_locally")]
    local_owned_str = "、".join(local_owned_ids) if local_owned_ids else "无"

    lines: list[str] = [
        f"## Surge App/Web 模块多源更新巡检报告（{report['generated_at'][:10]}）",
        "",
        f"- 巡检模块总数：{report['total_modules']}（本地维护优先检查：{local_owned_str}）",
        f"- 发现潜在可合并更新的模块数：**{report['actionable_count']}**",
        f"- 近期窗口：近 {report['recent_days']} 天 | GitHub 全网检索：{'开启' if report['include_search'] else '关闭'}"
        + ("（触发 API 限流，部分搜索已跳过）" if report.get("rate_limited") else ""),
        "",
        "### 总览",
        "",
        "| 模块 | 分类 | 维护方式 | 本地最后更新 | 最新参考源更新 | 状态 |",
        "| :--- | :---: | :---: | :---: | :---: | :---: |",
    ]

    for mod in report["modules"]:
        category = "Web" if str(mod.get("local_module", "")).startswith("modules/web/") else "App"
        owned = "本地维护" if mod["owned_locally"] else "上游同步"
        local_d = fmt_date(mod["local_last_commit"])
        src_dates = [
            parse_iso_datetime(s["latest_commit_date"])
            for s in mod["watched_sources"]
            if s.get("latest_commit_date")
        ]
        max_src_d = max(src_dates).strftime("%Y-%m-%d") if src_dates else "-"
        badge = "**需关注 / 有候选更新**" if mod["actionable"] else "无新增差异"
        lines.append(f"| `{mod['id']}` ({mod['name']}) | {category} | {owned} | {local_d} | {max_src_d} | {badge} |")

    lines.append("")
    lines.append("### 分模块详情")
    lines.append("")

    for mod in report["modules"]:
        status_tag = "🔔 有候选更新" if mod["actionable"] else "✅ 暂无新差异"
        lines.append(f"#### `{mod['id']}` — {mod['name']}（{status_tag}）")
        lines.append("")
        lines.append("| 参考上游 | 最新提交日期 | 安全预审 | 新增规则/接口信号 | 备注 |")
        lines.append("| :--- | :---: | :---: | :--- | :--- |")

        for src in mod["watched_sources"]:
            date_s = fmt_date(src["latest_commit_date"])
            if src["updated_after_local"]:
                date_s = f"**{date_s}** (新于本地)"
            sec = src["security_status"]
            diff = src["diff"]
            sig_parts: list[str] = []
            if diff["new_rule_domains"]:
                sig_parts.append(f"规则 +{len(diff['new_rule_domains'])}: `{', '.join(diff['new_rule_domains'][:3])}`")
            if diff["new_api_endpoints"]:
                sig_parts.append(f"接口 +{len(diff['new_api_endpoints'])}: `{', '.join(diff['new_api_endpoints'][:3])}`")
            if diff["new_mitm_hosts"]:
                sig_parts.append(f"MITM +{len(diff['new_mitm_hosts'])}")
            for ja in src.get("js_audits", []):
                if ja.get("serverless_hits"):
                    sig_parts.append(f"⚠️ Serverless: `{', '.join(ja['serverless_hits'][:2])}`")
            signals = "<br>".join(sig_parts) if sig_parts else "-"
            lines.append(
                f"| [{src['label']}](https://github.com/{src['repo']}) | {date_s} | `{sec}` | {signals} | {src['notes']} |"
            )

        if mod["discovered_candidates"]:
            lines.append("")
            lines.append("**GitHub 全网新发现候选（近 180 天活跃非 Fork 仓库）**：")
            for cand in mod["discovered_candidates"]:
                fc_date = fmt_date(cand["file_commit"]["date"]) if cand.get("file_commit") else fmt_date(cand.get("pushed_at"))
                sec_s = cand.get("module_audit", {}).get("status", "UNSCANNED")
                ep_cnt = len(cand.get("diff", {}).get("new_api_endpoints", []))
                rule_cnt = len(cand.get("diff", {}).get("new_rule_domains", []))
                extra = f"，预审 `{sec_s}`，新规则 +{rule_cnt} / 新接口 +{ep_cnt}" if cand.get("is_fresh") else ""
                lines.append(
                    f"- [{cand['repo']}]({cand['html_url']}) (`{cand['path']}`, ⭐ {cand['stars']}, 更新 `{fc_date}`{extra})"
                )

        lines.append("")

    return "\n".join(lines).rstrip() + "\n"


def main() -> int:
    parser = argparse.ArgumentParser(description="Discover & pre-audit upstream Surge App module updates.")
    parser.add_argument("--config", type=Path, default=DEFAULT_WATCH_SOURCES, help="Path to watch_sources.json")
    parser.add_argument("--manifest", type=Path, default=DEFAULT_MANIFEST, help="Path to manifest.json")
    parser.add_argument("--module", action="append", default=[], help="Filter to specific module id(s); repeatable")
    parser.add_argument("--recent-days", type=int, default=45, help="Window in days to flag recently active alternatives")
    parser.add_argument("--no-search", action="store_true", help="Skip GitHub global code search")
    parser.add_argument("--report-md", type=Path, default=None, help="Write Markdown report to path")
    parser.add_argument("--report-json", type=Path, default=None, help="Write JSON report to path")
    args = parser.parse_args()

    watch_cfg = json.loads(args.config.read_text(encoding="utf-8"))
    manifest = json.loads(args.manifest.read_text(encoding="utf-8"))
    mitm_forbidden_keywords = manifest.get("mitm_forbidden_keywords", [])
    protected_domains = {d.lower() for d in manifest.get("protected_domains", [])}

    modules_cfg = watch_cfg.get("modules", [])
    if args.module:
        wanted = {m.strip().lower() for m in args.module}
        modules_cfg = [m for m in modules_cfg if m["id"].lower() in wanted]
        if not modules_cfg:
            print(f"No matching module id(s) found for: {args.module}", file=sys.stderr)
            return 1

    gh = GitHubClient()
    results: list[dict[str, Any]] = []
    with tempfile.TemporaryDirectory(prefix="surge-discover-") as tmp:
        tmp_dir = Path(tmp)
        total_mods = len(modules_cfg)
        for mod_idx, mod_cfg in enumerate(modules_cfg):
            results.append(
                inspect_module(
                    mod_cfg=mod_cfg,
                    gh=gh,
                    mitm_forbidden_keywords=mitm_forbidden_keywords,
                    protected_domains=protected_domains,
                    recent_days=args.recent_days,
                    include_search=not args.no_search,
                    tmp_dir=tmp_dir,
                    sleep_after_search=(mod_idx + 1 < total_mods),
                )
            )

    actionable_count = sum(1 for r in results if r["actionable"])
    report = {
        "generated_at": dt.datetime.now(dt.timezone.utc).isoformat(),
        "total_modules": len(results),
        "actionable_count": actionable_count,
        "recent_days": args.recent_days,
        "include_search": not args.no_search,
        "rate_limited": gh.rate_limited,
        "modules": results,
    }

    md = render_markdown_report(report)
    if args.report_md:
        args.report_md.parent.mkdir(parents=True, exist_ok=True)
        args.report_md.write_text(md, encoding="utf-8")
    if args.report_json:
        args.report_json.parent.mkdir(parents=True, exist_ok=True)
        args.report_json.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    if not args.report_md and not args.report_json:
        print(md)
    else:
        print(f"Discovery complete: checked {len(results)} module(s), {actionable_count} actionable.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

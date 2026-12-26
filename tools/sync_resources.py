#!/usr/bin/env python3
"""
Safe staged synchronization script for mirrored Surge resources.

Workflow:
  1. Download all upstream resources declared in tools/manifest.json into a temp staging dir.
  2. Apply deterministic URL rewrites (e.g. pointing .sgmodule script-path to Hawk-Song/surge).
  3. Run multi-layer backdoor & integrity audit (tools/security_audit.py) on ALL staged files
     against the current repository baseline.
  4. FAIL-CLOSED: Only promote files into the repository if 100% of downloads AND security
     checks pass. Never commit or overwrite files when any security finding is raised.

Exit codes:
  0 - Success (all resources downloaded, audited, and promoted cleanly)
  2 - Security audit FAILED (blocked before touching repo files)
  3 - Upstream download/network failure (blocked before touching repo files)
"""

from __future__ import annotations

import argparse
import json
import re
import shutil
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_MANIFEST = REPO_ROOT / "tools" / "manifest.json"

sys.path.insert(0, str(Path(__file__).resolve().parent))
import security_audit  # noqa: E402

USER_AGENT = "curl/8.5.0"

MINIMAL_LOCAL_ENV_SHIM = """// Minimal local-only Env shim (replaces unused Chavy Env boilerplate containing require/network/cookie code)
function Env(name) {
  return {
    name,
    getdata(k) {
      if (typeof $persistentStore !== "undefined") return $persistentStore.read(k);
      if (typeof $prefs !== "undefined") return $prefs.valueForKey(k);
      return null;
    },
    setdata(v, k) {
      if (typeof $persistentStore !== "undefined") return $persistentStore.write(String(v), k);
      if (typeof $prefs !== "undefined") return $prefs.setValueForKey(String(v), k);
      return false;
    },
    log(...args) {
      console.log(args.join(" "));
    },
    done(obj = {}) {
      if (typeof $done === "function") $done(obj);
    },
  };
}
"""

WEIBO_SAFE_DISPATCH_REPLACEMENT = (
    "const __SAFE_HANDLERS__ = { removeCards, removeTimeLine, containerHandler, itemExtendHandler, "
    "nextVideoHandler, removeCheckin, removeComments, removeHome, removeMain, removeMediaHomelist, "
    "removeMsgAd, removePage, removeRepost, removeSearch, removeSearchMain, removeVideoRemind, "
    "skinPreviewHandler, tabSkinHandler, topicHandler, userHandler };\n"
    "const func = __SAFE_HANDLERS__[method];\n"
    'if (typeof func !== "function") throw new Error("Unknown handler: " + method);'
)

FAILOPEN_GUARD_MARKER = "/* __SURGE_FAILOPEN_GUARD__ */"
FAILOPEN_GUARD_PREFIX = (
    f"{FAILOPEN_GUARD_MARKER}\n"
    "(() => {\n"
    '  if (typeof $response === "undefined" || !$response || typeof $response.body !== "string") {\n'
    '    if (typeof $done === "function") $done({});\n'
    "    return;\n"
    "  }\n"
    '  const __s = typeof $response.status === "number" ? $response.status : (typeof $response.statusCode === "number" ? $response.statusCode : 200);\n'
    "  if (__s < 200 || __s >= 300) {\n"
    '    if (typeof $done === "function") $done({});\n'
    "    return;\n"
    "  }\n"
    "  const __b = $response.body;\n"
    "  let __c = -1;\n"
    "  for (let __i = 0; __i < __b.length; __i++) {\n"
    "    const __ch = __b.charCodeAt(__i);\n"
    "    if (__ch !== 32 && __ch !== 9 && __ch !== 10 && __ch !== 13 && __ch !== 0xfeff) { __c = __ch; break; }\n"
    "  }\n"
    "  if (__c !== 123 && __c !== 91) {\n"
    '    if (typeof $done === "function") $done({});\n'
    "    return;\n"
    "  }\n"
    "  try {\n"
)
FAILOPEN_GUARD_SUFFIX = (
    "\n  } catch (_) {\n"
    '    if (typeof $done === "function") $done({});\n'
    "  }\n"
    "})();\n"
)


def _modernize_sgmodule_surge6(text: str) -> str:
    """Deterministically upgrade an upstream .sgmodule to modern Surge 6 syntax and safety limits."""
    lines = text.splitlines()
    out: list[str] = []
    section: str | None = None
    seen_script_names: dict[str, int] = {}

    for raw in lines:
        s = raw.strip()
        if not s or s.startswith("#") or s.startswith("//") or s.startswith(";"):
            out.append(raw)
            continue

        sec_m = re.match(r"^\[([^\]]+)\]$", s)
        if sec_m:
            section = sec_m.group(1).strip()
            out.append(raw)
            continue

        if section == "Rule":
            line = raw
            # Upgrade legacy (PROTOCOL,QUIC) -> (PROTOCOL,UDP),(DEST-PORT,443)
            if "(PROTOCOL,QUIC)" in line:
                line = line.replace("(PROTOCOL,QUIC)", "(PROTOCOL,UDP),(DEST-PORT,443)")
            # Upgrade UDP/443 QUIC REJECT -> REJECT-NO-DROP for instant TCP fallback
            if "(PROTOCOL,UDP)" in line and "(DEST-PORT,443)" in line and line.rstrip().endswith(",REJECT"):
                line = line.rstrip()[:-7] + ",REJECT-NO-DROP"
            # Add extended-matching,pre-matching to bare DOMAIN/DOMAIN-SUFFIX REJECT* rules
            m_dom = re.match(r"^(DOMAIN(?:-SUFFIX)?,[^,]+,(?:REJECT|REJECT-DROP|REJECT-NO-DROP))(?:\s*)$", line.strip())
            if m_dom:
                line = m_dom.group(1) + ",extended-matching,pre-matching"
            elif re.match(r"^(DOMAIN(?:-SUFFIX)?,[^,]+,(?:REJECT|REJECT-DROP|REJECT-NO-DROP),pre-matching)$", line.strip()):
                parts = line.strip().rsplit(",pre-matching", 1)
                line = parts[0] + ",extended-matching,pre-matching"
            out.append(line)
            continue

        if section == "Body Rewrite":
            line = raw
            # Harden known unsafe upstream JQ filters against null/non-object/non-array payloads
            line = line.replace(
                "'del(.items[] | select(.category == \"group\"))'",
                "'if (type == \"object\" and (.items | type) == \"array\") then .items |= map(select(type != \"object\" or .category != \"group\")) else . end'",
            )
            line = line.replace(
                "'del(.data.banner)'",
                "'if (type == \"object\" and (.data | type) == \"object\") then del(.data.banner) else . end'",
            )
            out.append(line)
            continue

        if section == "Script" and "=" in raw:
            name_raw, rhs = raw.split("=", 1)
            name = name_raw.strip()
            count = seen_script_names.get(name, 0) + 1
            seen_script_names[name] = count
            unique_name = name if count == 1 else f"{name} #{count}"

            # Parse comma-separated k=v tokens while preserving quotes & inline #!REQUIREMENT
            rhs_clean = security_audit.strip_inline_requirement(rhs.strip())
            trailing_req = rhs.strip()[len(rhs_clean):]

            tokens: list[str] = []
            buf: list[str] = []
            in_q = False
            for idx, ch in enumerate(rhs_clean):
                if ch == '"' and (idx == 0 or rhs_clean[idx - 1] != "\\"):
                    in_q = not in_q
                    buf.append(ch)
                elif ch == "," and not in_q:
                    tokens.append("".join(buf).strip())
                    buf = []
                else:
                    buf.append(ch)
            if buf:
                tokens.append("".join(buf).strip())

            kv_list: list[tuple[str, str]] = []
            keys_present: set[str] = set()
            script_type = ""
            requires_body = False

            for tok in tokens:
                if "=" not in tok:
                    continue
                k, v = tok.split("=", 1)
                k_low = k.strip().lower()
                v_clean = v.strip()
                if k_low == "type":
                    script_type = v_clean.lower()
                elif k_low == "requires-body":
                    if v_clean == "1":
                        v_clean = "true"
                    elif v_clean == "0":
                        v_clean = "false"
                    requires_body = v_clean.lower() == "true"
                elif k_low == "binary-body-mode":
                    if v_clean == "1":
                        v_clean = "true"
                    elif v_clean == "0":
                        v_clean = "false"
                elif k_low == "max-size" and v_clean == "-1":
                    v_clean = "8388608"
                kv_list.append((k_low, v_clean))
                keys_present.add(k_low)

            # Insert finite max-size and explicit timeout right before script-path if missing
            insert_extras: list[tuple[str, str]] = []
            if requires_body and "max-size" not in keys_present:
                insert_extras.append(("max-size", "4194304"))
            if "timeout" not in keys_present:
                insert_extras.append(("timeout", "10" if script_type == "http-request" else "15"))

            if insert_extras:
                sp_idx = next((i for i, (k, _) in enumerate(kv_list) if k == "script-path"), len(kv_list))
                kv_list = kv_list[:sp_idx] + insert_extras + kv_list[sp_idx:]

            rebuilt = ", ".join(f"{k}={v}" for k, v in kv_list)
            out.append(f"{unique_name} = {rebuilt}{trailing_req}")
            continue

        out.append(raw)

    return "\n".join(out) + ("\n" if text.endswith("\n") else "")


def encode_url(url: str) -> str:
    parts = urllib.parse.urlsplit(url)
    enc_path = urllib.parse.quote(parts.path, safe="/%")
    return urllib.parse.urlunsplit((parts.scheme, parts.netloc, enc_path, parts.query, parts.fragment))


def download_with_retry(url: str, dest: Path, retries: int = 3, timeout: int = 30) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    req_url = encode_url(url)
    last_err: Exception | None = None
    for attempt in range(1, retries + 1):
        try:
            req = urllib.request.Request(
                req_url,
                headers={
                    "User-Agent": USER_AGENT,
                    "Accept": "text/plain, */*;q=0.8",
                },
            )
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                status = getattr(resp, "status", 200)
                if status != 200:
                    raise RuntimeError(f"HTTP {status} for {url}")
                data = resp.read()
            dest.write_bytes(data)
            return
        except (urllib.error.URLError, TimeoutError, OSError, RuntimeError) as exc:
            last_err = exc
            if attempt < retries:
                time.sleep(2 * attempt)
    raise RuntimeError(f"Failed to download {url} after {retries} attempts: {last_err}")


def apply_rewrites(path: Path, rewrites: list[dict[str, str]]) -> None:
    if not rewrites:
        return
    text = path.read_text(encoding="utf-8")
    for rw in rewrites:
        src = rw["from"]
        dst = rw["to"]
        if src not in text:
            raise ValueError(
                f"Expected rewrite pattern {src!r} not found in {path.name} "
                f"(upstream may have changed script URL!)"
            )
        text = text.replace(src, dst)
    path.write_text(text, encoding="utf-8")


def apply_sanitizers(path: Path, sanitizers: list[str]) -> None:
    if not sanitizers:
        return
    text = path.read_text(encoding="utf-8")
    for name in sanitizers:
        if name == "strip_chavy_env":
            m = re.search(r"function\s+Env\s*\(\s*t\s*,\s*e\s*\)\s*\{", text)
            if not m:
                raise ValueError(f"strip_chavy_env: Chavy function Env(t,e) not found in {path.name}")
            # Find the exact closing brace matching `function Env(t,e){` (never drops trailing code!)
            start = m.start()
            i = m.end() - 1
            depth = 0
            in_str: str | None = None
            end_pos = -1
            while i < len(text):
                ch = text[i]
                if in_str:
                    if ch == "\\" and i + 1 < len(text):
                        i += 2
                        continue
                    if ch == in_str:
                        in_str = None
                else:
                    if ch in ("'", '"', "`"):
                        in_str = ch
                    elif ch == "{":
                        depth += 1
                    elif ch == "}":
                        depth -= 1
                        if depth == 0:
                            end_pos = i + 1
                            break
                i += 1
            if end_pos == -1:
                raise ValueError(f"strip_chavy_env: Unbalanced braces in Env() of {path.name}")
            env_block = text[start:end_pos]
            if "box.dat" not in env_block or "isQuanX()" not in env_block:
                raise ValueError(f"strip_chavy_env: Env() block does not match expected Chavy signature in {path.name}")
            if not re.search(r"\}\s*\(\s*t\s*,\s*e\s*\)\s*;?\s*\}\s*$", env_block):
                raise ValueError(f"strip_chavy_env: Env() block has unexpected ending in {path.name}")
            text = text[:start] + MINIMAL_LOCAL_ENV_SHIM + text[end_pos:]
        elif name == "replace_weibo_eval_dispatch":
            pattern = re.compile(r"(?:let|var|const)\s+func\s*=\s*eval\(\s*method\s*\)\s*;")
            if not pattern.search(text):
                raise ValueError(f"replace_weibo_eval_dispatch: Expected eval(method) dispatch not found in {path.name}")
            text = pattern.sub(WEIBO_SAFE_DISPATCH_REPLACEMENT, text, count=1)
        elif name == "modernize_sgmodule_surge6":
            text = _modernize_sgmodule_surge6(text)
        elif name == "harden_json_response_failopen":
            # Remove verbose full-body console.log spam if present (e.g. weibo_ads.js)
            text = re.sub(r"^\s*console\.log\(\s*body\s*\);\s*\n", "", text, flags=re.MULTILINE)
            if FAILOPEN_GUARD_MARKER not in text:
                text = FAILOPEN_GUARD_PREFIX + text + FAILOPEN_GUARD_SUFFIX
        else:
            raise ValueError(f"Unknown sanitizer: {name}")
    path.write_text(text, encoding="utf-8")


def main() -> int:
    parser = argparse.ArgumentParser(description="Stage, audit, and sync all Surge resources.")
    parser.add_argument("--manifest", type=Path, default=DEFAULT_MANIFEST)
    parser.add_argument("--report-md", type=Path, default=None, help="Write Markdown audit report to path")
    parser.add_argument("--report-json", type=Path, default=None, help="Write JSON audit report to path")
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Download and audit in staging dir without modifying repository files",
    )
    args = parser.parse_args()

    manifest: dict[str, Any] = json.loads(args.manifest.read_text(encoding="utf-8"))
    resources: list[dict[str, Any]] = manifest["resources"]

    with tempfile.TemporaryDirectory(prefix="surge-sync-") as tmp:
        stage_root = Path(tmp)
        download_errors: list[str] = []
        rewrite_findings: list[dict[str, Any]] = []

        synced_count = sum(1 for r in resources if r.get("sync", True))
        local_count = len(resources) - synced_count
        print(
            f"Downloading {synced_count} upstream resources (+ auditing {local_count} local-owned resources)..."
        )
        for res in resources:
            staged_path = stage_root / res["local_path"]
            if not res.get("sync", True):
                local_src = REPO_ROOT / res["local_path"]
                if not local_src.exists():
                    download_errors.append(f"{res['local_path']} (local): missing local-owned file")
                    continue
                staged_path.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(local_src, staged_path)
                continue

            try:
                download_with_retry(res["upstream"], staged_path)
            except Exception as exc:
                download_errors.append(f"{res['local_path']} ({res['upstream']}): {exc}")
                continue

            # Apply configured URL rewrites and security sanitizers before auditing
            rewrites = res.get("rewrites", [])
            sanitizers = res.get("sanitizers", [])
            try:
                if rewrites:
                    apply_rewrites(staged_path, rewrites)
                if sanitizers:
                    apply_sanitizers(staged_path, sanitizers)
            except ValueError as exc:
                rewrite_findings.append(
                    {
                        "id": res["id"],
                        "type": res["type"],
                        "local_path": res["local_path"],
                        "upstream": res["upstream"],
                        "passed": False,
                        "findings": [
                            {
                                "severity": "CRITICAL",
                                "rule": "transform-or-rewrite-failed",
                                "message": str(exc),
                            }
                        ],
                        "stats": {"bytes": staged_path.stat().st_size},
                    }
                )

        if download_errors:
            msg_lines = [
                "## Surge 资源同步失败（网络下载错误）",
                "",
                "以下上游资源未能正常下载，本次同步已安全中止（未修改仓库中任何文件）：",
                "",
            ] + [f"- {e}" for e in download_errors]
            report_md = "\n".join(msg_lines) + "\n"
            print(report_md, file=sys.stderr)
            if args.report_md:
                args.report_md.write_text(report_md, encoding="utf-8")
            return 3

        print("Running multi-layer security & backdoor audit on all staged resources...")
        results: list[dict[str, Any]] = []
        rewrite_failed_ids = {r["id"] for r in rewrite_findings}
        for res in resources:
            staged_path = stage_root / res["local_path"]
            baseline_path = REPO_ROOT / res["local_path"]
            res_result = security_audit.audit_resource(
                res,
                staged_path,
                manifest,
                baseline_path=baseline_path if baseline_path.exists() else None,
            )
            if res["id"] in rewrite_failed_ids:
                extra = next(r for r in rewrite_findings if r["id"] == res["id"])
                res_result["findings"] = extra["findings"] + res_result["findings"]
                res_result["passed"] = False
            results.append(res_result)

        report_md = security_audit.render_markdown_report(results)
        if args.report_md:
            args.report_md.write_text(report_md, encoding="utf-8")
        if args.report_json:
            args.report_json.write_text(
                json.dumps(results, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
            )

        print(report_md)

        if any(not r["passed"] for r in results):
            print("SECURITY AUDIT FAILED — aborting sync. Repository files were NOT modified.", file=sys.stderr)
            return 2

        if args.dry_run:
            print("Dry-run completed: all security checks passed. No repository files modified.")
            return 0

        changed: list[str] = []
        for res in resources:
            if not res.get("sync", True):
                continue
            staged_path = stage_root / res["local_path"]
            dest_path = REPO_ROOT / res["local_path"]
            dest_path.parent.mkdir(parents=True, exist_ok=True)
            new_bytes = staged_path.read_bytes()
            if not dest_path.exists() or dest_path.read_bytes() != new_bytes:
                shutil.copy2(staged_path, dest_path)
                changed.append(res["local_path"])

        if changed:
            print(f"Promoted {len(changed)} updated resource(s):")
            for p in changed:
                print(f"  - {p}")
        else:
            print("All resources are already up to date (0 changes).")

        return 0


if __name__ == "__main__":
    sys.exit(main())

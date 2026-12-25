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

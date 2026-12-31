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
import concurrent.futures
import io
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
MAX_ICON_DIM = 256
MAX_DOWNLOAD_WORKERS = 8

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
    parsed = urllib.parse.urlsplit(url)
    if parsed.scheme.lower() != "https" or not parsed.netloc:
        raise ValueError(f"Refusing non-HTTPS download URL: {url!r}")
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


def maybe_compress_icon(path: Path, max_dim: int = MAX_ICON_DIM) -> None:
    """Downscale oversized downloaded PNG/JPEG module icons to <= max_dim px if Pillow is available."""
    try:
        from PIL import Image  # type: ignore[import-not-found]
    except ImportError:
        return
    try:
        raw = path.read_bytes()
        with Image.open(io.BytesIO(raw)) as img:
            w, h = img.size
            if max(w, h) <= max_dim:
                return
            fmt = (img.format or "").upper()
            if fmt not in ("PNG", "JPEG"):
                return
            img.thumbnail((max_dim, max_dim), Image.Resampling.LANCZOS)
            buf = io.BytesIO()
            if fmt == "PNG":
                img.save(buf, format="PNG", optimize=True)
            else:
                if img.mode not in ("RGB", "L"):
                    img = img.convert("RGB")
                img.save(buf, format="JPEG", quality=85, optimize=True)
            out_bytes = buf.getvalue()
            if len(out_bytes) < len(raw):
                path.write_bytes(out_bytes)
    except Exception:
        return


def _apply_rewrites_text(text: str, name: str, rewrites: list[dict[str, str]]) -> str:
    for rw in rewrites:
        src = rw["from"]
        dst = rw["to"]
        if src not in text:
            raise ValueError(
                f"Expected rewrite pattern {src!r} not found in {name} "
                f"(upstream may have changed script URL!)"
            )
        text = text.replace(src, dst)
    return text


def _apply_sanitizers_text(text: str, filename: str, sanitizers: list[str]) -> str:
    for name in sanitizers:
        if name == "strip_chavy_env":
            m = re.search(r"function\s+Env\s*\(\s*t\s*,\s*e\s*\)\s*\{", text)
            if not m:
                raise ValueError(f"strip_chavy_env: Chavy function Env(t,e) not found in {filename}")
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
                raise ValueError(f"strip_chavy_env: Unbalanced braces in Env() of {filename}")
            env_block = text[start:end_pos]
            if "box.dat" not in env_block or "isQuanX()" not in env_block:
                raise ValueError(f"strip_chavy_env: Env() block does not match expected Chavy signature in {filename}")
            if not re.search(r"\}\s*\(\s*t\s*,\s*e\s*\)\s*;?\s*\}\s*$", env_block):
                raise ValueError(f"strip_chavy_env: Env() block has unexpected ending in {filename}")
            text = text[:start] + MINIMAL_LOCAL_ENV_SHIM + text[end_pos:]
        elif name == "replace_weibo_eval_dispatch":
            pattern = re.compile(r"(?:let|var|const)\s+func\s*=\s*eval\(\s*method\s*\)\s*;")
            if not pattern.search(text):
                raise ValueError(f"replace_weibo_eval_dispatch: Expected eval(method) dispatch not found in {filename}")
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
    return text


def apply_rewrites(path: Path, rewrites: list[dict[str, str]]) -> None:
    if not rewrites:
        return
    text = _apply_rewrites_text(path.read_text(encoding="utf-8"), path.name, rewrites)
    path.write_text(text, encoding="utf-8")


def apply_sanitizers(path: Path, sanitizers: list[str]) -> None:
    if not sanitizers:
        return
    text = _apply_sanitizers_text(path.read_text(encoding="utf-8"), path.name, sanitizers)
    path.write_text(text, encoding="utf-8")


def apply_transforms_in_memory(path: Path, rewrites: list[dict[str, str]], sanitizers: list[str]) -> None:
    """Apply rewrites and sanitizers in a single read/write cycle."""
    if not rewrites and not sanitizers:
        return
    text = path.read_text(encoding="utf-8")
    if rewrites:
        text = _apply_rewrites_text(text, path.name, rewrites)
    if sanitizers:
        text = _apply_sanitizers_text(text, path.name, sanitizers)
    path.write_text(text, encoding="utf-8")


def _load_domainset_entries(path: Path) -> list[str]:
    if not path.exists():
        return []
    entries: list[str] = []
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        s = line.strip()
        if not s or s[0] in ("#", ";") or s.startswith("//"):
            continue
        entries.append(s)
    return entries


def _is_domain_covered(entry: str, exact_set: set[str], suffix_set: set[str]) -> bool:
    """Check whether a Surge DOMAIN-SET entry is already covered by exact or leading-dot suffix rules."""
    low = entry.lower()
    is_suffix = low.startswith(".")
    dom = low[1:] if is_suffix else low
    if dom in suffix_set:
        return True
    if not is_suffix and dom in exact_set:
        return True
    # Walk parent labels to check suffix coverage
    idx = dom.find(".")
    while idx != -1:
        parent = dom[idx + 1 :]
        if parent in suffix_set:
            return True
        idx = dom.find(".", idx + 1)
    return False


def _add_domain_coverage(entry: str, exact_set: set[str], suffix_set: set[str]) -> None:
    low = entry.lower()
    if low.startswith("."):
        suffix_set.add(low[1:])
    else:
        exact_set.add(low)


def _load_ruleset_domains(path: Path) -> tuple[set[str], set[str]]:
    exact: set[str] = set()
    suffix: set[str] = set()
    if not path.exists():
        return exact, suffix
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        s = line.strip()
        if not s or s[0] in ("#", ";") or s.startswith("//") or "," not in s:
            continue
        rtype, rest = s.split(",", 1)
        rt = rtype.strip().upper()
        val = rest.split(",", 1)[0].strip().lower().lstrip(".")
        if not val:
            continue
        if rt == "DOMAIN":
            exact.add(val)
        elif rt == "DOMAIN-SUFFIX":
            suffix.add(val)
    return exact, suffix


# Security infrastructure domains that must never be included in derived reject lists
# even when upstream ad/privacy lists include them.
SECURITY_INFRA_WHITELIST_SUFFIXES: tuple[str, ...] = (
    "safebrowsing.googleapis.com",
    "safebrowsing.g.applimg.com",
    "crl.microsoft.com",
    "ocsp.godaddy.com",
    "classify-client.services.mozilla.com",
)


def _safe_resolve_under(base: Path, rel_path: str) -> Path:
    base_resolved = base.resolve()
    target = (base_resolved / rel_path).resolve()
    if not target.is_relative_to(base_resolved):
        raise ValueError(f"Path traversal outside {base_resolved}: {rel_path!r}")
    return target


def build_derived_domainsets(root: Path) -> list[str]:
    """Build cross-deduplicated derived DOMAIN-SET files under root/rules/derived/."""
    derived_dir = root / "rules" / "derived"
    derived_dir.mkdir(parents=True, exist_ok=True)

    # Whitelisted domains (local whitelist + core security infrastructure) are never included in derived reject lists
    wl_exact, wl_suffix = _load_ruleset_domains(root / "rules" / "local" / "whitelist.conf")
    wl_suffix.update(SECURITY_INFRA_WHITELIST_SUFFIXES)

    ios_exact: set[str] = set()
    ios_suffix: set[str] = set()
    for e in _load_domainset_entries(root / "rules" / "sukka" / "domainset" / "reject.conf"):
        _add_domain_coverage(e, ios_exact, ios_suffix)

    def dedup_and_write(
        src_rel: str,
        dst_rel: str,
        header: str,
        cov_exact: set[str],
        cov_suffix: set[str],
    ) -> str:
        kept: list[str] = []
        local_exact: set[str] = set()
        local_suffix: set[str] = set()
        for entry in _load_domainset_entries(root / src_rel):
            if _is_domain_covered(entry, wl_exact, wl_suffix):
                continue
            if _is_domain_covered(entry, cov_exact, cov_suffix):
                continue
            if _is_domain_covered(entry, local_exact, local_suffix):
                continue
            kept.append(entry)
            _add_domain_coverage(entry, local_exact, local_suffix)
        cov_exact.update(local_exact)
        cov_suffix.update(local_suffix)
        out_path = root / dst_rel
        content = (
            f"# {header}\n"
            f"# Auto-generated by tools/sync_resources.py (entries: {len(kept)})\n"
            + "\n".join(kept)
            + ("\n" if kept else "")
        )
        out_path.write_text(content, encoding="utf-8")
        return dst_rel

    built: list[str] = []
    built.append(
        dedup_and_write(
            "rules/anti-ad/surge2.txt",
            "rules/derived/ios_anti_ad.conf",
            "Derived anti-AD domainset (deduplicated against sukka/domainset/reject.conf)",
            ios_exact,
            ios_suffix,
        )
    )
    built.append(
        dedup_and_write(
            "rules/blackmatrix7/Privacy_Domain.list",
            "rules/derived/ios_privacy.conf",
            "Derived blackmatrix7 Privacy domainset (deduplicated against sukka/reject + anti-ad)",
            ios_exact,
            ios_suffix,
        )
    )

    mac_exact = set(ios_exact)
    mac_suffix = set(ios_suffix)
    nd_exact, nd_suffix = _load_ruleset_domains(root / "rules" / "sukka" / "non_ip" / "reject-no-drop.conf")
    mac_exact.update(nd_exact)
    mac_suffix.update(nd_suffix)

    built.append(
        dedup_and_write(
            "rules/sukka/domainset/reject_phishing.conf",
            "rules/derived/mac_reject_phishing.conf",
            "Derived Sukka phishing domainset (deduplicated against iOS domainsets & reject-no-drop)",
            mac_exact,
            mac_suffix,
        )
    )
    built.append(
        dedup_and_write(
            "rules/sukka/domainset/reject_extra.conf",
            "rules/derived/mac_reject_extra.conf",
            "Derived Sukka reject_extra domainset (deduplicated against iOS domainsets, phishing & reject-no-drop)",
            mac_exact,
            mac_suffix,
        )
    )
    built.append(
        dedup_and_write(
            "rules/blackmatrix7/Advertising_Domain.list",
            "rules/derived/mac_advertising.conf",
            "Derived blackmatrix7 Advertising domainset (deduplicated against all prior domainsets & reject-no-drop)",
            mac_exact,
            mac_suffix,
        )
    )
    return built


def _stage_one_resource(
    res: dict[str, Any],
    stage_root: Path,
) -> tuple[str | None, dict[str, Any] | None]:
    """Download/copy and transform one resource. Returns (download_error, rewrite_finding)."""
    staged_path = _safe_resolve_under(stage_root, res["local_path"])
    if not res.get("sync", True):
        if res.get("upstream") == "derived":
            return None, None
        local_src = _safe_resolve_under(REPO_ROOT, res["local_path"])
        if not local_src.exists():
            return f"{res['local_path']} (local): missing local-owned file", None
        staged_path.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(local_src, staged_path)
        return None, None

    try:
        download_with_retry(res["upstream"], staged_path)
    except Exception as exc:
        return f"{res['local_path']} ({res['upstream']}): {exc}", None

    if res.get("type") == "binary_image":
        maybe_compress_icon(staged_path)

    rewrites = res.get("rewrites", [])
    sanitizers = res.get("sanitizers", [])
    try:
        apply_transforms_in_memory(staged_path, rewrites, sanitizers)
    except ValueError as exc:
        return None, {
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
    return None, None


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
    parser.add_argument(
        "--build-derived-only",
        action="store_true",
        help="Regenerate rules/derived/*.conf locally from current repo rulesets without downloading",
    )
    args = parser.parse_args()

    if args.build_derived_only:
        built = build_derived_domainsets(REPO_ROOT)
        print(f"Built {len(built)} derived domainset(s):")
        for p in built:
            print(f"  - {p}")
        return 0

    manifest: dict[str, Any] = json.loads(args.manifest.read_text(encoding="utf-8"))
    resources: list[dict[str, Any]] = manifest["resources"]

    with tempfile.TemporaryDirectory(prefix="surge-sync-") as tmp:
        stage_root = Path(tmp)
        download_errors: list[str] = []
        rewrite_findings: list[dict[str, Any]] = []

        # Copy local whitelist into staging root so derived domainset builder excludes whitelisted domains
        local_wl = REPO_ROOT / "rules" / "local" / "whitelist.conf"
        if local_wl.exists():
            dst_wl = stage_root / "rules" / "local" / "whitelist.conf"
            dst_wl.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(local_wl, dst_wl)

        synced_count = sum(1 for r in resources if r.get("sync", True))
        local_count = len(resources) - synced_count
        print(
            f"Downloading {synced_count} upstream resources in parallel (+ auditing {local_count} local/derived resources)..."
        )
        with concurrent.futures.ThreadPoolExecutor(max_workers=MAX_DOWNLOAD_WORKERS) as pool:
            futures = [pool.submit(_stage_one_resource, res, stage_root) for res in resources]
            for fut in futures:
                dl_err, rw_finding = fut.result()
                if dl_err:
                    download_errors.append(dl_err)
                if rw_finding:
                    rewrite_findings.append(rw_finding)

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

        # Build cross-deduplicated derived domainsets inside staging before running security audit
        derived_paths = set(build_derived_domainsets(stage_root))

        print("Running multi-layer security & backdoor audit on all staged resources (batched JS AST)...")
        results = security_audit.audit_all_resources(
            manifest,
            stage_root,
            baseline_root=REPO_ROOT,
            resources=resources,
        )
        rewrite_by_id = {r["id"]: r for r in rewrite_findings}
        for res_result in results:
            extra = rewrite_by_id.get(res_result["id"])
            if extra is not None:
                res_result["findings"] = extra["findings"] + res_result["findings"]
                res_result["passed"] = False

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
        promote_paths = [res["local_path"] for res in resources if res.get("sync", True)]
        for dp in sorted(derived_paths):
            if dp not in promote_paths:
                promote_paths.append(dp)

        for rel_path in promote_paths:
            staged_path = _safe_resolve_under(stage_root, rel_path)
            dest_path = _safe_resolve_under(REPO_ROOT, rel_path)
            dest_path.parent.mkdir(parents=True, exist_ok=True)
            new_bytes = staged_path.read_bytes()
            if not dest_path.exists() or dest_path.read_bytes() != new_bytes:
                shutil.copy2(staged_path, dest_path)
                changed.append(rel_path)

        if changed:
            print(f"Promoted {len(changed)} updated resource(s):")
            for p in changed:
                print(f"  - {p}")
        else:
            print("All resources are already up to date (0 changes).")

        return 0


if __name__ == "__main__":
    sys.exit(main())

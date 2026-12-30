#!/usr/bin/env python3
"""
Smoke test suite for ALL Surge .sgmodule files in Hawk-Song/surge.

Verifies for every .sgmodule on disk:
  1. Valid UTF-8, metadata headers (#!name, #!desc), and Surge section headers.
  2. All local asset references (#!icon, script-path, DOMAIN-SET/RULE-SET) exist and are non-empty.
  3. No duplicate [Script] names within a module (duplicate names overwrite each other in Surge).
  4. All regex patterns in [Rule] (URL-REGEX), [URL Rewrite], [Header Rewrite],
     [Body Rewrite], [Map Local], and [Script] compile cleanly in BOTH Python `re`
     and Node.js `RegExp` (PCRE/JS compatibility).
  5. [MITM] uses %APPEND% and covers hostnames referenced in the module's MITM-dependent rules.
  6. All `http-response-jq` expressions compile and execute safely in `/usr/bin/jq` on
     empty/null/malformed JSON inputs (fail-safe against null/type errors).
  7. Surge 6 syntax hygiene: boolean `true`/`false` for requires-body & binary-body-mode,
     explicit finite `max-size` (no unbounded `-1` or omitted 128KB default on body scripts),
     explicit `timeout`, and modern UDP/443 QUIC fallback syntax.
"""

from __future__ import annotations

import fnmatch
import json
import re
import shlex
import shutil
import subprocess
import unittest
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent
RAW_BASE = "https://raw.githubusercontent.com/Hawk-Song/surge/main/"

SECTION_HEADER_RE = re.compile(r"^\s*\[([^\]]+)\]\s*$")
VALID_SECTIONS = {
    "General",
    "Rule",
    "URL Rewrite",
    "Header Rewrite",
    "Body Rewrite",
    "Map Local",
    "Panel",
    "Script",
    "MITM",
}


def discover_all_sgmodules() -> list[Path]:
    found: set[Path] = set()
    for p in REPO_ROOT.glob("*.sgmodule"):
        found.add(p)
    modules_dir = REPO_ROOT / "modules"
    if modules_dir.exists():
        for p in modules_dir.rglob("*.sgmodule"):
            found.add(p)
    return sorted(found, key=lambda p: p.relative_to(REPO_ROOT).as_posix())


def strip_inline_requirement(line: str) -> str:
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


def parse_sgmodule(path: Path) -> dict[str, Any]:
    text = path.read_text(encoding="utf-8")
    meta: dict[str, str] = {}
    sections: dict[str, list[tuple[int, str]]] = {}
    current_section: str | None = None

    for line_no, raw in enumerate(text.splitlines(), 1):
        s = raw.strip()
        if not s:
            continue
        if s.startswith("#!"):
            if "=" in s:
                k, v = s[2:].split("=", 1)
                meta[k.strip().lower()] = v.strip()
            continue
        if s.startswith("#") or s.startswith("//") or s.startswith(";"):
            continue
        m = SECTION_HEADER_RE.match(s)
        if m:
            current_section = m.group(1).strip()
            sections.setdefault(current_section, [])
            continue
        if current_section is None:
            sections.setdefault("__ORPHAN__", []).append((line_no, s))
        else:
            sections[current_section].append((line_no, s))

    return {"path": path, "rel": path.relative_to(REPO_ROOT).as_posix(), "text": text, "meta": meta, "sections": sections}


def extract_jq_entries(parsed: dict[str, Any]) -> list[tuple[int, str, str]]:
    """Return list of (line_no, pattern, jq_expr) from [Body Rewrite]."""
    out: list[tuple[int, str, str]] = []
    for line_no, line in parsed["sections"].get("Body Rewrite", []):
        if not line.startswith("http-response-jq "):
            continue
        rest = line[len("http-response-jq ") :].strip()
        m = re.match(r"^(\S+)\s+(.+)$", rest)
        if not m:
            continue
        pat, expr_raw = m.group(1), m.group(2).strip()
        if len(expr_raw) >= 2 and expr_raw[0] == expr_raw[-1] and expr_raw[0] in ("'", '"'):
            expr = expr_raw[1:-1]
        else:
            expr = expr_raw
        out.append((line_no, pat, expr))
    return out


def extract_all_regexes(parsed: dict[str, Any]) -> list[tuple[str, int, str]]:
    """Return list of (section, line_no, pattern)."""
    out: list[tuple[str, int, str]] = []
    for line_no, line in parsed["sections"].get("Rule", []):
        if line.upper().startswith("URL-REGEX,"):
            rest = line.split(",", 1)[1].strip()
            # Split from right to strip policy/modifiers
            m = re.match(r'^"([^"]+)"\s*,', rest)
            if m:
                out.append(("Rule", line_no, m.group(1)))
            else:
                out.append(("Rule", line_no, rest.split(",", 1)[0].strip()))

    for line_no, line in parsed["sections"].get("URL Rewrite", []):
        toks = line.split()
        if toks:
            out.append(("URL Rewrite", line_no, toks[0]))

    for line_no, line in parsed["sections"].get("Header Rewrite", []):
        toks = line.split()
        if len(toks) >= 2:
            out.append(("Header Rewrite", line_no, toks[1]))

    for line_no, line in parsed["sections"].get("Body Rewrite", []):
        toks = line.split()
        if len(toks) >= 2:
            out.append(("Body Rewrite", line_no, toks[1]))

    for line_no, line in parsed["sections"].get("Map Local", []):
        toks = line.split()
        if toks:
            out.append(("Map Local", line_no, toks[0]))

    for line_no, line in parsed["sections"].get("Script", []):
        if "=" in line:
            _, rhs = line.split("=", 1)
            params = parse_script_kv(rhs)
            if "pattern" in params:
                out.append(("Script", line_no, params["pattern"]))

    return out


def extract_mitm_hosts(parsed: dict[str, Any]) -> tuple[bool, list[str]]:
    lines = parsed["sections"].get("MITM", [])
    if not lines:
        return True, []
    has_append = True
    hosts: list[str] = []
    for _, line in lines:
        if "=" not in line:
            continue
        k, v = [x.strip() for x in line.split("=", 1)]
        if k.lower() != "hostname":
            continue
        if not v.startswith("%APPEND%"):
            has_append = False
        body = v.removeprefix("%APPEND%").removeprefix("%INSERT%").strip()
        hosts.extend([h.strip() for h in body.split(",") if h.strip()])
    return has_append, hosts


def mitm_matches_host(mitm_patterns: list[str], hostname: str) -> bool:
    h = hostname.lower()
    for pat in mitm_patterns:
        p = pat.lower()
        if p.startswith("-"):
            continue
        if fnmatch.fnmatchcase(h, p):
            return True
    return False


def extract_literal_hosts_from_regex(pattern: str) -> list[str]:
    """Extract unambiguous literal hostnames from ^https?://host/ style regexes."""
    m = re.match(r"^\^?https\??:\\/\\/([A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)+)(?:\\\/|:|$)", pattern)
    if not m:
        return []
    host = m.group(1).replace("\\.", ".")
    if "\\" in host or "(" in host or "[" in host or "?" in host or "*" in host or "+" in host:
        return []
    return [host]


class TestAllModulesSmoke(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.module_paths = discover_all_sgmodules()
        cls.modules = [parse_sgmodule(p) for p in cls.module_paths]

    def test_01_inventory_completeness(self) -> None:
        self.assertGreaterEqual(len(self.modules), 21, f"Expected >= 21 sgmodules, found {len(self.modules)}")
        for mod in self.modules:
            with self.subTest(module=mod["rel"]):
                self.assertIn("name", mod["meta"], f"Missing #!name in {mod['rel']}")
                self.assertIn("desc", mod["meta"], f"Missing #!desc in {mod['rel']}")
                self.assertNotIn("__ORPHAN__", mod["sections"], f"Orphan lines outside sections in {mod['rel']}")
                for sec in mod["sections"]:
                    self.assertIn(sec, VALID_SECTIONS, f"Invalid section [{sec}] in {mod['rel']}")

    def test_02_local_references_exist(self) -> None:
        for mod in self.modules:
            with self.subTest(module=mod["rel"]):
                # #!icon
                icon_url = mod["meta"].get("icon", "")
                if icon_url:
                    self.assertTrue(
                        icon_url.startswith(RAW_BASE),
                        f"{mod['rel']} #!icon must be self-hosted under {RAW_BASE}, got {icon_url}",
                    )
                    icon_path = REPO_ROOT / icon_url.removeprefix(RAW_BASE)
                    self.assertTrue(icon_path.exists() and icon_path.stat().st_size > 0, f"Missing icon {icon_path}")

                # [Script] script-path
                for line_no, line in mod["sections"].get("Script", []):
                    self.assertIn("=", line, f"{mod['rel']}:L{line_no} malformed [Script] line")
                    _, rhs = line.split("=", 1)
                    params = parse_script_kv(rhs)
                    spath = params.get("script-path", "")
                    self.assertTrue(
                        spath.startswith(RAW_BASE),
                        f"{mod['rel']}:L{line_no} script-path must be self-hosted: {spath}",
                    )
                    local_script = REPO_ROOT / spath.removeprefix(RAW_BASE)
                    self.assertTrue(
                        local_script.exists() and local_script.stat().st_size > 0,
                        f"{mod['rel']}:L{line_no} missing local script {local_script}",
                    )

                # [Rule] DOMAIN-SET / RULE-SET local files
                for line_no, line in mod["sections"].get("Rule", []):
                    up = line.upper()
                    if up.startswith("DOMAIN-SET,") or up.startswith("RULE-SET,"):
                        url = line.split(",", 2)[1].strip()
                        self.assertTrue(url.startswith(RAW_BASE), f"{mod['rel']}:L{line_no} ruleset not self-hosted: {url}")
                        local_rs = REPO_ROOT / url.removeprefix(RAW_BASE)
                        self.assertTrue(
                            local_rs.exists() and local_rs.stat().st_size > 0,
                            f"{mod['rel']}:L{line_no} missing local ruleset {local_rs}",
                        )

    def test_03_unique_script_names(self) -> None:
        """Duplicate [Script] names silently overwrite earlier entries in Surge."""
        errors: list[str] = []
        for mod in self.modules:
            seen: dict[str, int] = {}
            for line_no, line in mod["sections"].get("Script", []):
                if "=" not in line:
                    continue
                name = line.split("=", 1)[0].strip()
                if name in seen:
                    errors.append(f"{mod['rel']}: duplicate script name {name!r} at L{seen[name]} and L{line_no}")
                else:
                    seen[name] = line_no
        self.assertEqual(errors, [], "Duplicate [Script] names detected:\n  " + "\n  ".join(errors))

    def test_04_all_regexes_compile_python_and_js(self) -> None:
        all_patterns: list[dict[str, Any]] = []
        py_errors: list[str] = []
        for mod in self.modules:
            for sec, line_no, pat in extract_all_regexes(mod):
                all_patterns.append({"module": mod["rel"], "section": sec, "line": line_no, "pattern": pat})
                try:
                    re.compile(pat)
                except re.error as exc:
                    py_errors.append(f"{mod['rel']}:L{line_no} [{sec}] Python re error: {exc} :: {pat}")

        self.assertEqual(py_errors, [], "Python regex compile errors:\n  " + "\n  ".join(py_errors))
        self.assertGreaterEqual(len(all_patterns), 100, "Expected >= 100 regex patterns across all 19 modules")

        # Validate every regex in Node.js RegExp engine as well
        node_code = """
        const fs = require('fs');
        const items = JSON.parse(fs.readFileSync(0, 'utf8'));
        const errs = [];
        for (const it of items) {
          try { new RegExp(it.pattern); }
          catch (e) { errs.push(`${it.module}:L${it.line} [${it.section}] JS RegExp error: ${e.message} :: ${it.pattern}`); }
        }
        process.stdout.write(JSON.stringify(errs));
        """
        proc = subprocess.run(
            ["node", "-e", node_code],
            input=json.dumps(all_patterns),
            text=True,
            capture_output=True,
            check=True,
        )
        js_errors = json.loads(proc.stdout)
        self.assertEqual(js_errors, [], "JS RegExp compile errors:\n  " + "\n  ".join(js_errors))

    def test_05_mitm_append_and_coverage(self) -> None:
        for mod in self.modules:
            with self.subTest(module=mod["rel"]):
                has_append, hosts = extract_mitm_hosts(mod)
                self.assertTrue(has_append, f"{mod['rel']} [MITM] must start with %APPEND%")

                mitm_sections = ("URL Rewrite", "Header Rewrite", "Body Rewrite", "Map Local")
                has_http_script = False
                declared_scripts: set[str] = set()
                for _, line in mod["sections"].get("Script", []):
                    if "=" not in line:
                        continue
                    sname, rhs = [x.strip() for x in line.split("=", 1)]
                    declared_scripts.add(sname)
                    stype = parse_script_kv(rhs).get("type", "generic").lower()
                    if stype in ("http-request", "http-response"):
                        has_http_script = True

                has_mitm_rules = has_http_script or any(mod["sections"].get(s) for s in mitm_sections)
                if has_mitm_rules:
                    self.assertGreater(len(hosts), 0, f"{mod['rel']} has MITM-dependent rules but empty [MITM]")

                for line_no, line in mod["sections"].get("Panel", []):
                    self.assertIn("=", line, f"{mod['rel']}:L{line_no} malformed [Panel] line")
                    _, prhs = line.split("=", 1)
                    pscript = parse_script_kv(prhs).get("script-name", "")
                    if pscript:
                        self.assertIn(
                            pscript,
                            declared_scripts,
                            f"{mod['rel']}:L{line_no} [Panel] references unknown script-name {pscript!r}",
                        )

                for sec, line_no, pat in extract_all_regexes(mod):
                    if sec not in (*mitm_sections, "Script"):
                        continue
                    for lit_host in extract_literal_hosts_from_regex(pat):
                        self.assertTrue(
                            mitm_matches_host(hosts, lit_host),
                            f"{mod['rel']}:L{line_no} [{sec}] literal host {lit_host!r} not covered by [MITM]",
                        )

    def test_06_jq_expressions_compile_and_are_null_safe(self) -> None:
        jq_bin = shutil.which("jq")
        self.assertIsNotNone(jq_bin, "jq binary must be installed to test http-response-jq rules")

        adversarial_inputs = ["{}", "null", "[]", '{"data": null}', '{"items": null}', '{"result": null}', '{"data": "str"}']
        batched_stream = "\n".join(adversarial_inputs) + "\n"
        errors: list[str] = []
        jq_count = 0

        for mod in self.modules:
            for line_no, pat, expr in extract_jq_entries(mod):
                jq_count += 1
                # Evaluate all 7 JSON documents in one jq process; fall back per-sample only on failure for exact diagnostics
                proc = subprocess.run(
                    [jq_bin, "-c", expr],
                    input=batched_stream,
                    text=True,
                    capture_output=True,
                )
                if proc.returncode != 0:
                    for sample in adversarial_inputs:
                        p1 = subprocess.run([jq_bin, "-c", expr], input=sample, text=True, capture_output=True)
                        if p1.returncode != 0:
                            errors.append(
                                f"{mod['rel']}:L{line_no} jq failed on input {sample}: {p1.stderr.strip()} | expr={expr}"
                            )
                            break

        self.assertGreaterEqual(jq_count, 6, "Expected >= 6 http-response-jq rules across modules")
        self.assertEqual(errors, [], "Unsafe/broken http-response-jq rules:\n  " + "\n  ".join(errors))

    def test_07_surge6_syntax_and_limits_hygiene(self) -> None:
        """Verify modern Surge 6 syntax: boolean flags, finite max-size, explicit timeout, UDP/443 QUIC."""
        issues: list[str] = []
        for mod in self.modules:
            # Check legacy (PROTOCOL,QUIC) in [Rule]
            for line_no, line in mod["sections"].get("Rule", []):
                if "PROTOCOL,QUIC" in line.upper():
                    issues.append(f"{mod['rel']}:L{line_no} uses legacy (PROTOCOL,QUIC) instead of (PROTOCOL,UDP),(DEST-PORT,443)")

            # Check [Script] hygiene
            for line_no, line in mod["sections"].get("Script", []):
                if "=" not in line:
                    continue
                name, rhs = [x.strip() for x in line.split("=", 1)]
                params = parse_script_kv(rhs)
                rb = params.get("requires-body")
                bbm = params.get("binary-body-mode")
                ms = params.get("max-size")
                to = params.get("timeout")

                if rb in ("0", "1"):
                    issues.append(f"{mod['rel']}:L{line_no} ({name}) uses legacy requires-body={rb} (use true/false)")
                if bbm in ("0", "1"):
                    issues.append(f"{mod['rel']}:L{line_no} ({name}) uses legacy binary-body-mode={bbm} (use true/false)")
                if ms == "-1":
                    issues.append(f"{mod['rel']}:L{line_no} ({name}) uses unbounded max-size=-1 (OOM risk on iOS)")
                if rb in ("true", "1") and not ms:
                    issues.append(f"{mod['rel']}:L{line_no} ({name}) requires-body enabled without explicit max-size (128KB default clips large payloads)")
                if not to:
                    issues.append(f"{mod['rel']}:L{line_no} ({name}) missing explicit timeout")

        self.assertEqual(
            issues,
            [],
            f"Found {len(issues)} Surge 6 syntax/limits issue(s):\n  " + "\n  ".join(issues[:40]) + ("\n  ..." if len(issues) > 40 else ""),
        )


if __name__ == "__main__":
    unittest.main(verbosity=2)

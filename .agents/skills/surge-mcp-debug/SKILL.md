---
name: surge-mcp-debug
description: Dual-mode workflow for debugging Surge 6 rules, false positives, privacy telemetry, and app ad-blocking in Hawk-Song/surge. Uses live Surge 6 MCP Server tools (`surge-iphone` / `surge-mac` / `surge`) when connected in Antigravity App/CLI/IDE (including iPhone Duo Remote Control), and seamlessly falls back to the zero-computer iPhone Duo Surge Shortcuts + Saved Capture Session workflow when running in Antigravity Mobile cloud Remote Agents.
---

# Surge 6 MCP & iPhone Duo Debugging Workflow (`Hawk-Song/surge`)

Use this skill whenever the user wants to:
- Investigate an unblocked ad, splash screen, popup, or redundant UI tab in an iOS/macOS app.
- Diagnose why a website, banking app, cashback link, or API broke (false positive check).
- Audit background privacy/tracking telemetry or DNS leaks.
- Run live Surge 6 capture sessions, inspect decrypted responses, test temporary rules, and ship verified fixes to `Hawk-Song/surge`.

---

## Step 0: Detect Runtime Mode First

Check `<mcp_servers>` in your current session:

1. **Mode A — Live Surge 6 MCP Connected** (`surge-iphone`, `surge-mac`, or `surge` MCP server is available):
   - You can directly drive Surge 6 via `call_mcp_tool` (read the schema file for each tool before calling it).
   - Prefer `surge-iphone` when debugging iOS apps on iPhone Duo and `surge-mac` when debugging macOS traffic.
2. **Mode B — Pure iPhone Duo Cloud Mode (Antigravity Remote Agents, no Surge MCP server attached)**:
   - **Never** attempt to `curl` or connect to `127.0.0.1:6171` or a LAN IP (`192.168.x.x`) from the cloud VM — the cloud sandbox cannot reach the phone's loopback or home Wi-Fi, and the user must NEVER expose Surge HTTP API to the public internet.
   - Immediately use the **Zero-Computer iPhone Duo Workflow** in Mode B below.

---

## Mode A: Live Surge 6 MCP Closed-Loop Workflow

### A1. Hard Safety Guardrails
- **NEVER** turn on `ReplicaSessionParameters.mitmOverride = 1` globally when debugging apps that already have modules or banking/SSL-pinned apps (e.g. X `api.x.com`, Douyin `api*`, Apple/iCloud, Chase/Fidelity/PayPal). Keep `mitmOverride = 0` so Surge only decrypts explicitly scoped `[MITM]` hostnames.
- **NEVER** paste or commit raw `Cookie`, `Authorization`, `x-tt-token`, `SESSDATA`, `Set-Cookie`, session tokens, account IDs, or personal IPs from captured bodies/headers into repository files, commit messages, or logs. Always redact secrets immediately.
- **Managed Profile Rule**: `Surge-AdBlock-US.conf` is a `#!MANAGED-CONFIG` (read-only on device). Do NOT attempt `replace_profile_section` on it. Instead:
  - Test hypotheses live with **Temporary Rules** (`rule temp`) or script evaluation (`evaluate_script`).
  - Commit permanent changes to the Git repository (`Hawk-Song/surge`), run `./tools/local_check.sh`, and push so Surge updates cleanly.
- **Always turn HTTP Capture OFF** (`set_feature` `capture=false`) immediately after the user finishes reproducing the issue, because capture increases battery drain and latency.

### A2. Workflow 1: False-Positive Diagnosis ("Why won't `xxx.com` load?")
1. Run zero-traffic rule explanation (`rule explain` / `match_rule` tool) for the reported domain or URL.
   - **Surge 6 Quirk**: Read `rule-policy`, `final`, `matched-sub-rules`, and `rule` from the output — do NOT rely on `steps`, which can be empty when `explain=true`.
   - Identify the exact rule file / `RULE-SET` / `DOMAIN-SET` entry (including `IP-ASN` entries inside `matched-sub-rules`).
2. If over-blocked, add a **Temporary Rule** (e.g., `DOMAIN-SUFFIX,example.com,DIRECT`) to test immediately without modifying the managed profile.
3. Once confirmed by the user on iPhone Duo:
   - Add the minimal allowlist entry to Section 1 of `Surge-AdBlock-US.conf` (or the appropriate module) following US-region direct-connection defaults.
   - Clear the temporary rule after the update is pulled.

### A3. Workflow 2: Automated Capture -> Ad Reverse-Engineering -> Module Fix
1. **Narrow the on-disk capture filter** via `set_capture_filter`:
   - `scope = "on-disk"`
   - `httpOnly = true`, `hideAppleRequests = true`, `hideCrashReporterRequests = true`, `hideUDP = true`
   - `type = "with-keywords"`, `keywords = ["<target-app-domain-keyword>"]` (e.g. `xiaohongshu`, `bili`, `zhihu`, `reddit`, `weibo`, `baidu`).
2. **Set safe session limits** via `set_environment`:
   - `ReplicaSessionParameters.timeLimit = 300`
   - `ReplicaSessionParameters.requestCountLimit = 200`
   - `ReplicaSessionParameters.sizeLimit = 52428800`
   - `ReplicaSessionParameters.mitmOverride = 0` (keep `0` unless the user explicitly approves targeted decryption for a new non-pinned app).
3. **Start capture**: call `set_feature` with `feature = "capture"`, `enabled = true`.
4. Ask the user to force-quit and reopen the target app on iPhone Duo, scroll to the ad/unwanted card, note 2-4 visible words on screen, and reply "done".
5. **Stop capture immediately**: call `set_feature` with `feature = "capture"`, `enabled = false`.
6. **Inspect session**:
   - Call `list_capture_sessions` -> pick newest session.
   - Call `list_capture_session_requests` with `filter` for the target host/path (skip `.jpg`/`.webp`/`.png` and already `REJECT`ed calls; focus on `200` JSON/Protobuf endpoints with `feed`, `splash`, `tab`, `home`, `mine`, `config`, `graphql`).
   - Check request `Notes`:
     - No `MITM` -> check UDP/443 QUIC fallback or missing `[MITM]` hostname.
     - `MITM` present but no script hit -> new API path/version.
     - Script hit but ad remains -> inspect response body.
   - Call `get_capture_session_body` (`type = "response"`) in chunks if needed. Remember bodies are base64-encoded and may still be `gzip`/`br` compressed according to `Content-Encoding`.
7. **Author minimal, Surge 6 native fix** in `Hawk-Song/surge`:
   - Priority order: `[Rule]` -> `[Map Local]` -> Surge 6 native `[Body Rewrite] http-response-jq` -> local zero-network JS `[Script]` (explicit finite `max-size`, explicit `timeout`, boolean `requires-body=true`, zero external `$httpClient`/`fetch`).
   - Respect `surge-us-region-defaults`: direct US connections by default, overseas CDN mirrors first.
   - Register any new module/script in `tools/manifest.json` with strict least-privilege security policy.
8. **Verify locally before commit**:
   - Run `./tools/local_check.sh` and confirm ALL smoke, JQ regression, JS regression, ReDoS benchmark, and fail-closed security audit stages pass with 0 findings.

### A4. Workflow 3: Background Privacy & Telemetry Audit
- Pull recent requests and `traffic-stat-breakdown` (`process -> host` / `policy -> host`) plus `dns` lookup times.
- Flag unexpected `DIRECT` tracking/fingerprinting domains and propose updates to `modules/PrivacyMonitor.sgmodule` or `Surge-AdBlock-US.conf`.

---

## Mode B: Pure iPhone Duo Cloud Workflow (Zero Computer / Remote Agents)

When no Surge MCP server is present in the session:

1. **Explain nothing unnecessarily — immediately ask for the smallest exact artifact** from the user's iPhone Duo using Surge iOS 6 built-in zero-key tools (see `docs/SURGE-MCP-ANTIGRAVITY-GUIDE.md`):
   - **For false positives**: Ask the user to run their iOS Shortcut calling Surge iOS 6's native **`Run Surge CLI Command`** action with `rule explain <domain> --raw` (or copy the matched rule from Surge -> Recent Requests) and paste the output here.
   - **For unblocked ads**: Ask the user to capture with Surge iOS 6 filtered HTTP Capture (following `docs/IOS-APP-DEBUG-GUIDE.md`), check `Notes`, and attach/paste the **sanitized** target JSON response snippet (or the output from `modules/debug/AppDebugSandbox.sgmodule` `ad_locator.js`) into Antigravity Mobile.
   - **For privacy audits**: Ask the user to run `Run Surge CLI Command` with `dump traffic-stat-breakdown policy host --raw` (or copy `modules/PrivacyDashboard.sgmodule` panel summary) and paste it here.
2. **Warn the user to strip `Cookie` / `Authorization` / personal tokens** before pasting raw headers.
3. Once received, implement the fix directly in `Hawk-Song/surge`, run `./tools/local_check.sh` in the cloud VM, commit, and push so the user can hit **Update** in Surge iOS 6 on iPhone Duo in one tap.

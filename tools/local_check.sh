#!/usr/bin/env bash
# Local full verification suite for Hawk-Song/surge (replaces GitHub Actions CI).
# Runs Python unit/smoke/JQ-regression tests, Node.js runtime smoke & behavioral
# regression tests, ReDoS/performance budget benchmark check, and full security audit.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

echo "==> [1/5] Python smoke, JQ regression, security & discovery unit tests"
python3 -m unittest -v \
  tools/test_security_audit.py \
  tools/test_discover_module_updates.py \
  tools/test_modules_smoke.py \
  tools/test_jq_regression.py

echo ""
echo "==> [2/5] Node.js runtime smoke tests (all scripts)"
node tools/test_scripts_smoke.mjs

echo ""
echo "==> [3/5] Node.js behavioral regression tests (all JS-backed modules)"
node tools/test_modules_regression.mjs

echo ""
echo "==> [4/5] ReDoS & performance budget benchmark check"
node tools/bench_modules.mjs --check

echo ""
echo "==> [5/5] Full repository security & backdoor audit"
python3 tools/security_audit.py

echo ""
echo "✅ All local checks, benchmarks, and security audits PASSED."

#!/usr/bin/env bash
# Local full verification suite for Hawk-Song/surge (replaces GitHub Actions CI).
# Runs Python unit/smoke/JQ-regression tests, Node.js runtime smoke & behavioral
# regression tests, ReDoS/performance budget benchmark check, and full security audit
# in parallel with buffered deterministic output.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

SKIP_SECURITY=false
for arg in "$@"; do
  case "$arg" in
    --skip-security)
      SKIP_SECURITY=true
      ;;
  esac
done

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/surge-check.XXXXXX")"
trap 'rm -rf "$TMP_DIR"' EXIT

declare -a NAMES=()
declare -a PIDS=()
declare -a LOGS=()

run_stage() {
  local name="$1"
  shift
  local idx="${#NAMES[@]}"
  local log="$TMP_DIR/stage_${idx}.log"
  NAMES+=("$name")
  LOGS+=("$log")
  "$@" >"$log" 2>&1 &
  PIDS+=("$!")
}

PY_TESTS=(
  tools/test_discover_module_updates.py
  tools/test_modules_smoke.py
  tools/test_jq_regression.py
  tools/test_setup_antigravity_mcp.py
)
if [ "$SKIP_SECURITY" = false ]; then
  PY_TESTS=(tools/test_security_audit.py "${PY_TESTS[@]}")
fi

run_stage "Python smoke, JQ regression, security & discovery unit tests" \
  python3 -m unittest -v "${PY_TESTS[@]}"
run_stage "Node.js runtime smoke tests (all scripts)" \
  node tools/test_scripts_smoke.mjs
run_stage "Node.js behavioral regression tests (all JS-backed modules)" \
  node tools/test_modules_regression.mjs
run_stage "ReDoS & performance budget benchmark check" \
  node tools/bench_modules.mjs --check
run_stage "BiliBili gRPC bundles keep lazy protobuf MessageType init" \
  python3 tools/patch_protobuf_lazy.py --check
if [ "$SKIP_SECURITY" = false ]; then
  run_stage "Full repository security & backdoor audit" \
    python3 tools/security_audit.py
fi

TOTAL="${#NAMES[@]}"
FAILED=0
for i in "${!PIDS[@]}"; do
  rc=0
  wait "${PIDS[$i]}" || rc=$?
  echo "==> [$((i + 1))/${TOTAL}] ${NAMES[$i]}"
  cat "${LOGS[$i]}"
  echo ""
  if [ "$rc" -ne 0 ]; then
    echo "❌ Stage failed (exit ${rc}): ${NAMES[$i]}" >&2
    FAILED=1
  fi
done

if [ "$FAILED" -ne 0 ]; then
  exit 1
fi

echo "✅ All local checks, benchmarks, and security audits PASSED."

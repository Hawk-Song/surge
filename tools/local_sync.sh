#!/usr/bin/env bash
# Local upstream resource sync & post-promotion verification script
# (replaces sync-resources.yml GitHub Actions workflow).
#
# Usage:
#   ./tools/local_sync.sh              # Stage, audit, promote verified resources, and run full local checks
#   ./tools/local_sync.sh --dry-run    # Stage and audit only (do not modify repository files)
#   ./tools/local_sync.sh --commit     # Same as default, then git commit verified changes locally
#   ./tools/local_sync.sh --push       # Same as --commit, then git push origin main
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

DRY_RUN=false
DO_COMMIT=false
DO_PUSH=false

for arg in "$@"; do
  case "$arg" in
    --dry-run)
      DRY_RUN=true
      ;;
    --commit)
      DO_COMMIT=true
      ;;
    --push)
      DO_COMMIT=true
      DO_PUSH=true
      ;;
    -h|--help)
      sed -n '2,10p' "$0"
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 1
      ;;
  esac
done

echo "==> [1/3] Running security auditor self-tests"
python3 tools/test_security_audit.py

echo ""
echo "==> [2/3] Staging upstream resources & running Fail-Closed backdoor audit"
SYNC_ARGS=()
if [ "$DRY_RUN" = true ]; then
  SYNC_ARGS+=(--dry-run)
fi
python3 tools/sync_resources.py "${SYNC_ARGS[@]}"

if [ "$DRY_RUN" = true ]; then
  echo ""
  echo "✅ Dry-run sync and security audit PASSED (no files modified)."
  exit 0
fi

echo ""
echo "==> [3/3] Re-verifying repository with smoke, regression & benchmark suite"
./tools/local_check.sh --skip-security

if [ "$DO_COMMIT" = true ]; then
  if [ -z "$(git status --porcelain rules/ modules/ scripts/ assets/)" ]; then
    echo ""
    echo "No upstream resource changes detected; nothing to commit."
    exit 0
  fi

  git add rules/ modules/ scripts/ assets/
  CHANGED_FILES="$(git diff --cached --name-only)"
  CHANGED_COUNT="$(printf '%s\n' "$CHANGED_FILES" | wc -l | tr -d ' ')"
  DATE_UTC="$(date -u +"%Y-%m-%d")"

  COMMIT_MSG="$(printf 'chore(sync): update %s verified Surge resource(s) (%s)\n\nSecurity Audit: PASS (all ruleset grammar, MITM/module policy, and JS backdoor checks passed)\n\nUpdated files:\n%s\n' \
    "$CHANGED_COUNT" "$DATE_UTC" "$(printf '%s\n' "$CHANGED_FILES" | sed 's/^/- /')")"

  git commit -m "$COMMIT_MSG"
  if [ "$DO_PUSH" = true ]; then
    git push origin HEAD:main
  fi
fi

#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="/home/shishyan/GitHub/Shishyan/usage-dashboard"
VENV_PY="/home/shishyan/GuruKulaDesam_Local/.venv/bin/python"

cd "$REPO_DIR"

exec 9>/tmp/usage_dashboard_collect.lock
if ! flock -n 9; then
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] Another collector run is active; skipping."
  exit 0
fi

# Skip if any non-status.json file is dirty so we never collide with manual edits
dirty_other=$(git status --porcelain | grep -v 'docs/data/status.json' || true)
if [ -n "$dirty_other" ]; then
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] Skipping auto-sync: non-status.json working tree changes present."
  exit 0
fi

"$VENV_PY" scripts/collect_usage.py
"$VENV_PY" scripts/ai_quota_guardian.py check --agy-min-pct 5.0 --gflow-min-credits 15 --el-min-pct 5.0 --skip-gflow-probe --no-relaunch-agy || true

# Check if docs/data/status.json actually changed beyond timestamp lines
diff_meaningful=$(git diff -U0 docs/data/status.json | grep -E '^[+-]' | grep -Ev '^(---|\+\+\+|[+-][[:space:]]*"(generated_at_ist|generated_at_utc|updated_ist)")' || true)
if [ -z "$diff_meaningful" ]; then
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] No metric changes in status.json; skipping commit/push."
  exit 0
fi

git add docs/data/status.json
git commit -m "Auto-sync live usage snapshot [skip ci-noise]" || exit 0
git pull --rebase -X ours origin main
git push origin main
echo "[$(date '+%Y-%m-%d %H:%M:%S')] Pushed updated status.json to GitHub Pages."

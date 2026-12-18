#!/usr/bin/env bash
# Autonomous Local Workstation Consumer for Cloud & Quota Monitor
# Invokes Antigravity CLI (Gemini 4 Neon - Low) every 4 hours to execute local-only
# actions queued by the Remote Agent on shishyan/usage-dashboard Issues or Gmail.
set -euo pipefail

REPO_DIR="/home/shishyan/GitHub/Shishyan/usage-dashboard"
LOCK_FILE="/tmp/agy_local_neon_remediator.lock"
LOG_FILE="/tmp/agy_local_neon_remediator.log"

cd "$REPO_DIR"

exec 9>"$LOCK_FILE"
if ! flock -n 9; then
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] Another local Neon agent run is active; skipping."
  exit 0
fi

if ! command -v agy >/dev/null 2>&1; then
  export PATH="$HOME/.local/bin:$HOME/bin:/usr/local/bin:$PATH"
fi

if ! command -v agy >/dev/null 2>&1; then
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] ERROR: 'agy' CLI not found on PATH." >&2
  exit 1
fi

# Fast pre-check via gh so we burn zero tokens when there is no open local-neon-agent issue
OPEN_ISSUE=""
if command -v gh >/dev/null 2>&1; then
  OPEN_ISSUE=$(gh issue list -R shishyan/usage-dashboard --state open --label local-neon-agent --limit 1 --json number --jq '.[0].number // empty' 2>/dev/null || true)
fi

if [ -z "$OPEN_ISSUE" ]; then
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] No open local-neon-agent issue on shishyan/usage-dashboard. Checking Gmail fallback via Neon Low..."
fi

PROMPT="You are the Local Workstation Remediation Agent running on /home/shishyan (Gemini 4 Neon, Low effort).
1. Check open GitHub issues labeled 'local-neon-agent' on 'shishyan/usage-dashboard' ('gh issue list -R shishyan/usage-dashboard --state open --label local-neon-agent --limit 1 --json number,title,body'), AND check unread Gmail messages matching 'subject:[AGY-LOCAL-NEON] newer_than:6h' if the gmail skill is available.
2. If neither has pending work, exit immediately and say 'No pending local actions.'
3. Parse the queued 'auto_fixable_tasks' / 'Local Agent Instructions':
   - Execute safe non-interactive workstation fixes directly (for example: switching active gflow CLI profile via 'gflow profile set <recommended_profile>' when status.json shows low credits on the current profile; syncing missing GitHub Actions secrets like Home-Manager GMAIL_CLIENT_ID / GMAIL_CLIENT_SECRET / GMAIL_REFRESH_TOKEN / MAIL_FEED_PASSWORD via 'gh secret set -R shishyan/Home-Manager ...' ONLY if those exact values already exist in local /home/shishyan/GuruKulaDesam_Local/.env or /home/shishyan/GitHub/Shishyan/Home-Manager/.env* — never print or log secret values; re-running '/home/shishyan/GitHub/Shishyan/usage-dashboard/scripts/sync_cloud_snapshot.sh' to publish fresh status.json; and re-triggering recovered GitHub workflows).
   - Do NOT attempt interactive browser OAuth logins, 2FA prompts, or paid billing top-ups (leave 'interactive_only_tasks' clearly listed for the human user).
4. Comment a concise execution report on the 'local-neon-agent' GitHub issue:
   - If ALL items in the issue are now resolved, close the issue.
   - If human/interactive items remain (e.g., 'gflow auth login --browser chrome', Colab Compute Units refill, Suno cookies, or secrets not found on disk), keep the issue open with a clear '[Needs Human]' checklist and send a brief desktop notification ('notify-send' if available) or Gmail reply summarizing what was auto-fixed vs. what still needs the user."

echo "[$(date '+%Y-%m-%d %H:%M:%S')] Launching local Gemini 4 Neon (Low) remediation pass..."
MODEL_SLUG=$(agy models 2>/dev/null | grep -Eo 'gemini-4-neon(-low)?' | head -n 1 || true)
if [ -z "$MODEL_SLUG" ]; then
  MODEL_SLUG="gemini-4-neon"
fi

agy --model "$MODEL_SLUG" --effort low --mode auto -p "$PROMPT"
echo "[$(date '+%Y-%m-%d %H:%M:%S')] Local Gemini 4 Neon (Low) pass completed."

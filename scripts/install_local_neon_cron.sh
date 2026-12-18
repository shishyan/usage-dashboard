#!/usr/bin/env bash
# Installs the 4-hourly Local Gemini 4 Neon (Low) consumer cron job (10 */4 * * *)
# on your local workstation (/home/shishyan), offset +10m after the Remote Agent audit.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RUNNER="$SCRIPT_DIR/run_local_neon_agent.sh"
chmod +x "$RUNNER"

CRON_CMD="10 */4 * * * $RUNNER >> /tmp/agy_local_neon_remediator.log 2>&1"
EXISTING="$(crontab -l 2>/dev/null || true)"

if printf '%s\n' "$EXISTING" | grep -Fq "run_local_neon_agent.sh"; then
  echo "Cron entry for run_local_neon_agent.sh is already installed:"
  printf '%s\n' "$EXISTING" | grep -F "run_local_neon_agent.sh"
else
  {
    printf '%s\n' "$EXISTING" | sed '/^$/d'
    printf '%s\n' "$CRON_CMD"
  } | crontab -
  echo "Installed 4-hourly local Gemini 4 Neon (Low) cron job:"
  echo "  $CRON_CMD"
fi

echo ""
echo "Running an immediate initial pass now? Execute:"
echo "  $RUNNER"

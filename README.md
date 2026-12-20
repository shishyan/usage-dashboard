# Unified Usage & Quota Dashboard

GitHub Pages dashboard showing live sanitized usage & quota status for:

- **ElevenLabs** (`ELEVENLABS_API_KEY`, `ELEVENLABS_FALLBACK_API_KEY`, + browser-only `localStorage` keys) & pending episode queue
- **Google Flow (`gflow`)** profiles & credit balances (`gurukuladesam`, `nagaraj957`, `nagaraj97`, `sashanaga`, `shishyan`)
- **Flow Music & Audio** (Google Flow Music/Audio credit pool, `gflow audio` SFX, Suno cached catalog, 4-stem studio WAVs)
- **Google Accounts & Infrastructure**:
  - YouTube Data API v3 Cloud Projects (`10,000 units/day` each + exhausted registry)
  - YouTube Channel OAuth tokens & live subscriber/video stats
  - Google Drive (`rclone about gdrive:`) storage quota
  - Google Colab 7-Account `15`-Concurrent GPU/CPU Pool (`~/.config/colab-cli/accounts/*_adc.json`: `4 Paid × 3` [`1 GPU + 2 High-RAM`] + `3 Free × 1` [`Free T4 GPU / CPU`] = `15` concurrent VMs)
  - Gemini API key health

## Security

No API keys, OAuth tokens, or cookies are ever committed to this repository. `docs/data/status.json` contains sanitized counts and masked key tails only.

## Refreshing Data

1. **Update static GitHub Pages snapshot**:
   ```bash
   /home/shishyan/GuruKulaDesam_Local/.venv/bin/python scripts/collect_usage.py --probe-youtube
   git add docs/data/status.json && git commit -m "Update usage snapshot" && git push
   ```
2. **Live Local Bridge (1-click refresh in browser)**:
   ```bash
   /home/shishyan/GuruKulaDesam_Local/.venv/bin/python scripts/serve_local.py
   ```
   Then click **Local Bridge Refresh** in the dashboard header.

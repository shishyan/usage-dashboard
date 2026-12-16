#!/usr/bin/env python3
"""
scripts/serve_local.py

Local CORS-enabled HTTP bridge (http://127.0.0.1:8787) so the GitHub Pages
dashboard can:
  - GET  /api/status : live refresh of all accounts, gflow, Colab, Drive, YouTube & ElevenLabs
  - POST /api/fix    : trigger one-click auth / repair for gflow profiles, YouTube OAuth tokens, etc.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from collect_usage import DEFAULT_OUT, collect_all

import threading
import time

GKD_TOOLS = Path("/home/shishyan/GitHub/Shishyan/GuruKulaDesam/tools")
VENV_PYTHON = "/home/shishyan/GuruKulaDesam_Local/.venv/bin/python"
REFRESH_INTERVAL_SEC = 45
AGY_USAGE_PATH = Path.home() / ".gemini" / "antigravity_usage.json"

_CACHE_LOCK = threading.Lock()
_LATEST_PAYLOAD: dict[str, object] | None = None
_LAST_REFRESH_TS = 0.0


def _refresh_cache(refresh_gflow: bool = False, probe_youtube: bool = False) -> dict[str, object]:
    global _LATEST_PAYLOAD, _LAST_REFRESH_TS
    payload = collect_all(refresh_gflow=refresh_gflow, probe_youtube=probe_youtube)
    with _CACHE_LOCK:
        _LATEST_PAYLOAD = payload
        _LAST_REFRESH_TS = time.time()
    try:
        DEFAULT_OUT.parent.mkdir(parents=True, exist_ok=True)
        DEFAULT_OUT.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    except OSError:
        pass
    return payload


def _background_refresh_loop() -> None:
    while True:
        try:
            _refresh_cache(refresh_gflow=False, probe_youtube=False)
        except Exception:
            pass
        time.sleep(REFRESH_INTERVAL_SEC)


def _save_weekly_override(body: dict[str, object]) -> dict[str, object]:
    acct = str(body.get("account") or "").strip().lower()
    if not acct:
        return {"ok": False, "message": "Missing account name."}
    existing: dict[str, dict[str, object]] = {}
    if AGY_USAGE_PATH.exists():
        try:
            existing = json.loads(AGY_USAGE_PATH.read_text(encoding="utf-8"))
        except Exception:
            existing = {}

    now_ms = int(time.time() * 1000)
    entry = dict(existing.get(acct) or {})
    for key in ("agy_weekly_pct_left", "agy_5h_pct_left", "veo_weekly_used", "veo_weekly_limit"):
        if body.get(key) not in (None, ""):
            entry[key] = int(float(str(body[key])))
    if body.get("agy_weekly_reset_hours") not in (None, ""):
        entry["agy_weekly_reset_ms"] = now_ms + int(float(str(body["agy_weekly_reset_hours"])) * 3600 * 1000)
    if body.get("agy_5h_reset_hours") not in (None, ""):
        entry["agy_5h_reset_ms"] = now_ms + int(float(str(body["agy_5h_reset_hours"])) * 3600 * 1000)
    existing[acct] = entry
    AGY_USAGE_PATH.parent.mkdir(parents=True, exist_ok=True)
    AGY_USAGE_PATH.write_text(json.dumps(existing, indent=2) + "\n", encoding="utf-8")
    payload = _refresh_cache(refresh_gflow=False, probe_youtube=False)
    return {"ok": True, "account": acct, "override": entry, "status": payload}


def run_fix(fix_type: str, target: str) -> dict[str, object]:
    env = os.environ.copy()
    env["GFLOW_CLI_UPDATE_CHECK"] = "0"

    if fix_type == "gflow":
        # Try headless renew first; if not linked or still failing, launch interactive login/open
        proc = subprocess.run(
            ["gflow-headless", "auth", "renew", "--profile", target],
            capture_output=True,
            text=True,
            timeout=60,
            env=env,
        )
        out = (proc.stdout + "\n" + proc.stderr).strip()
        if proc.returncode == 0 and "renewed" in out.lower():
            return {"ok": True, "action": "renewed", "message": f"Headlessly renewed gflow profile '{target}'."}

        # Fall back to opening browser for Google 'Confirm it's you' or login
        subcmd = "login" if "not_linked" in out.lower() or "no profile" in out.lower() else "open"
        cmd = ["gflow", "auth", subcmd, "--profile", target]
        if subcmd == "login":
            cmd.extend(["--browser", "chrome"])
        subprocess.Popen(cmd, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        return {
            "ok": True,
            "action": f"browser_{subcmd}",
            "message": f"Launched `{' '.join(cmd)}` on your workstation. Complete Google sign-in in Chrome, close Chrome, then click Local Sync.",
        }

    if fix_type == "youtube_token":
        m = re.search(r"(\d{10,})", target)
        if m:
            pid = m.group(1)
            cmd = [VENV_PYTHON, str(GKD_TOOLS / "quota_rotator.py"), "--authorize", pid]
            subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            return {
                "ok": True,
                "action": "oauth_browser",
                "message": f"Started OAuth authorization for Cloud Project {pid}. Complete consent in Chrome.",
            }
        if "gurukuladesam2" in target:
            cmd = [VENV_PYTHON, str(GKD_TOOLS / "authorize_gurukuladesam2.py")]
            subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            return {
                "ok": True,
                "action": "oauth_browser",
                "message": "Started OAuth authorization for @GuruKulaDesam2.",
            }
        return {
            "ok": False,
            "message": f"No automated OAuth script mapped for '{target}'. Re-run its channel auth script.",
        }

    return {"ok": False, "message": f"Unknown fix type: {fix_type}"}


class StatusHandler(BaseHTTPRequestHandler):
    def _send_cors(self, status: int = 200, content_type: str = "application/json") -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Allow-Private-Network", "true")
        self.end_headers()

    def do_OPTIONS(self) -> None:
        self._send_cors(204)

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        if parsed.path != "/api/status":
            self._send_cors(404)
            self.wfile.write(json.dumps({"error": "Not found"}).encode("utf-8"))
            return

        qs = parse_qs(parsed.query)
        refresh_gflow = qs.get("refresh_gflow", ["0"])[0] == "1"
        probe_youtube = qs.get("probe_youtube", ["0"])[0] == "1"
        force = qs.get("force", ["0"])[0] == "1"

        try:
            with _CACHE_LOCK:
                cached = _LATEST_PAYLOAD
            if cached is not None and not (force or refresh_gflow or probe_youtube):
                payload = cached
            else:
                payload = _refresh_cache(refresh_gflow=refresh_gflow, probe_youtube=probe_youtube)
            self._send_cors(200)
            self.wfile.write(json.dumps(payload, indent=2, ensure_ascii=False).encode("utf-8"))
        except Exception as exc:
            self._send_cors(500)
            self.wfile.write(json.dumps({"error": str(exc)}).encode("utf-8"))

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if length > 0 else b"{}"
        try:
            body = json.loads(raw.decode("utf-8"))
        except Exception as exc:
            self._send_cors(400)
            self.wfile.write(json.dumps({"ok": False, "message": f"Invalid JSON: {exc}"}).encode("utf-8"))
            return

        if parsed.path == "/api/weekly-override":
            try:
                result = _save_weekly_override(body)
                self._send_cors(200 if result.get("ok") else 400)
                self.wfile.write(json.dumps(result).encode("utf-8"))
            except Exception as exc:
                self._send_cors(500)
                self.wfile.write(json.dumps({"ok": False, "message": str(exc)}).encode("utf-8"))
            return

        if parsed.path != "/api/fix":
            self._send_cors(404)
            self.wfile.write(json.dumps({"error": "Not found"}).encode("utf-8"))
            return

        try:
            result = run_fix(str(body.get("type") or ""), str(body.get("target") or ""))
            self._send_cors(200 if result.get("ok") else 400)
            self.wfile.write(json.dumps(result).encode("utf-8"))
        except Exception as exc:
            self._send_cors(500)
            self.wfile.write(json.dumps({"ok": False, "message": str(exc)}).encode("utf-8"))


def main() -> None:
    if DEFAULT_OUT.exists():
        try:
            with _CACHE_LOCK:
                global _LATEST_PAYLOAD, _LAST_REFRESH_TS
                _LATEST_PAYLOAD = json.loads(DEFAULT_OUT.read_text(encoding="utf-8"))
                _LAST_REFRESH_TS = time.time()
        except Exception:
            pass
    t = threading.Thread(target=_background_refresh_loop, daemon=True)
    t.start()
    server = ThreadingHTTPServer(("127.0.0.1", 8787), StatusHandler)
    print("Serving live usage & fix bridge at http://127.0.0.1:8787 (45s cache refresh, Ctrl+C to stop)")
    server.serve_forever()


if __name__ == "__main__":
    main()

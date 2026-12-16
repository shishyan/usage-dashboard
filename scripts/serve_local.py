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

from collect_usage import collect_all

GKD_TOOLS = Path("/home/shishyan/GitHub/Shishyan/GuruKulaDesam/tools")
VENV_PYTHON = "/home/shishyan/GuruKulaDesam_Local/.venv/bin/python"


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

        try:
            payload = collect_all(refresh_gflow=refresh_gflow, probe_youtube=probe_youtube)
            self._send_cors(200)
            self.wfile.write(json.dumps(payload, indent=2, ensure_ascii=False).encode("utf-8"))
        except Exception as exc:
            self._send_cors(500)
            self.wfile.write(json.dumps({"error": str(exc)}).encode("utf-8"))

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        if parsed.path != "/api/fix":
            self._send_cors(404)
            self.wfile.write(json.dumps({"error": "Not found"}).encode("utf-8"))
            return

        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if length > 0 else b"{}"
        try:
            body = json.loads(raw.decode("utf-8"))
            result = run_fix(str(body.get("type") or ""), str(body.get("target") or ""))
            self._send_cors(200 if result.get("ok") else 400)
            self.wfile.write(json.dumps(result).encode("utf-8"))
        except Exception as exc:
            self._send_cors(500)
            self.wfile.write(json.dumps({"ok": False, "message": str(exc)}).encode("utf-8"))


def main() -> None:
    server = ThreadingHTTPServer(("127.0.0.1", 8787), StatusHandler)
    print("Serving live usage & fix bridge at http://127.0.0.1:8787 (Ctrl+C to stop)")
    server.serve_forever()


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""
scripts/serve_local.py

Optional local CORS-enabled HTTP bridge (http://127.0.0.1:8787/api/status)
so the GitHub Pages dashboard can trigger live local refreshes of gflow,
Google OAuth/YouTube, Drive, Colab, and ElevenLabs right from the browser.
"""

from __future__ import annotations

import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

from collect_usage import collect_all


class StatusHandler(BaseHTTPRequestHandler):
    def _send_cors(self, status: int = 200, content_type: str = "application/json") -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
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


def main() -> None:
    server = ThreadingHTTPServer(("127.0.0.1", 8787), StatusHandler)
    print("Serving live usage bridge at http://127.0.0.1:8787/api/status (Ctrl+C to stop)")
    server.serve_forever()


if __name__ == "__main__":
    main()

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

from collect_usage import (
    CHROME_PROFILE_MAP,
    DEFAULT_OUT,
    GKD_REPO,
    KNOWN_GOOGLE_ACCOUNTS,
    _load_gflow_cache,
    _parse_first_json_dict,
    _save_gflow_cache,
    collect_agent_routing,
    collect_all,
    now_ist_iso,
)

import mimetypes
import threading
import time

GKD_TOOLS = GKD_REPO / "tools"
DOCS_DIR = Path(__file__).resolve().parent.parent / "docs"
GFLOW_BIN = "/home/shishyan/.local/bin/gflow"
GFLOW_HEADLESS_BIN = "/home/shishyan/.local/bin/gflow-headless"
VENV_PYTHON = "/home/shishyan/GuruKulaDesam_Local/.venv/bin/python"
COLAB_BIN = "/home/shishyan/GuruKulaDesam_Local/.venv/bin/colab"
REFRESH_INTERVAL_SEC = 3600
AGY_USAGE_PATH = Path.home() / ".gemini" / "antigravity_usage.json"
ROUTING_PATH = Path.home() / ".gemini" / "agent_routing.json"
ACCOUNT_EMAILS = {a["name"].lower(): a["email"] for a in KNOWN_GOOGLE_ACCOUNTS}

_CACHE_LOCK = threading.Lock()
_COLLECT_LOCK = threading.Lock()
_ACTIVE_AUTH_PROCS: dict[str, subprocess.Popen[bytes]] = {}
_LATEST_PAYLOAD: dict[str, object] | None = None
_LAST_REFRESH_TS = 0.0


def enrich_desktop_env() -> dict[str, str]:
    """Attach active desktop X11/Wayland/D-Bus vars so browser auth windows appear visibly on :0."""
    env = os.environ.copy()
    env["GFLOW_CLI_UPDATE_CHECK"] = "0"
    local_bin = str(Path.home() / ".local" / "bin")
    if local_bin not in env.get("PATH", "").split(":"):
        env["PATH"] = f"{local_bin}:{env.get('PATH', '/usr/local/bin:/usr/bin:/bin')}"
    uid = str(os.getuid())
    keys = ("DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "DBUS_SESSION_BUS_ADDRESS", "XDG_RUNTIME_DIR")
    for proc_name in ("gnome-shell", "Xwayland", "Xorg"):
        try:
            res = subprocess.run(["pgrep", "-u", uid, "-x", proc_name], capture_output=True, text=True, timeout=4)
            for pid in (res.stdout or "").split():
                raw = (Path("/proc") / pid.strip() / "environ").read_bytes().split(b"\x00")
                parsed = dict(e.decode("utf-8", "ignore").split("=", 1) for e in raw if b"=" in e)
                if parsed.get("DISPLAY") or parsed.get("WAYLAND_DISPLAY"):
                    for k in keys:
                        if parsed.get(k):
                            env[k] = parsed[k]
                    return env
        except Exception:
            continue
    env.setdefault("DISPLAY", ":0")
    xauth = Path("/run/user/1000/gdm/Xauthority")
    if xauth.exists():
        env.setdefault("XAUTHORITY", str(xauth))
    return env


def _load_routing() -> dict[str, object]:
    if ROUTING_PATH.exists():
        try:
            return json.loads(ROUTING_PATH.read_text(encoding="utf-8"))
        except Exception:
            pass
    return {"auto_failover": True}


def _save_routing(routing: dict[str, object]) -> None:
    ROUTING_PATH.parent.mkdir(parents=True, exist_ok=True)
    ROUTING_PATH.write_text(json.dumps(routing, indent=2) + "\n", encoding="utf-8")


def _auto_heal_routing(payload: dict[str, object]) -> dict[str, object]:
    """If auto_failover is enabled and current default gflow profile is dead/0-credit, switch to best profile."""
    routing = payload.get("agent_routing") or {}
    if not isinstance(routing, dict) or not routing.get("auto_failover", True):
        return payload
    profiles = ((payload.get("gflow") or {}).get("profiles") or []) if isinstance(payload.get("gflow"), dict) else []
    cur_def = next((p for p in profiles if p.get("is_default")), None)
    auth_good = [p for p in profiles if p.get("authenticated") and int(p.get("credits") or 0) > 0]
    if not auth_good:
        return payload
    cur_ok = bool(cur_def and cur_def.get("authenticated") and int(cur_def.get("credits") or 0) > 0)
    if cur_ok:
        return payload

    best = max(auth_good, key=lambda p: int(p.get("credits") or 0))
    best_name = str(best.get("profile") or "")
    if not best_name or (cur_def and cur_def.get("profile") == best_name):
        return payload

    try:
        subprocess.run(
            ["gflow-headless", "auth", "use", best_name],
            capture_output=True,
            text=True,
            timeout=25,
            env={**os.environ, "GFLOW_CLI_UPDATE_CHECK": "0"},
        )
        saved = _load_routing()
        saved["visual_cli_profile"] = best_name
        saved["last_auto_heal"] = f"{time.strftime('%H:%M IST')}: switched CLI from {cur_def.get('profile') if cur_def else 'none'} -> {best_name} ({best.get('credits')} cr)"
        _save_routing(saved)
        return collect_all(refresh_gflow=False, probe_youtube=False)
    except Exception:
        return payload


def _refresh_cache(refresh_gflow: bool = False, probe_youtube: bool = False) -> dict[str, object]:
    global _LATEST_PAYLOAD, _LAST_REFRESH_TS
    with _COLLECT_LOCK:
        payload = collect_all(refresh_gflow=refresh_gflow, probe_youtube=probe_youtube)
        payload = _auto_heal_routing(payload)
    with _CACHE_LOCK:
        _LATEST_PAYLOAD = payload
        _LAST_REFRESH_TS = time.time()
    try:
        DEFAULT_OUT.parent.mkdir(parents=True, exist_ok=True)
        DEFAULT_OUT.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    except OSError:
        pass
    return payload


def _fast_patch_payload(visual_cli_target: str | None = None) -> dict[str, object]:
    """Patch routing & weekly overrides in-memory and recompute routing stages in <10ms."""
    global _LATEST_PAYLOAD
    with _CACHE_LOCK:
        base = _LATEST_PAYLOAD
        if base is None and DEFAULT_OUT.exists():
            try:
                base = json.loads(DEFAULT_OUT.read_text(encoding="utf-8"))
            except Exception:
                base = {}
        payload = json.loads(json.dumps(base or {}))

    if visual_cli_target:
        for p in (payload.get("gflow") or {}).get("profiles") or []:
            if isinstance(p, dict):
                p["is_default"] = p.get("profile") == visual_cli_target

    overrides: dict[str, dict[str, object]] = {}
    if AGY_USAGE_PATH.exists():
        try:
            overrides = json.loads(AGY_USAGE_PATH.read_text(encoding="utf-8"))
        except Exception:
            overrides = {}

    gem = (payload.get("google") or {}).get("gemini_api") or {}
    for acct in gem.get("workspace_accounts") or []:
        if not isinstance(acct, dict):
            continue
        name = str(acct.get("name") or "").lower()
        ov = overrides.get(name) or {}
        wk = acct.get("weekly")
        if not isinstance(wk, dict):
            continue
        for k in ("agy_weekly_pct_left", "agy_5h_pct_left", "agy_weekly_reset_ms", "agy_5h_reset_ms", "veo_weekly_used", "veo_weekly_limit"):
            if ov.get(k) is not None:
                wk[k] = ov[k]
        used = int(wk.get("veo_weekly_used") or 0)
        lim = int(wk.get("veo_weekly_limit") or 0)
        wk["veo_weekly_remaining"] = max(0, lim - used)
        wk["veo_weekly_pct"] = round((used / lim) * 100, 1) if lim > 0 else 0.0

    payload["agent_routing"] = collect_agent_routing(
        payload.get("elevenlabs") or {},
        payload.get("gflow") or {},
        payload.get("google") or {},
    )
    with _CACHE_LOCK:
        _LATEST_PAYLOAD = payload
    try:
        DEFAULT_OUT.parent.mkdir(parents=True, exist_ok=True)
        DEFAULT_OUT.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    except OSError:
        pass
    return payload


def _handle_switch(body: dict[str, object]) -> dict[str, object]:
    target_type = str(body.get("target_type") or "").strip()
    target = str(body.get("target") or "").strip()
    routing = _load_routing()
    msg = ""

    if target_type == "visual_cli":
        proc = subprocess.run(
            ["gflow-headless", "auth", "use", target],
            capture_output=True,
            text=True,
            timeout=30,
            env={**os.environ, "GFLOW_CLI_UPDATE_CHECK": "0"},
        )
        if proc.returncode != 0:
            return {"ok": False, "message": f"gflow auth use {target} failed: {(proc.stdout + proc.stderr).strip()[:160]}"}
        routing["visual_cli_profile"] = target
        msg = f"Switched active Visual CLI (`gflow`) default profile to '{target}'."
    elif target_type == "web_video":
        prio = [x for x in (routing.get("web_video_priority") or ["gurukuladesam", "shishyan", "sashanaga", "nagaraj957"]) if x != target]
        routing["web_video_primary"] = target
        routing["web_video_priority"] = [target] + prio
        msg = f"Promoted '{target}' to #1 Web Video primary account."
    elif target_type == "flowmusic":
        routing["flowmusic_account"] = target
        msg = f"Set Music Video Studio account to '{target}'."
    elif target_type == "voice_slot":
        routing["voice_slot"] = target
        msg = f"Set Voice Synthesis slot to '{target}'."
    elif target_type == "youtube_project":
        routing["youtube_gcp_project"] = target
        msg = f"Switched active Publishing GCP quota project to '{target}'."
    elif target_type == "auto_failover":
        enabled = bool(body.get("enabled", True))
        routing["auto_failover"] = enabled
        msg = f"Auto-Failover {'ENABLED' if enabled else 'DISABLED'}."
    else:
        return {"ok": False, "message": f"Unknown switch target_type: {target_type}"}

    _save_routing(routing)
    payload = _fast_patch_payload(target if target_type == "visual_cli" else None)
    return {"ok": True, "message": msg, "status": payload}


def _background_refresh_loop() -> None:
    if _LATEST_PAYLOAD is not None:
        time.sleep(REFRESH_INTERVAL_SEC)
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
    payload = _fast_patch_payload()
    return {"ok": True, "account": acct, "override": entry, "status": payload}


def _refresh_single_gflow_profile(target: str) -> None:
    """After interactive `gflow auth login` finishes, read that single profile's live credits in ~3s and patch cache."""
    global _LATEST_PAYLOAD
    env = os.environ.copy()
    env["GFLOW_CLI_UPDATE_CHECK"] = "0"
    env["GFLOW_CLI_LEASE_WAIT_SECONDS"] = "15"
    env.pop("DBUS_SESSION_BUS_ADDRESS", None)
    try:
        proc = subprocess.run(
            [GFLOW_HEADLESS_BIN, "credits", "user", "--profile", target, "--json"],
            capture_output=True,
            text=True,
            timeout=45,
            env=env,
        )
        parsed = _parse_first_json_dict((proc.stdout or "").strip())
    except Exception:
        parsed = None

    if not (parsed and parsed.get("authenticated") and parsed.get("credits") is not None):
        return

    new_credits = int(parsed["credits"])
    now_label = now_ist_iso()
    gcache = _load_gflow_cache()
    gcache[target.lower()] = {
        "credits": new_credits,
        "email": parsed.get("email") or ACCOUNT_EMAILS.get(target.lower()),
        "synced_at_ist": now_label,
    }
    _save_gflow_cache(gcache)

    with _CACHE_LOCK:
        payload = json.loads(json.dumps(_LATEST_PAYLOAD or {}))
    for p in (payload.get("gflow") or {}).get("profiles") or []:
        if isinstance(p, dict) and str(p.get("profile") or "").lower() == target.lower():
            p["authenticated"] = True
            p["credits"] = new_credits
            p["credits_cached"] = False
            p["credits_synced_ist"] = now_label
            p["status"] = "ok"
            p["error"] = None
            p["error_type"] = None
    if isinstance(payload.get("gflow"), dict):
        payload["gflow"]["total_credits"] = sum(
            int(p["credits"]) for p in (payload["gflow"].get("profiles") or []) if isinstance(p.get("credits"), (int, float))
        )
    gem = (payload.get("google") or {}).get("gemini_api") or {}
    for acct in gem.get("workspace_accounts") or []:
        if isinstance(acct, dict) and str(acct.get("name") or "").lower() == target.lower():
            monthly = int(acct.get("monthly_credits") or 100)
            used = max(0, monthly - new_credits)
            acct["remaining_credits"] = new_credits
            acct["credits_cached"] = False
            acct["credits_synced_ist"] = now_label
            acct["used_credits"] = used
            acct["used_pct"] = round((used / monthly) * 100, 1) if monthly > 0 else None
            acct["authenticated"] = True
            acct["status"] = "ok"
    payload["generated_at_ist"] = now_label
    payload["agent_routing"] = collect_agent_routing(
        payload.get("elevenlabs") or {},
        payload.get("gflow") or {},
        payload.get("google") or {},
    )
    with _CACHE_LOCK:
        _LATEST_PAYLOAD = payload
    try:
        DEFAULT_OUT.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    except OSError:
        pass


def run_fix(fix_type: str, target: str) -> dict[str, object]:
    env = enrich_desktop_env()

    if fix_type == "gflow":
        existing_proc = _ACTIVE_AUTH_PROCS.get(target)
        if existing_proc is not None and existing_proc.poll() is None:
            return {
                "ok": True,
                "action": "browser_login",
                "message": f"Chrome sign-in window for '{target}' is already open on your desktop! Finish Flow login there.",
            }

        email = ACCOUNT_EMAILS.get(target.lower())
        cmd = [GFLOW_BIN, "auth", "login", "--browser", "chrome", "--profile", target]
        if email:
            cmd.extend(["--account", email])
        log_path = Path(f"/tmp/gflow_auth_{target}.log")
        log_fh = log_path.open("wb")
        proc = subprocess.Popen(cmd, env=env, stdin=subprocess.DEVNULL, stdout=log_fh, stderr=subprocess.STDOUT, start_new_session=True)
        _ACTIVE_AUTH_PROCS[target] = proc

        def _watch_login() -> None:
            try:
                rc = proc.wait(timeout=630)
            except Exception:
                rc = -1
            finally:
                log_fh.close()
                _ACTIVE_AUTH_PROCS.pop(target, None)
            if rc == 0:
                _refresh_single_gflow_profile(target)

        threading.Thread(target=_watch_login, daemon=True).start()
        acct_hint = f" ({email})" if email else ""
        return {
            "ok": True,
            "action": "browser_login",
            "message": f"Opened Chrome on your desktop for '{target}'{acct_hint}. Sign in until the Flow prompt page loads — Chrome will auto-close and update this row automatically!",
        }

    if fix_type == "gemini_web":
        prof_dir = Path.home() / ".local" / "share" / "gflow-cli" / f"profile_{target}"
        prof_dir.mkdir(parents=True, exist_ok=True)
        cmd = ["google-chrome", f"--user-data-dir={prof_dir}", "--no-first-run", "--new-window", "https://gemini.google.com/app"]
        subprocess.Popen(cmd, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
        return {
            "ok": True,
            "action": "gemini_web_login",
            "message": f"Opened Gemini Web for '{target}' on desktop. Sign in, then close that Chrome window so headless :98 workers can use it.",
        }

    if fix_type == "flowmusic":
        chrome_prof = CHROME_PROFILE_MAP.get(target.lower(), "Profile 7")
        cmd = ["google-chrome", f"--profile-directory={chrome_prof}", "--new-window", "https://www.flowmusic.app/session"]
        subprocess.Popen(cmd, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
        return {
            "ok": True,
            "action": "flowmusic_login",
            "message": f"Opened Flow Music Studio in Chrome '{chrome_prof}' ({target}) on desktop. Sign in and click Create a song.",
        }

    if fix_type == "colab_stop":
        proc = subprocess.run([COLAB_BIN, "stop", "-s", target], capture_output=True, text=True, timeout=30, env=env)
        _refresh_cache(refresh_gflow=False, probe_youtube=False)
        return {
            "ok": proc.returncode == 0,
            "action": "colab_stopped",
            "message": f"Stopped Colab session {target}: {(proc.stdout + proc.stderr).strip()[:160]}",
        }

    if fix_type == "clear_yt_exhausted":
        ex_file = GKD_REPO / "data" / "credentials" / f"quota_exhausted_{target}.json"
        if ex_file.exists():
            ex_file.unlink()
        _refresh_cache(refresh_gflow=False, probe_youtube=False)
        return {"ok": True, "action": "cleared_exhausted", "message": f"Cleared exhausted marker for GCP project {target}."}

    if fix_type == "youtube_token":
        m = re.search(r"(\d{10,})", target)
        if m:
            pid = m.group(1)
            cmd = [VENV_PYTHON, str(GKD_TOOLS / "quota_rotator.py"), "--authorize", "--project", pid]
            subprocess.Popen(cmd, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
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
    def log_message(self, format: str, *args: object) -> None:
        super().log_message(format, *args)

    def _safe_write(self, data: bytes) -> None:
        try:
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _send_cors(self, status: int = 200, content_type: str = "application/json") -> bool:
        try:
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.send_header("Access-Control-Allow-Private-Network", "true")
            self.end_headers()
            return True
        except (BrokenPipeError, ConnectionResetError):
            return False

    def do_OPTIONS(self) -> None:
        self._send_cors(204)

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        if parsed.path != "/api/status":
            rel = "index.html" if parsed.path in ("", "/") else parsed.path.lstrip("/")
            candidate = (DOCS_DIR / rel).resolve()
            if DOCS_DIR.resolve() in candidate.parents or candidate == (DOCS_DIR / "index.html").resolve():
                if candidate.is_file():
                    ctype = mimetypes.guess_type(str(candidate))[0] or "application/octet-stream"
                    if self._send_cors(200, f"{ctype}; charset=utf-8" if ctype.startswith(("text/", "application/javascript", "application/json")) else ctype):
                        self._safe_write(candidate.read_bytes())
                    return
            if self._send_cors(404):
                self._safe_write(json.dumps({"error": "Not found"}).encode("utf-8"))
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
            if self._send_cors(200):
                self._safe_write(json.dumps(payload, indent=2, ensure_ascii=False).encode("utf-8"))
        except Exception as exc:
            if self._send_cors(500):
                self._safe_write(json.dumps({"error": str(exc)}).encode("utf-8"))

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if length > 0 else b"{}"
        try:
            body = json.loads(raw.decode("utf-8"))
        except Exception as exc:
            if self._send_cors(400):
                self._safe_write(json.dumps({"ok": False, "message": f"Invalid JSON: {exc}"}).encode("utf-8"))
            return

        if parsed.path == "/api/switch":
            try:
                result = _handle_switch(body)
                if self._send_cors(200 if result.get("ok") else 400):
                    self._safe_write(json.dumps(result).encode("utf-8"))
            except Exception as exc:
                if self._send_cors(500):
                    self._safe_write(json.dumps({"ok": False, "message": str(exc)}).encode("utf-8"))
            return

        if parsed.path == "/api/weekly-override":
            try:
                result = _save_weekly_override(body)
                if self._send_cors(200 if result.get("ok") else 400):
                    self._safe_write(json.dumps(result).encode("utf-8"))
            except Exception as exc:
                if self._send_cors(500):
                    self._safe_write(json.dumps({"ok": False, "message": str(exc)}).encode("utf-8"))
            return

        if parsed.path != "/api/fix":
            if self._send_cors(404):
                self._safe_write(json.dumps({"error": "Not found"}).encode("utf-8"))
            return

        try:
            result = run_fix(str(body.get("type") or ""), str(body.get("target") or ""))
            if self._send_cors(200 if result.get("ok") else 400):
                self._safe_write(json.dumps(result).encode("utf-8"))
        except Exception as exc:
            if self._send_cors(500):
                self._safe_write(json.dumps({"ok": False, "message": str(exc)}).encode("utf-8"))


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

#!/usr/bin/env python3
"""
scripts/collect_usage.py

Collects sanitized, live usage & quota status across:
  1. Google Accounts (gflow profiles, YouTube Data API OAuth tokens & Cloud projects,
     Google Drive storage, Google Colab GPU sessions, Gemini API health)
  2. Google Flow (gflow credits per profile)
  3. Flow Music & Audio (Flow unified audio/music, gflow audio, Suno local catalog, 4-stem WAVs)
  4. ElevenLabs (all configured API keys via /v1/user/subscription + pending queue)

Writes sanitized JSON (NO secrets, NO tokens, NO raw API keys) to docs/data/status.json.
"""

from __future__ import annotations

import argparse
import datetime as dt
import glob
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Any

import requests

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_OUT = ROOT / "docs" / "data" / "status.json"

GKD_REPO = Path("/home/shishyan/GitHub/Shishyan/GuruKulaDesam")
GKD_LOCAL = Path("/home/shishyan/GuruKulaDesam_Local")
KGS_REPO = Path("/home/shishyan/GitHub/Karmic-Genie-Show")

IST = dt.timezone(dt.timedelta(hours=5, minutes=30))


def now_ist_iso() -> str:
    return dt.datetime.now(IST).strftime("%Y-%m-%d %H:%M:%S IST")


def now_utc_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def load_env_files() -> dict[str, str]:
    merged: dict[str, str] = {}
    env_paths = [
        GKD_LOCAL / ".env",
        GKD_REPO / ".env",
        KGS_REPO / ".env",
    ]
    for p in env_paths:
        if not p.exists():
            continue
        try:
            for line in p.read_text(encoding="utf-8", errors="ignore").splitlines():
                line = line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                k, v = line.split("=", 1)
                k = k.strip()
                v = v.strip().strip('"').strip("'")
                if k and v and k not in merged:
                    merged[k] = v
        except OSError:
            pass
    # Process environment overrides .env files
    for k, v in os.environ.items():
        if v:
            merged[k] = v
    return merged


def collect_elevenlabs(env: dict[str, str]) -> dict[str, Any]:
    candidates = [
        ("Primary (ShishyanTM)", "ELEVENLABS_API_KEY", env.get("ELEVENLABS_API_KEY", "")),
        ("Fallback (GuruKulaDesam)", "ELEVENLABS_FALLBACK_API_KEY", env.get("ELEVENLABS_FALLBACK_API_KEY", "")),
    ]
    seen_keys: set[str] = set()
    accounts: list[dict[str, Any]] = []
    total_remaining = 0
    total_limit = 0
    total_used = 0

    for label, env_var, key in candidates:
        key = key.strip()
        if not key or key in seen_keys:
            continue
        seen_keys.add(key)
        tail = key[-4:] if len(key) >= 4 else "****"
        entry: dict[str, Any] = {
            "label": label,
            "env_var": env_var,
            "key_tail": f"...{tail}",
            "status": "unknown",
        }
        try:
            r = requests.get(
                "https://api.elevenlabs.io/v1/user/subscription",
                headers={"xi-api-key": key},
                timeout=12,
            )
            if r.ok:
                d = r.json()
                used = int(d.get("character_count") or 0)
                limit = int(d.get("character_limit") or 0)
                rem = max(0, limit - used)
                reset_unix = d.get("next_character_count_reset_unix")
                reset_ist = None
                if reset_unix:
                    reset_ist = dt.datetime.fromtimestamp(int(reset_unix), tz=IST).strftime("%Y-%m-%d %H:%M IST")
                pct = round((used / limit) * 100, 1) if limit > 0 else 0.0
                entry.update(
                    {
                        "status": "ok",
                        "tier": d.get("tier"),
                        "subscription_status": d.get("status"),
                        "used_chars": used,
                        "limit_chars": limit,
                        "remaining_chars": rem,
                        "used_pct": pct,
                        "reset_unix": reset_unix,
                        "reset_ist": reset_ist,
                        "voice_limit": d.get("voice_limit"),
                        "currency": d.get("currency"),
                    }
                )
                total_remaining += rem
                total_limit += limit
                total_used += used
            else:
                entry["status"] = "error"
                entry["http_status"] = r.status_code
                entry["error"] = f"HTTP {r.status_code}"
        except Exception as exc:
            entry["status"] = "error"
            entry["error"] = str(exc)
        accounts.append(entry)

    pending_queue: dict[str, Any] = {}
    pq_path = GKD_LOCAL / "pending_quota_queue.json"
    if pq_path.exists():
        try:
            pq = json.loads(pq_path.read_text(encoding="utf-8"))
            pending_queue = {
                "updated_at_ist": pq.get("updated_at_ist"),
                "pending_thala_varalaru_count": pq.get("pending_thala_varalaru_count"),
                "pending_actions": [
                    {
                        "priority": item.get("priority"),
                        "id": item.get("id"),
                        "channel": item.get("channel"),
                        "title_ta": item.get("title_ta"),
                        "estimated_chars": item.get("estimated_elevenlabs_chars")
                        or item.get("estimated_elevenlabs_chars_per_ep"),
                        "status": item.get("status"),
                    }
                    for item in pq.get("pending_actions", [])
                ],
            }
        except Exception:
            pass

    return {
        "accounts": accounts,
        "total_used_chars": total_used,
        "total_limit_chars": total_limit,
        "total_remaining_chars": total_remaining,
        "pending_queue": pending_queue,
    }


def collect_gflow(refresh: bool = False) -> dict[str, Any]:
    cmd = ["gflow-headless", "credits", "list", "--json"]
    if refresh:
        cmd.append("--refresh")
    env = os.environ.copy()
    env["GFLOW_CLI_UPDATE_CHECK"] = "0"

    try:
        proc = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=150 if refresh else 120,
            env=env,
        )
        raw = proc.stdout.strip()
        # Find the JSON object containing "profiles" (skipping any structlog lines)
        data = None
        decoder = json.JSONDecoder()
        pos = 0
        while True:
            idx = raw.find("{", pos)
            if idx == -1:
                break
            try:
                obj, end = decoder.raw_decode(raw, idx)
                if isinstance(obj, dict) and "profiles" in obj:
                    data = obj
                    break
                pos = end
            except json.JSONDecodeError:
                pos = idx + 1
        if data is not None:
            profiles = []
            for p in data.get("profiles", []):
                profiles.append(
                    {
                        "profile": p.get("profile"),
                        "email": p.get("email"),
                        "is_default": bool(p.get("is_default")),
                        "authenticated": bool(p.get("authenticated")),
                        "credits": p.get("credits"),
                        "subscription_credits": p.get("subscription_credits"),
                        "user_paygate_tier": p.get("user_paygate_tier"),
                        "service_tier": p.get("service_tier"),
                        "sku": p.get("sku"),
                        "status": p.get("status"),
                        "error": p.get("error"),
                        "error_type": p.get("error_type"),
                    }
                )
            return {
                "status": data.get("status", "unknown"),
                "total_credits": data.get("total_credits", 0),
                "count": data.get("count", len(profiles)),
                "profiles": profiles,
            }
        return {
            "status": "error",
            "total_credits": 0,
            "count": 0,
            "profiles": [],
            "error": proc.stderr.strip()[:300] or "No JSON output from gflow-headless",
        }
    except FileNotFoundError:
        return {
            "status": "unavailable",
            "total_credits": 0,
            "count": 0,
            "profiles": [],
            "error": "gflow-headless CLI not found in PATH",
        }
    except subprocess.TimeoutExpired:
        return {
            "status": "timeout",
            "total_credits": 0,
            "count": 0,
            "profiles": [],
            "error": "gflow-headless credits list timed out",
        }
    except Exception as exc:
        return {
            "status": "error",
            "total_credits": 0,
            "count": 0,
            "profiles": [],
            "error": str(exc),
        }


def collect_flow_music(gflow_data: dict[str, Any], elevenlabs_data: dict[str, Any]) -> dict[str, Any]:
    suno_lyrics_dir = GKD_REPO / "production" / "suno_lyrics"
    suno_meta_dir = GKD_REPO / "production" / "suno_meta"
    suno_lyrics_count = len(list(suno_lyrics_dir.glob("*.txt"))) if suno_lyrics_dir.exists() else 0
    suno_meta_count = len(list(suno_meta_dir.glob("*.json"))) if suno_meta_dir.exists() else 0

    stems_dir = Path("/home/shishyan/GoogleDrive_GuruKulaDesam/Assets/tamil-daily-life")
    stem_files = ["Intro.wav", "Interlude.wav", "Background.wav", "Outro.wav"]
    stems_status = {
        name: (stems_dir / name).exists() for name in stem_files
    }

    return {
        "google_flow_audio_pool": {
            "provider": "Google Flow (flow.google.com)",
            "shared_credits": gflow_data.get("total_credits", 0),
            "active_profiles": sum(1 for p in gflow_data.get("profiles", []) if p.get("authenticated")),
            "total_profiles": gflow_data.get("count", 0),
            "note": "Google Flow Music & Sound share the Flow account credit pool above.",
        },
        "gflow_sound_fx": {
            "cli": "gflow audio generate",
            "provider": "ElevenLabs Sound Effects (uses ElevenLabs credits)",
            "elevenlabs_remaining_chars": elevenlabs_data.get("total_remaining_chars", 0),
        },
        "suno_catalog": {
            "lyrics_cached": suno_lyrics_count,
            "metadata_cached": suno_meta_count,
        },
        "studio_music_stems": {
            "all_present": all(stems_status.values()),
            "stems": stems_status,
        },
    }


def collect_youtube_and_google(env: dict[str, str], probe_youtube: bool = False) -> dict[str, Any]:
    creds_dir = GKD_REPO / "data" / "credentials"
    projects_dir = creds_dir / "projects"

    # 1. Exhausted project registry
    exhausted_map: dict[str, Any] = {}
    for ex_file in sorted(creds_dir.glob("quota_exhausted*.json")):
        try:
            data = json.loads(ex_file.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                for k, v in data.items():
                    exhausted_map[k] = v
        except Exception:
            pass

    # 2. Google Cloud Projects (10,000 units/day each)
    projects: list[dict[str, Any]] = []
    seen_pids: set[str] = set()
    if projects_dir.exists():
        for f in sorted(projects_dir.glob("client_secret_*.json")):
            m = re.search(r"(\d{10,})", f.name)
            pid = m.group(1) if m else f.stem
            if pid in seen_pids:
                continue
            seen_pids.add(pid)
            ex_info = exhausted_map.get(pid)
            is_exhausted = False
            exhausted_at_str = None
            if isinstance(ex_info, dict) and ex_info.get("exhausted_at"):
                age_sec = dt.datetime.now().timestamp() - float(ex_info["exhausted_at"])
                is_exhausted = age_sec < 12 * 3600
                exhausted_at_str = ex_info.get("date_str")
            projects.append(
                {
                    "project_id": pid,
                    "daily_quota_units": 10000,
                    "is_exhausted": is_exhausted,
                    "exhausted_at": exhausted_at_str,
                    "status": "exhausted" if is_exhausted else "available",
                }
            )

    # 3. YouTube OAuth Channel Tokens
    tokens: list[dict[str, Any]] = []
    if creds_dir.exists():
        for tf in sorted(creds_dir.glob("token*.json")):
            try:
                td = json.loads(tf.read_text(encoding="utf-8"))
                entry: dict[str, Any] = {
                    "name": tf.stem,
                    "has_refresh_token": bool(td.get("refresh_token")),
                    "expiry": td.get("expiry"),
                    "scopes_count": len(td.get("scopes") or []),
                    "status": "configured" if td.get("refresh_token") else "no_refresh_token",
                }
                if probe_youtube and td.get("refresh_token"):
                    try:
                        from google.auth.transport.requests import Request
                        from google.oauth2.credentials import Credentials
                        from googleapiclient.discovery import build

                        creds = Credentials.from_authorized_user_file(str(tf), td.get("scopes"))
                        if creds.expired and creds.refresh_token:
                            creds.refresh(Request())
                        yt = build("youtube", "v3", credentials=creds)
                        ch = yt.channels().list(part="snippet,statistics", mine=True).execute()
                        items = ch.get("items", [])
                        if items:
                            snip = items[0].get("snippet", {})
                            stats = items[0].get("statistics", {})
                            entry["channel_id"] = items[0].get("id")
                            entry["channel_title"] = snip.get("title")
                            entry["subscribers"] = int(stats.get("subscriberCount") or 0)
                            entry["video_count"] = int(stats.get("videoCount") or 0)
                            entry["status"] = "ok"
                        else:
                            entry["status"] = "no_channel"
                    except Exception as exc:
                        err_s = str(exc)
                        entry["status"] = "quota_exceeded" if "quotaExceeded" in err_s else "error"
                        entry["error"] = err_s[:180]
                tokens.append(entry)
            except Exception as exc:
                tokens.append({"name": tf.stem, "status": "error", "error": str(exc)[:120]})

    # 4. Google Drive via rclone
    drive_info: dict[str, Any] = {"status": "unknown"}
    try:
        proc = subprocess.run(["rclone", "about", "gdrive:", "--json"], capture_output=True, text=True, timeout=15)
        if proc.returncode == 0 and proc.stdout.strip():
            d = json.loads(proc.stdout)
            total = int(d.get("total") or 0)
            used = int(d.get("used") or 0)
            free = int(d.get("free") or 0)
            trashed = int(d.get("trashed") or 0)
            drive_info = {
                "status": "ok",
                "total_bytes": total,
                "used_bytes": used,
                "free_bytes": free,
                "trashed_bytes": trashed,
                "used_pct": round((used / total) * 100, 2) if total > 0 else 0.0,
            }
        else:
            drive_info = {"status": "error", "error": proc.stderr.strip()[:200]}
    except Exception as exc:
        drive_info = {"status": "error", "error": str(exc)[:180]}

    # 5. Google Colab GPU sessions
    colab_info: dict[str, Any] = {"active_sessions": 0, "sessions": [], "status": "idle"}
    colab_bin = GKD_LOCAL / ".venv" / "bin" / "colab"
    if colab_bin.exists():
        try:
            proc = subprocess.run([str(colab_bin), "ls"], capture_output=True, text=True, timeout=30)
            out = (proc.stdout + "\n" + proc.stderr).strip()
            if "No active sessions found" in out:
                colab_info = {"active_sessions": 0, "sessions": [], "status": "idle"}
            else:
                lines = [ln.strip() for ln in out.splitlines() if ln.strip() and not ln.strip().startswith("[colab]")]
                colab_info = {"active_sessions": len(lines), "sessions": lines[:10], "status": "active" if lines else "idle"}
        except Exception as exc:
            colab_info = {"active_sessions": 0, "sessions": [], "status": "error", "error": str(exc)[:150]}

    # 6. Gemini API Key health
    gemini_info: dict[str, Any] = {"status": "unconfigured"}
    gem_key = env.get("GEMINI_API_KEY", "").strip()
    if gem_key:
        try:
            r = requests.get(
                f"https://generativelanguage.googleapis.com/v1beta/models?pageSize=1&key={gem_key}",
                timeout=10,
            )
            gemini_info = {
                "status": "ok" if r.ok else "error",
                "http_status": r.status_code,
                "key_tail": f"...{gem_key[-4:]}",
            }
        except Exception as exc:
            gemini_info = {"status": "error", "error": str(exc)[:150], "key_tail": f"...{gem_key[-4:]}"}

    return {
        "cloud_projects": projects,
        "youtube_tokens": tokens,
        "google_drive": drive_info,
        "google_colab": colab_info,
        "gemini_api": gemini_info,
    }


def collect_all(refresh_gflow: bool = False, probe_youtube: bool = False) -> dict[str, Any]:
    env = load_env_files()
    elevenlabs = collect_elevenlabs(env)
    gflow = collect_gflow(refresh=refresh_gflow)
    flow_music = collect_flow_music(gflow, elevenlabs)
    google = collect_youtube_and_google(env, probe_youtube=probe_youtube)

    return {
        "schema_version": 1,
        "generated_at_ist": now_ist_iso(),
        "generated_at_utc": now_utc_iso(),
        "elevenlabs": elevenlabs,
        "gflow": gflow,
        "flow_music": flow_music,
        "google": google,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Collect live usage status for GitHub Pages dashboard.")
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT, help="Output JSON path")
    parser.add_argument("--refresh-gflow", action="store_true", help="Refresh expired gflow sessions headlessly")
    parser.add_argument("--probe-youtube", action="store_true", help="Live-probe YouTube OAuth tokens via Data API")
    args = parser.parse_args()

    payload = collect_all(refresh_gflow=args.refresh_gflow, probe_youtube=args.probe_youtube)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"Wrote {args.out} ({args.out.stat().st_size} bytes) at {payload['generated_at_ist']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

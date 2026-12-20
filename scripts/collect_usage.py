#!/usr/bin/env python3
"""
scripts/collect_usage.py

Collects sanitized, live usage & quota status across:
  1. ElevenLabs (GuruKulaDesam PRIMARY, ShishyanTM SECONDARY + pending queue)
  2. Google Flow (gflow credits for gurukuladesam, nagaraj957, sashanaga, shishyan, influenzian; excludes nagaraj97)
  3. Flow Music, Audio & Suno (@gurukuladesam & @shishyan Suno account status + 4-stem WAVs + gflow audio)
  4. YouTube Channels (live subscribers, total views, video count, OAuth token health)
  5. Google Cloud Console Projects (10,000 units/day quota pool + direct Cloud Console links)
  6. Google Colab GPU Usage (compute units balance, usage rate/hr, active GPU assignments across accounts)
  7. Google Drive (rclone storage) & Gemini API health

Writes sanitized JSON (NO secrets, NO tokens, NO raw API keys) to docs/data/status.json.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import subprocess
from pathlib import Path
from typing import Any

import requests

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_OUT = ROOT / "docs" / "data" / "status.json"

GKD_REPO = Path("/home/shishyan/GitHub/Shishyan/GuruKulaDesam")
GKD_LOCAL = Path("/home/shishyan/GuruKulaDesam_Local")
KGS_REPO = Path("/home/shishyan/GitHub/Karmic-Genie-Show")

IST = dt.timezone(dt.timedelta(hours=5, minutes=30))

CANONICAL_CHANNELS = [
    {"id": "UCPqB1A_WzpLJec6q69BOO3Q", "handle": "@guru-kula-desam", "account": "gurukuladesam@gmail.com"},
    {"id": "UCz4dzcjahGaIb5dZCv32AmA", "handle": "@GuruKulaDesam", "account": "gurukuladesam@gmail.com"},
    {"id": "UCGUmNzaV_OUFbsNdHJQtaNQ", "handle": "@GuruKulaDesam2", "account": "gurukuladesam@gmail.com"},
    {"id": "UCDdEZ6CPCr6tIzWdDY9mzxg", "handle": "@TamilDailyLife", "account": "tamildailylife / gurukuladesam"},
    {"id": "UCmixCKV4uTv3wIp634IRLXg", "handle": "@karmicgenie", "account": "karmicgenieshow@gmail.com"},
    {"id": "UCcJFqC7z0f-ARNcJadKiKpQ", "handle": "@influenzian", "account": "influenzian@gmail.com"},
    {"id": "UCYBmbzfDMh2xmV5Z-Ms59AQ", "handle": "@ThamaraiNagarajan", "account": "lotusnaga@gmail.com"},
]

KNOWN_GOOGLE_ACCOUNTS = [
    {"name": "gurukuladesam", "email": "gurukuladesam@gmail.com", "role": "Flagship / Guru Kula Desam"},
    {"name": "shishyan", "email": "shishyan@gmail.com", "role": "Primary Personal / GitHub / Drive"},
    {"name": "sashanaga", "email": "sashanaga@gmail.com", "role": "Flow Default / Production"},
    {"name": "nagaraj957", "email": "nagaraj957@gmail.com", "role": "Google Flow / Secondary"},
    {"name": "influenzian", "email": "influenzian@gmail.com", "role": "Influenzian Channel & Studio"},
    {"name": "karmicgenie", "email": "karmicgenieshow@gmail.com", "role": "Karmic Genie Show"},
    {"name": "lotusnaga", "email": "lotusnaga@gmail.com", "role": "Lotus Naga / Thamarai"},
]


def next_youtube_quota_reset_ist() -> str:
    now_utc = dt.datetime.now(dt.timezone.utc)
    reset_utc = now_utc.replace(hour=7, minute=0, second=0, microsecond=0)
    if now_utc >= reset_utc:
        reset_utc += dt.timedelta(days=1)
    return reset_utc.astimezone(IST).strftime("%Y-%m-%d %H:%M IST")


def now_ist_iso() -> str:
    return dt.datetime.now(IST).strftime("%Y-%m-%d %H:%M:%S IST")


def now_utc_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def load_env_files() -> dict[str, str]:
    merged: dict[str, str] = {}
    for p in (GKD_LOCAL / ".env", GKD_REPO / ".env", KGS_REPO / ".env"):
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
    for k, v in os.environ.items():
        if v:
            merged[k] = v
    return merged


def collect_elevenlabs(env: dict[str, str]) -> dict[str, Any]:
    # GuruKulaDesam is PRIMARY; ShishyanTM is SECONDARY; also scan Karmic-Genie-Show/.env for any additional keys
    candidates: list[tuple[str, str, str, bool]] = [
        ("GuruKulaDesam Pro 610k (gurukuladesam@gmail.com)", "ELEVENLABS_BACKUP_API_KEY", env.get("ELEVENLABS_GURUKULADESAM_API_KEY") or env.get("ELEVENLABS_BACKUP_API_KEY", ""), True),
        ("Primary (Nagarajan Creator)", "ELEVENLABS_FALLBACK_API_KEY", env.get("ELEVENLABS_FALLBACK_API_KEY", ""), False),
        ("Secondary (ShishyanTM Pro)", "ELEVENLABS_API_KEY", env.get("ELEVENLABS_API_KEY", ""), False),
    ]
    kgs_env = KGS_REPO / ".env"
    if kgs_env.exists():
        for ln in kgs_env.read_text(encoding="utf-8", errors="ignore").splitlines():
            ln = ln.strip()
            if ln.startswith("ELEVENLABS_API_KEY="):
                k_val = ln.split("=", 1)[1].strip().strip('"').strip("'")
                candidates.append(("KarmicGenie (Workspace)", "Karmic-Genie-Show/.env", k_val, False))
    seen_keys: set[str] = set()
    accounts: list[dict[str, Any]] = []
    total_remaining = 0
    total_limit = 0
    total_used = 0

    for label, env_var, key, is_primary in candidates:
        key = key.strip()
        if not key or key in seen_keys:
            continue
        seen_keys.add(key)
        tail = key[-4:] if len(key) >= 4 else "****"
        entry: dict[str, Any] = {
            "label": label,
            "is_primary": is_primary,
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


GFLOW_CREDITS_CACHE_PATH = Path.home() / ".cache" / "usage_dashboard_gflow_cache.json"
SEED_GFLOW_CREDITS: dict[str, dict[str, Any]] = {
    "gurukuladesam": {"credits": 5, "email": "gurukuladesam@gmail.com", "synced_at_ist": "2026-12-16 18:37 IST"},
    "nagaraj957": {"credits": 36, "email": "nagaraj957@gmail.com", "synced_at_ist": "2026-12-17 00:20 IST"},
    "sashanaga": {"credits": 50, "email": "sashanaga@gmail.com", "synced_at_ist": "2026-12-16 18:37 IST"},
    "shishyan": {"credits": 10050, "email": "shishyan@gmail.com", "synced_at_ist": "2026-12-16 18:37 IST"},
}


def _load_gflow_cache() -> dict[str, dict[str, Any]]:
    cache = {k: dict(v) for k, v in SEED_GFLOW_CREDITS.items()}
    if GFLOW_CREDITS_CACHE_PATH.exists():
        try:
            saved = json.loads(GFLOW_CREDITS_CACHE_PATH.read_text(encoding="utf-8"))
            if isinstance(saved, dict):
                for k, v in saved.items():
                    if isinstance(v, dict) and v.get("credits") is not None:
                        cache[k.lower()] = v
        except Exception:
            pass
    return cache


def _save_gflow_cache(cache: dict[str, dict[str, Any]]) -> None:
    try:
        GFLOW_CREDITS_CACHE_PATH.parent.mkdir(parents=True, exist_ok=True)
        GFLOW_CREDITS_CACHE_PATH.write_text(json.dumps(cache, indent=2) + "\n", encoding="utf-8")
    except Exception:
        pass


def _parse_first_json_dict(raw: str) -> dict[str, Any] | None:
    decoder = json.JSONDecoder()
    pos = 0
    while True:
        idx = raw.find("{", pos)
        if idx == -1:
            return None
        try:
            obj, end = decoder.raw_decode(raw, idx)
            if isinstance(obj, dict):
                return obj
            pos = end
        except json.JSONDecodeError:
            pos = idx + 1


def collect_gflow(refresh: bool = False) -> dict[str, Any]:
    """Query each configured gflow profile individually (skipping broken typo profiles) with last-known credit fallback."""
    import signal

    env = os.environ.copy()
    env["GFLOW_CLI_UPDATE_CHECK"] = "0"
    env["GFLOW_CLI_LEASE_WAIT_SECONDS"] = "15"
    env.pop("DBUS_SESSION_BUS_ADDRESS", None)

    gflow_root = Path.home() / ".local" / "share" / "gflow-cli"
    default_prof = None
    cfg_toml = gflow_root / "config.toml"
    if cfg_toml.exists():
        m = re.search(r'default_profile\s*=\s*"([^"]+)"', cfg_toml.read_text(encoding="utf-8", errors="ignore"))
        if m:
            default_prof = m.group(1).strip()

    cache = _load_gflow_cache()
    profiles: list[dict[str, Any]] = []
    ok_count = 0
    err_count = 0

    for acct in KNOWN_GOOGLE_ACCOUNTS:
        name = acct["name"]
        nm_low = name.lower()
        gflow_cli_prof = name
        prof_dir = gflow_root / f"profile_{gflow_cli_prof}"
        if not prof_dir.exists():
            profiles.append(
                {
                    "profile": name,
                    "cli_profile": name,
                    "email": acct["email"],
                    "is_default": name == default_prof,
                    "authenticated": False,
                    "credits": None,
                    "credits_cached": False,
                    "credits_synced_ist": None,
                    "subscription_credits": None,
                    "user_paygate_tier": None,
                    "service_tier": None,
                    "sku": None,
                    "status": "not_linked",
                    "error": f"Not yet added to gflow-cli. Run: gflow auth login --browser chrome --profile {name}",
                    "error_type": "NotConfigured",
                }
            )
            continue

        cmd = ["gflow-headless", "credits", "user", "--profile", gflow_cli_prof, "--json"]
        if refresh:
            cmd.append("--refresh")

        p_obj: dict[str, Any] | None = None
        err_msg: str | None = None
        err_type: str | None = None
        try:
            proc = subprocess.Popen(
                cmd,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                env=env,
                start_new_session=True,
            )
            try:
                out_s, err_s = proc.communicate(timeout=75 if refresh else 55)
            except subprocess.TimeoutExpired:
                try:
                    os.killpg(proc.pid, signal.SIGTERM)
                except ProcessLookupError:
                    pass
                proc.communicate(timeout=5)
                out_s, err_s = "", f"Timed out reading profile {name}"
                err_type = "TimeoutError"

            parsed = _parse_first_json_dict((out_s or "").strip())
            if parsed and parsed.get("status") == "ok":
                p_obj = parsed
            elif parsed and isinstance(parsed.get("error"), dict):
                e_dict = parsed["error"]
                err_msg = str(e_dict.get("title") or e_dict.get("detail") or "Flow error")
                err_type = str(e_dict.get("class") or "FlowAppError")
            elif parsed:
                p_obj = parsed
            else:
                err_msg = err_msg or (err_s or "").strip()[:200] or "Unable to read Flow balance"
                err_type = err_type or "Error"
        except Exception as exc:
            err_msg = str(exc)[:200]
            err_type = "Error"

        if p_obj and p_obj.get("authenticated") and p_obj.get("credits") is not None:
            ok_count += 1
            now_label = now_ist_iso()
            cache[nm_low] = {
                "credits": int(p_obj["credits"]),
                "email": p_obj.get("email") or acct["email"],
                "synced_at_ist": now_label,
            }
            profiles.append(
                {
                    "profile": name,
                    "cli_profile": gflow_cli_prof,
                    "email": p_obj.get("email") or acct["email"],
                    "is_default": bool(p_obj.get("is_default")) or (gflow_cli_prof == default_prof) or (name == default_prof),
                    "authenticated": True,
                    "credits": int(p_obj["credits"]),
                    "credits_cached": False,
                    "credits_synced_ist": now_label,
                    "subscription_credits": p_obj.get("subscription_credits"),
                    "user_paygate_tier": p_obj.get("user_paygate_tier"),
                    "service_tier": p_obj.get("service_tier"),
                    "sku": p_obj.get("sku"),
                    "status": "ok",
                    "error": None,
                    "error_type": None,
                }
            )
        else:
            err_count += 1
            cached_entry = cache.get(nm_low)
            profiles.append(
                {
                    "profile": name,
                    "cli_profile": gflow_cli_prof,
                    "email": acct["email"],
                    "is_default": (gflow_cli_prof == default_prof) or (name == default_prof),
                    "authenticated": False,
                    "credits": cached_entry.get("credits") if cached_entry else None,
                    "credits_cached": bool(cached_entry and cached_entry.get("credits") is not None),
                    "credits_synced_ist": cached_entry.get("synced_at_ist") if cached_entry else None,
                    "subscription_credits": None,
                    "user_paygate_tier": None,
                    "service_tier": None,
                    "sku": None,
                    "status": "reauth_needed" if err_type == "FlowAppError" else "error",
                    "error": err_msg or (p_obj.get("error") if p_obj else "Session needs refresh"),
                    "error_type": err_type or (p_obj.get("error_type") if p_obj else "FlowAppError"),
                }
            )

    _save_gflow_cache(cache)
    seen_emails: set[str] = set()
    total_credits = 0
    for p in profiles:
        if isinstance(p.get("credits"), (int, float)):
            em = str(p.get("email") or p.get("profile") or "").lower()
            if em not in seen_emails:
                seen_emails.add(em)
                total_credits += int(p["credits"])
    overall_status = "ok" if (ok_count > 0 and err_count == 0) else ("partial" if (ok_count > 0 or total_credits > 0) else "error")
    return {
        "status": overall_status,
        "total_credits": total_credits,
        "count": len(profiles),
        "profiles": profiles,
    }


def collect_suno_accounts(env: dict[str, str]) -> list[dict[str, Any]]:
    suno_targets = [
        ("@gurukuladesam", "gurukuladesam@gmail.com", env.get("SUNO_COOKIE_GURUKULADESAM", "")),
        ("@shishyan", "shishyan@gmail.com", env.get("SUNO_COOKIE_SHISHYAN", "")),
    ]
    results: list[dict[str, Any]] = []
    for handle, email, cookie in suno_targets:
        entry: dict[str, Any] = {
            "handle": handle,
            "email": email,
            "status": "cookie_not_configured",
            "credits_left": None,
            "plan": None,
            "note": "Set SUNO_COOKIE_* in .env or check via Suno Studio.",
        }
        if cookie.strip():
            try:
                r = requests.get(
                    "https://studio-api.prod.suno.com/api/billing/info/",
                    headers={"Cookie": cookie.strip(), "User-Agent": "Mozilla/5.0"},
                    timeout=10,
                )
                if r.ok:
                    d = r.json()
                    entry.update(
                        {
                            "status": "ok",
                            "credits_left": d.get("total_credits_left"),
                            "plan": (d.get("plan") or {}).get("name") or d.get("subscription_type"),
                            "monthly_limit": d.get("monthly_limit"),
                            "renews_on": d.get("renews_on"),
                            "note": "Live from Suno billing API",
                        }
                    )
                else:
                    entry["status"] = "auth_expired"
                    entry["note"] = f"Suno API HTTP {r.status_code}"
            except Exception as exc:
                entry["status"] = "error"
                entry["note"] = str(exc)[:120]
        results.append(entry)
    return results


def collect_flow_music(env: dict[str, str], gflow_data: dict[str, Any], elevenlabs_data: dict[str, Any]) -> dict[str, Any]:
    suno_lyrics_dir = GKD_REPO / "production" / "suno_lyrics"
    suno_meta_dir = GKD_REPO / "production" / "suno_meta"
    suno_lyrics_count = len(list(suno_lyrics_dir.glob("*.txt"))) if suno_lyrics_dir.exists() else 0
    suno_meta_count = len(list(suno_meta_dir.glob("*.json"))) if suno_meta_dir.exists() else 0

    stems_dir = Path("/home/shishyan/GoogleDrive_GuruKulaDesam/Assets/tamil-daily-life")
    stem_files = ["Intro.wav", "Interlude.wav", "Background.wav", "Outro.wav"]
    stems_status = {name: (stems_dir / name).exists() for name in stem_files}

    return {
        "google_flow_audio_pool": {
            "provider": "Google Flow (flow.google.com)",
            "shared_credits": gflow_data.get("total_credits", 0),
            "active_profiles": sum(1 for p in gflow_data.get("profiles", []) if p.get("authenticated")),
            "total_profiles": gflow_data.get("count", 0),
            "note": "Google Flow Music & Sound share the Flow account credit pool.",
        },
        "gflow_sound_fx": {
            "cli": "gflow audio generate",
            "provider": "ElevenLabs Sound Effects (uses ElevenLabs credits)",
            "elevenlabs_remaining_chars": elevenlabs_data.get("total_remaining_chars", 0),
        },
        "suno_accounts": collect_suno_accounts(env),
        "suno_catalog": {
            "lyrics_cached": suno_lyrics_count,
            "metadata_cached": suno_meta_count,
        },
        "studio_music_stems": {
            "all_present": all(stems_status.values()),
            "stems": stems_status,
        },
        "accounts_7": [
            {
                "account": a["name"],
                "email": a["email"],
                "plan": WORKSPACE_ACCOUNT_PLANS[a["name"]]["plan"],
                "monthly_flow_credits": WORKSPACE_ACCOUNT_PLANS[a["name"]]["monthly_credits"],
                "chrome_profile": CHROME_PROFILE_MAP.get(a["name"], ""),
                "live_flow_credits": next((p.get("credits") for p in gflow_data.get("profiles", []) if p.get("profile") == a["name"]), None),
                "gflow_status": next((p.get("status") for p in gflow_data.get("profiles", []) if p.get("profile") == a["name"]), "not_linked"),
            }
            for a in KNOWN_GOOGLE_ACCOUNTS
        ],
    }


def collect_colab_usage() -> dict[str, Any]:
    colab_bin = GKD_LOCAL / ".venv" / "bin" / "colab"
    accounts_dir = Path.home() / ".config" / "colab-cli" / "accounts"
    accounts: list[dict[str, Any]] = []
    active_sessions: list[dict[str, Any]] = []
    total_balance = 0.0
    total_usage_rate = 0.0
    total_active_assignments = 0
    total_max_slots = 0

    slot_caps = {
        "nagaraj957": 3,
        "sashanaga": 3,
        "shishyan": 3,
        "gurukuladesam": 3,
        "influenzian": 1,
        "karmicgenie": 1,
        "lotusnaga": 1,
    }

    for acct in KNOWN_GOOGLE_ACCOUNTS:
        nm = acct["name"]
        adc_file = accounts_dir / f"{nm}_adc.json"
        sess_cfg = accounts_dir / f"{nm}_sessions.json"
        cap = slot_caps.get(nm, 1)
        is_linked = colab_bin.exists() and adc_file.exists()
        acct_bal = None
        acct_rate = None
        acct_act = 0

        if is_linked:
            total_max_slots += cap
            env = os.environ.copy()
            env["GOOGLE_APPLICATION_CREDENTIALS"] = str(adc_file)
            try:
                u_proc = subprocess.run(
                    [str(colab_bin), "--auth", "adc", "--config", str(sess_cfg), "usage"],
                    env=env, capture_output=True, text=True, timeout=25,
                )
                u_out = (u_proc.stdout or "") + "\n" + (u_proc.stderr or "")
                m_bal = re.search(r"Current balance:\s*([\d.]+)", u_out)
                m_rate = re.search(r"Usage rate:\s*([\d.]+)/hr", u_out)
                m_act = re.search(r"Active assignments:\s*(\d+)", u_out)
                if m_bal:
                    acct_bal = float(m_bal.group(1))
                    total_balance += acct_bal
                if m_rate:
                    acct_rate = float(m_rate.group(1))
                    total_usage_rate += acct_rate
                if m_act:
                    acct_act = int(m_act.group(1))
                    total_active_assignments += acct_act
            except Exception:
                pass

            try:
                s_proc = subprocess.run(
                    [str(colab_bin), "--auth", "adc", "--config", str(sess_cfg), "sessions"],
                    env=env, capture_output=True, text=True, timeout=25,
                )
                s_out = (s_proc.stdout or "") + "\n" + (s_proc.stderr or "")
                for line in s_out.splitlines():
                    line = line.strip()
                    if line.startswith("[") and "Hardware:" in line:
                        m = re.match(r"\[([^\]]+)\]\s+(\S+)\s+\|\s+Hardware:\s*([^|]+)\|\s+Shape:\s*([^|]+)\|\s+Variant:\s*(\S+)", line)
                        if m:
                            active_sessions.append(
                                {
                                    "account": nm,
                                    "alias": f"{nm}:{m.group(1).strip()}",
                                    "endpoint": m.group(2).strip(),
                                    "hardware": m.group(3).strip(),
                                    "shape": m.group(4).strip(),
                                    "variant": m.group(5).strip(),
                                }
                            )
            except Exception:
                pass

        accounts.append(
            {
                "name": nm,
                "email": acct["email"],
                "role": acct["role"],
                "colab_configured": is_linked,
                "max_concurrent_slots": cap if is_linked else 0,
                "compute_units": round(acct_bal, 2) if acct_bal is not None else None,
                "usage_rate_per_hr": round(acct_rate, 2) if acct_rate is not None else None,
                "active_gpus": acct_act,
                "status": "active" if (is_linked and acct_act > 0) else ("ready" if is_linked else "not_linked_to_cli"),
            }
        )

    balance = round(total_balance, 2)
    usage_rate = round(total_usage_rate, 2)
    est_hours = round(balance / usage_rate, 1) if (balance and usage_rate > 0) else None
    return {
        "primary_account": f"7-Account Pool ({total_active_assignments}/{total_max_slots or 15} VMs active)",
        "max_concurrent_slots": total_max_slots or 15,
        "compute_units_balance": balance,
        "usage_rate_per_hr": usage_rate,
        "est_hours_remaining": est_hours,
        "active_assignments": total_active_assignments,
        "active_sessions": active_sessions,
        "accounts": accounts,
        "status": "active" if total_active_assignments > 0 else "idle",
    }


WORKSPACE_ACCOUNT_PLANS: dict[str, dict[str, Any]] = {
    "shishyan": {"plan": "Ultra", "plan_label": "Ultra (₹6,500)", "monthly_credits": 25000, "weekly_credit_budget": 6250, "veo_weekly_limit": 20, "antigravity_reset": "5h rolling", "price_inr": 6500},
    "nagaraj957": {"plan": "Ultra", "plan_label": "Ultra (₹6,500)", "monthly_credits": 25000, "weekly_credit_budget": 6250, "veo_weekly_limit": 20, "antigravity_reset": "5h rolling", "price_inr": 6500},
    "sashanaga": {"plan": "Ultra", "plan_label": "Ultra (₹6,500)", "monthly_credits": 25000, "weekly_credit_budget": 6250, "veo_weekly_limit": 20, "antigravity_reset": "5h rolling", "price_inr": 6500},
    "gurukuladesam": {"plan": "Pro", "plan_label": "Pro", "monthly_credits": 1000, "weekly_credit_budget": 250, "veo_weekly_limit": 20, "antigravity_reset": "5h rolling", "price_inr": 1950},
    "influenzian": {"plan": "Free", "plan_label": "Free", "monthly_credits": 100, "weekly_credit_budget": 25, "veo_weekly_limit": 5, "antigravity_reset": "Weekly (7d)", "price_inr": 0},
    "karmicgenie": {"plan": "Free", "plan_label": "Free", "monthly_credits": 100, "weekly_credit_budget": 25, "veo_weekly_limit": 5, "antigravity_reset": "Weekly (7d)", "price_inr": 0},
    "lotusnaga": {"plan": "Free", "plan_label": "Free", "monthly_credits": 100, "weekly_credit_budget": 25, "veo_weekly_limit": 5, "antigravity_reset": "Weekly (7d)", "price_inr": 0},
}


def infer_gemini_plan(account_name: str, profile: dict[str, Any] | None) -> dict[str, Any]:
    """Return canonical Google AI plan tier (Ultra ₹6,500 / Pro / Free) and Antigravity reset cadence."""
    canonical = WORKSPACE_ACCOUNT_PLANS.get(account_name.lower())
    if canonical:
        return dict(canonical)
    if profile:
        raw = " ".join(str(profile.get(k) or "") for k in ("user_paygate_tier", "service_tier", "sku")).upper()
        if "ULTRA" in raw:
            return {"plan": "Ultra", "plan_label": "Ultra (₹6,500)", "monthly_credits": 25000, "weekly_credit_budget": 6250, "veo_weekly_limit": 20, "antigravity_reset": "5h rolling", "price_inr": 6500}
        if "PRO" in raw or "PLUS" in raw or "ONE_AI" in raw:
            return {"plan": "Pro", "plan_label": "Pro", "monthly_credits": 1000, "weekly_credit_budget": 250, "veo_weekly_limit": 20, "antigravity_reset": "5h rolling", "price_inr": 1950}
    return {"plan": "Free", "plan_label": "Free", "monthly_credits": 100, "weekly_credit_budget": 25, "veo_weekly_limit": 5, "antigravity_reset": "Weekly (7d)", "price_inr": 0}


CHROME_PROFILE_MAP: dict[str, str] = {
    "nagaraj957": "Default",
    "shishyan": "Profile 2",
    "sashanaga": "Profile 3",
    "influenzian": "Profile 4",
    "karmicgenie": "Profile 5",
    "lotusnaga": "Profile 6",
    "gurukuladesam": "Profile 7",
}

MODEL_LABELS: dict[str, str] = {
    "BELUGA_THINKING_MED": "Nano3",
    "BELUGA": "Nano3",
    "GEM_PIX_2": "Nano-Pro",
    "NARWHAL": "Nano2",
    "veo_3_1_lite": "Veo-3.1-Lite",
    "omni_1_2_flash": "Omni-1.2-Flash",
}


def _fmt_utc_to_ist(ts_str: str | None) -> str | None:
    if not ts_str:
        return None
    try:
        clean = ts_str.replace("Z", "+00:00")
        parsed = dt.datetime.fromisoformat(clean)
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=dt.timezone.utc)
        return parsed.astimezone(IST).strftime("%Y-%m-%d %H:%M IST")
    except Exception:
        return None


def collect_gemini_weekly_telemetry() -> dict[str, Any]:
    """Collect rolling 7d/24h/5h gflow.db activity + Gemini Web Veo weekly usage & reset metadata."""
    import sqlite3

    now_ist = dt.datetime.now(IST)
    days_ahead = (7 - now_ist.weekday()) % 7 or 7
    next_reset = (now_ist + dt.timedelta(days=days_ahead)).replace(hour=0, minute=0, second=0, microsecond=0)
    weekly_reset_ist = next_reset.strftime("%Y-%m-%d %H:%M IST")
    weekly_reset_epoch_ms = int(next_reset.timestamp() * 1000)
    iso_yr, iso_wk, _ = now_ist.isocalendar()
    current_week_id = f"{iso_yr}-W{iso_wk:02d}"

    # Source A: Live gflow.db 7d / 24h / 5h stats + models_7d + daily_7d
    gflow_stats: dict[str, dict[str, Any]] = {}
    daily_map: dict[str, dict[str, int]] = {
        (now_ist.date() - dt.timedelta(days=offset)).isoformat(): {"images": 0, "videos": 0}
        for offset in range(6, -1, -1)
    }
    gflow_db = Path.home() / ".local" / "share" / "gflow-cli" / "gflow.db"
    if gflow_db.exists():
        try:
            con = sqlite3.connect(f"file:{gflow_db}?mode=ro", uri=True)
            for prof, kind, cnt, max_ts in con.execute(
                """
                SELECT profile_name, kind, COUNT(*), MAX(created_at)
                FROM assets
                WHERE created_at >= datetime('now', '-7 days')
                GROUP BY profile_name, kind
                """
            ).fetchall():
                key = "nagaraj957" if str(prof).lower() == "nagaraj97" else str(prof).lower()
                st = gflow_stats.setdefault(key, {"images_7d": 0, "videos_7d": 0, "ops_5h": 0, "ops_24h": 0, "ops_7d": 0, "succeeded_7d": 0, "failed_7d": 0, "models_7d": {}, "last_ts": None})
                if str(kind).lower() == "image":
                    st["images_7d"] += int(cnt or 0)
                elif str(kind).lower() == "video":
                    st["videos_7d"] += int(cnt or 0)
                if max_ts and (not st["last_ts"] or str(max_ts) > st["last_ts"]):
                    st["last_ts"] = str(max_ts)

            for prof, o5, o24, o7, s7, f7, max_op_ts in con.execute(
                """
                SELECT profile_name,
                       SUM(CASE WHEN started_at >= datetime('now', '-5 hours') THEN 1 ELSE 0 END),
                       SUM(CASE WHEN started_at >= datetime('now', '-24 hours') THEN 1 ELSE 0 END),
                       COUNT(*),
                       SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END),
                       SUM(CASE WHEN status != 'succeeded' THEN 1 ELSE 0 END),
                       MAX(started_at)
                FROM operations
                WHERE started_at >= datetime('now', '-7 days')
                GROUP BY profile_name
                """
            ).fetchall():
                key = "nagaraj957" if str(prof).lower() == "nagaraj97" else str(prof).lower()
                st = gflow_stats.setdefault(key, {"images_7d": 0, "videos_7d": 0, "ops_5h": 0, "ops_24h": 0, "ops_7d": 0, "succeeded_7d": 0, "failed_7d": 0, "models_7d": {}, "last_ts": None})
                st["ops_5h"] += int(o5 or 0)
                st["ops_24h"] += int(o24 or 0)
                st["ops_7d"] += int(o7 or 0)
                st["succeeded_7d"] += int(s7 or 0)
                st["failed_7d"] += int(f7 or 0)
                if max_op_ts and (not st["last_ts"] or str(max_op_ts) > st["last_ts"]):
                    st["last_ts"] = str(max_op_ts)

            # Image models from succeeded operations
            for prof, mdl, cnt in con.execute(
                """
                SELECT profile_name, COALESCE(model, 'unknown'), COUNT(*)
                FROM operations
                WHERE command LIKE 'image%' AND command != 'image upload' AND status = 'succeeded'
                  AND started_at >= datetime('now', '-7 days')
                GROUP BY profile_name, model
                """
            ).fetchall():
                key = "nagaraj957" if str(prof).lower() == "nagaraj97" else str(prof).lower()
                st = gflow_stats.setdefault(key, {"images_7d": 0, "videos_7d": 0, "ops_5h": 0, "ops_24h": 0, "ops_7d": 0, "succeeded_7d": 0, "failed_7d": 0, "models_7d": {}, "last_ts": None})
                label = MODEL_LABELS.get(str(mdl), str(mdl))
                st["models_7d"][label] = st["models_7d"].get(label, 0) + int(cnt or 0)

            # Video models from assets
            for prof, mdl, cnt in con.execute(
                """
                SELECT profile_name, COALESCE(model, 'unknown'), COUNT(*)
                FROM assets
                WHERE kind = 'video' AND created_at >= datetime('now', '-7 days')
                GROUP BY profile_name, model
                """
            ).fetchall():
                key = "nagaraj957" if str(prof).lower() == "nagaraj97" else str(prof).lower()
                st = gflow_stats.setdefault(key, {"images_7d": 0, "videos_7d": 0, "ops_5h": 0, "ops_24h": 0, "ops_7d": 0, "succeeded_7d": 0, "failed_7d": 0, "models_7d": {}, "last_ts": None})
                label = MODEL_LABELS.get(str(mdl), str(mdl))
                st["models_7d"][label] = st["models_7d"].get(label, 0) + int(cnt or 0)

            # 7-day daily generation volume (bucketed in IST date)
            for created_str, kind in con.execute(
                """
                SELECT created_at, kind
                FROM assets
                WHERE created_at >= datetime('now', '-7 days')
                """
            ).fetchall():
                try:
                    clean = str(created_str).replace("Z", "+00:00")
                    parsed = dt.datetime.fromisoformat(clean)
                    if parsed.tzinfo is None:
                        parsed = parsed.replace(tzinfo=dt.timezone.utc)
                    day_key = parsed.astimezone(IST).date().isoformat()
                    if day_key in daily_map:
                        if str(kind).lower() == "image":
                            daily_map[day_key]["images"] += 1
                        elif str(kind).lower() == "video":
                            daily_map[day_key]["videos"] += 1
                except Exception:
                    pass
            con.close()
        except Exception:
            pass

    daily_7d = [{"date": d, "images": daily_map[d]["images"], "videos": daily_map[d]["videos"]} for d in sorted(daily_map.keys())]

    # Source B: Gemini Web Veo weekly usage ledger + scratch logs + batch_status.json + user overrides
    email_to_name = {a["email"].lower(): a["name"].lower() for a in KNOWN_GOOGLE_ACCOUNTS}
    ledger_path = Path.home() / ".gemini" / "gemini_weekly_ledger.json"
    ledger: dict[str, Any] = {"week_id": current_week_id, "accounts": {}}
    if ledger_path.exists():
        try:
            loaded = json.loads(ledger_path.read_text(encoding="utf-8"))
            if loaded.get("week_id") == current_week_id and isinstance(loaded.get("accounts"), dict):
                ledger = loaded
        except Exception:
            pass

    acct_ledger: dict[str, dict[str, Any]] = ledger.setdefault("accounts", {})
    cutoff_epoch = (now_ist - dt.timedelta(days=7)).timestamp()
    scanned_counts: dict[str, set[str]] = {}
    scanned_status: dict[str, str] = {}

    brain_dir = Path.home() / ".gemini" / "antigravity" / "brain"
    ok_re = re.compile(r"Scene\s+(\d+)\s+\(([^)\s]+@[^)\s]+)\)\s+->\s+OK\b", re.I)
    fail2_re = re.compile(r"Scene\s+\d+\s+failed twice on\s+([^\s;]+@[^\s;]+)", re.I)
    cap_re = re.compile(r"Generation Capacity Exceeded.*?([A-Za-z0-9_.+-]+@[A-Za-z0-9.-]+)", re.I)
    rot_re = re.compile(r"Rotating away from\s+([^\s(]+@[^\s(]+)\s+\(([^)]+)\)", re.I)

    if brain_dir.exists():
        for log_p in sorted(brain_dir.glob("*/scratch/*gemini*.log")):
            try:
                if log_p.stat().st_mtime < cutoff_epoch:
                    continue
                txt = log_p.read_text(encoding="utf-8", errors="ignore")
                for line in txt.splitlines():
                    m_ok = ok_re.search(line)
                    if m_ok:
                        sc_num, em = m_ok.group(1), m_ok.group(2).lower()
                        nm = email_to_name.get(em)
                        if nm:
                            scanned_counts.setdefault(nm, set()).add(f"{log_p.parent.parent.name}:{sc_num}")
                            scanned_status[nm] = "ready"
                        continue
                    m_f = fail2_re.search(line) or cap_re.search(line)
                    if m_f:
                        nm = email_to_name.get(m_f.group(1).lower())
                        if nm:
                            scanned_status[nm] = "limit_reached"
                        continue
                    m_r = rot_re.search(line)
                    if m_r:
                        nm = email_to_name.get(m_r.group(1).lower())
                        reason = m_r.group(2).upper()
                        if nm:
                            if "NO_CREATE_VIDEO" in reason:
                                scanned_status[nm] = "tool_unavailable"
                            elif "SIGNED_OUT" in reason:
                                scanned_status[nm] = "signed_out"
            except Exception:
                pass

    batch_status_path = Path("/tmp/ad_silent_98/batch_status.json")
    if batch_status_path.exists():
        try:
            if batch_status_path.stat().st_mtime >= cutoff_epoch:
                bs = json.loads(batch_status_path.read_text(encoding="utf-8"))
                for em, note in (bs.get("profiles") or {}).items():
                    nm = email_to_name.get(str(em).lower())
                    if not nm:
                        continue
                    nl = str(note).lower()
                    if "failed twice" in nl or "capacity" in nl or "limit" in nl:
                        scanned_status[nm] = "limit_reached"
                    elif "no_create_video" in nl:
                        scanned_status[nm] = "tool_unavailable"
                    elif "signed_out" in nl:
                        scanned_status[nm] = "signed_out"
                    elif "active" in nl:
                        scanned_status[nm] = "ready"
        except Exception:
            pass

    for acct in KNOWN_GOOGLE_ACCOUNTS:
        nm = acct["name"].lower()
        prev = acct_ledger.get(nm) or {}
        prev_used = int(prev.get("veo_weekly_used") or 0)
        scan_u = len(scanned_counts.get(nm, set()))
        used_val = max(prev_used, scan_u)
        st_val = scanned_status.get(nm) or prev.get("veo_status") or "idle"
        acct_ledger[nm] = {"veo_weekly_used": used_val, "veo_status": st_val}

    try:
        ledger_path.parent.mkdir(parents=True, exist_ok=True)
        ledger_path.write_text(json.dumps(ledger, indent=2), encoding="utf-8")
    except Exception:
        pass

    agy_usage_map: dict[str, Any] = {}
    agy_usage_path = Path.home() / ".gemini" / "antigravity_usage.json"
    # Auto-probe running Antigravity Language Server so weekly & 5h percentages stay live without manual entry
    try:
        from ai_quota_guardian import probe_live_antigravity_quota, snapshot_active_agy_profile, update_agy_usage_ledger

        live_agy = probe_live_antigravity_quota()
        if live_agy:
            update_agy_usage_ledger(live_agy)
            snapshot_active_agy_profile(live_quota=live_agy)
    except Exception:
        pass
    if agy_usage_path.exists():
        try:
            agy_usage_map = json.loads(agy_usage_path.read_text(encoding="utf-8"))
        except Exception:
            agy_usage_map = {}

    return {
        "current_week_id": current_week_id,
        "weekly_reset_ist": weekly_reset_ist,
        "weekly_reset_epoch_ms": weekly_reset_epoch_ms,
        "gflow_stats": gflow_stats,
        "daily_7d": daily_7d,
        "veo_ledger": acct_ledger,
        "agy_usage": agy_usage_map,
    }


def collect_gemini_usage(
    env: dict[str, str],
    cloud_projects: list[dict[str, Any]],
    gflow_data: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Collect Gemini API key health, latency, model catalog, limits, and optional Cloud Monitoring metrics."""
    import time

    key_candidates = [
        ("Primary (GEMINI_API_KEY)", "GEMINI_API_KEY", env.get("GEMINI_API_KEY", "").strip()),
        ("Fallback (GEMINI_API_KEY_FALLBACK)", "GEMINI_API_KEY_FALLBACK", env.get("GEMINI_API_KEY_FALLBACK", "").strip()),
        ("Google API (GOOGLE_API_KEY)", "GOOGLE_API_KEY", env.get("GOOGLE_API_KEY", "").strip()),
    ]
    seen: set[str] = set()
    keys_report: list[dict[str, Any]] = []
    catalog_models: list[dict[str, Any]] = []
    category_counts: dict[str, int] = {
        "gemini_2_5": 0,
        "gemini_2_0": 0,
        "imagen_veo": 0,
        "embeddings": 0,
        "other": 0,
    }
    primary_status = "unconfigured"
    primary_http = None
    primary_tail = None
    primary_latency_ms = None

    for label, env_var, key in key_candidates:
        if not key or key in seen:
            continue
        seen.add(key)
        tail = f"...{key[-4:]}" if len(key) >= 4 else "****"
        entry: dict[str, Any] = {
            "label": label,
            "env_var": env_var,
            "key_tail": tail,
            "status": "unknown",
            "http_status": None,
            "latency_ms": None,
            "models_count": 0,
        }
        t0 = time.perf_counter()
        try:
            r = requests.get(
                f"https://generativelanguage.googleapis.com/v1beta/models?pageSize=100&key={key}",
                timeout=12,
            )
            latency_ms = round((time.perf_counter() - t0) * 1000)
            entry["http_status"] = r.status_code
            entry["latency_ms"] = latency_ms
            if r.ok:
                entry["status"] = "ok"
                models_raw = r.json().get("models", [])
                entry["models_count"] = len(models_raw)
                if not catalog_models:
                    for m in models_raw:
                        name = str(m.get("name", "")).replace("models/", "")
                        low = name.lower()
                        if "gemini-2.5" in low:
                            cat = "gemini_2_5"
                        elif "gemini-2.0" in low:
                            cat = "gemini_2_0"
                        elif "imagen" in low or "veo" in low:
                            cat = "imagen_veo"
                        elif "embed" in low:
                            cat = "embeddings"
                        else:
                            cat = "other"
                        category_counts[cat] += 1
                        catalog_models.append(
                            {
                                "name": name,
                                "display_name": m.get("displayName") or name,
                                "category": cat,
                                "input_token_limit": m.get("inputTokenLimit"),
                                "output_token_limit": m.get("outputTokenLimit"),
                                "methods": m.get("supportedGenerationMethods") or [],
                            }
                        )
            else:
                entry["status"] = "error"
                entry["error"] = f"HTTP {r.status_code}"
        except Exception as exc:
            entry["status"] = "error"
            entry["latency_ms"] = round((time.perf_counter() - t0) * 1000)
            entry["error"] = str(exc)[:150]

        if primary_tail is None:
            primary_status = entry["status"]
            primary_http = entry["http_status"]
            primary_tail = tail
            primary_latency_ms = entry["latency_ms"]
        keys_report.append(entry)

    # Pick flagship models for the dashboard table
    flagship_order = [
        "gemini-2.5-pro",
        "gemini-2.5-flash",
        "gemini-2.5-flash-lite",
        "gemini-2.0-flash",
        "gemini-2.0-flash-lite",
        "text-embedding-004",
    ]
    by_name = {m["name"]: m for m in catalog_models}
    flagship_models: list[dict[str, Any]] = []
    for fname in flagship_order:
        if fname in by_name:
            flagship_models.append(by_name[fname])
        else:
            # match prefix if preview/dated variant exists
            matched = next((m for m in catalog_models if m["name"].startswith(fname)), None)
            if matched and matched not in flagship_models:
                flagship_models.append(matched)
    if not flagship_models and catalog_models:
        flagship_models = catalog_models[:6]

    # Optional Cloud Monitoring 7-day request count for generativelanguage.googleapis.com
    daily_requests: list[dict[str, Any]] = []
    requests_24h = None
    errors_24h = None
    monitoring_source = "ai_studio_console"
    gcp_project = env.get("GCP_PROJECT_ID") or env.get("GOOGLE_CLOUD_PROJECT") or (
        cloud_projects[0]["project_id"] if cloud_projects else None
    )
    if gcp_project:
        try:
            tok_proc = subprocess.run(
                ["gcloud", "auth", "application-default", "print-access-token"],
                capture_output=True,
                text=True,
                timeout=8,
            )
            access_token = tok_proc.stdout.strip() if tok_proc.returncode == 0 else ""
            if access_token:
                now_utc = dt.datetime.now(dt.timezone.utc)
                start_utc = now_utc - dt.timedelta(days=7)
                m_url = f"https://monitoring.googleapis.com/v3/projects/{gcp_project}/timeSeries"
                params = {
                    "filter": 'metric.type="serviceruntime.googleapis.com/api/request_count" AND resource.labels.service="generativelanguage.googleapis.com"',
                    "interval.startTime": start_utc.strftime("%Y-%m-%dT%H:%M:%SZ"),
                    "interval.endTime": now_utc.strftime("%Y-%m-%dT%H:%M:%SZ"),
                    "aggregation.alignmentPeriod": "86400s",
                    "aggregation.perSeriesAligner": "ALIGN_SUM",
                    "aggregation.crossSeriesReducer": "REDUCE_SUM",
                    "aggregation.groupByFields": "metric.labels.response_code_class",
                }
                mr = requests.get(
                    m_url,
                    headers={"Authorization": f"Bearer {access_token}"},
                    params=params,
                    timeout=12,
                )
                if mr.ok:
                    ts_list = mr.json().get("timeSeries", [])
                    day_buckets: dict[str, dict[str, int]] = {}
                    for ts in ts_list:
                        code_cls = (ts.get("metric", {}).get("labels") or {}).get("response_code_class", "2xx")
                        for pt in ts.get("points", []):
                            day_str = str(pt.get("interval", {}).get("endTime", ""))[:10]
                            val = int(pt.get("value", {}).get("int64Value") or 0)
                            if not day_str:
                                continue
                            b = day_buckets.setdefault(day_str, {"requests": 0, "errors": 0})
                            b["requests"] += val
                            if code_cls not in ("2xx", "3xx"):
                                b["errors"] += val
                    if day_buckets:
                        monitoring_source = "cloud_monitoring"
                        for d_str in sorted(day_buckets.keys()):
                            daily_requests.append(
                                {
                                    "date": d_str,
                                    "requests": day_buckets[d_str]["requests"],
                                    "errors": day_buckets[d_str]["errors"],
                                }
                            )
                        requests_24h = daily_requests[-1]["requests"]
                        errors_24h = daily_requests[-1]["errors"]
        except Exception:
            pass

    # Build Workspace Google Accounts Gemini Credits (Ultra / Pro / Free) + Weekly Limit Telemetry
    weekly_tel = collect_gemini_weekly_telemetry()
    gflow_by_name = {
        str(p.get("profile", "")).lower(): p
        for p in ((gflow_data or {}).get("profiles") or [])
    }
    workspace_accounts: list[dict[str, Any]] = []
    tot_img_7d = 0
    tot_vid_7d = 0
    tot_ops_7d = 0
    tot_ops_24h = 0
    tot_ops_5h = 0
    tot_veo_used = 0
    tot_veo_limit = 0
    veo_ready = 0
    veo_exhausted = 0

    for acct in KNOWN_GOOGLE_ACCOUNTS:
        nm_low = acct["name"].lower()
        gf_prof = gflow_by_name.get(nm_low)
        pinfo = infer_gemini_plan(acct["name"], gf_prof)
        plan = pinfo["plan"]
        monthly_allowance = pinfo["monthly_credits"]
        authenticated = bool(gf_prof and gf_prof.get("authenticated"))
        credits_rem = gf_prof.get("credits") if gf_prof else None
        credits_cached = bool(gf_prof and gf_prof.get("credits_cached"))
        credits_synced_ist = gf_prof.get("credits_synced_ist") if gf_prof else None
        used_credits = (
            max(0, monthly_allowance - int(credits_rem))
            if isinstance(credits_rem, (int, float))
            else None
        )
        used_pct = (
            round((used_credits / monthly_allowance) * 100, 1)
            if (used_credits is not None and monthly_allowance > 0)
            else None
        )

        gf_st = weekly_tel["gflow_stats"].get(nm_low) or {}
        veo_st = weekly_tel["veo_ledger"].get(nm_low) or {}
        agy_ov = weekly_tel["agy_usage"].get(acct["name"]) or weekly_tel["agy_usage"].get(nm_low) or {}

        veo_used = int(agy_ov["veo_weekly_used"]) if agy_ov.get("veo_weekly_used") is not None else int(veo_st.get("veo_weekly_used") or 0)
        veo_limit = int(agy_ov["veo_weekly_limit"]) if agy_ov.get("veo_weekly_limit") is not None else int(pinfo["veo_weekly_limit"])
        veo_rem = max(0, veo_limit - veo_used)
        veo_pct = round((veo_used / veo_limit) * 100, 1) if veo_limit > 0 else 0.0
        veo_status = str(veo_st.get("veo_status") or "idle")
        if veo_limit > 0 and veo_used >= veo_limit and veo_status in ("idle", "ready"):
            veo_status = "limit_reached"

        img_7d = int(gf_st.get("images_7d") or 0)
        vid_7d = int(gf_st.get("videos_7d") or 0)
        ops_7d = int(gf_st.get("ops_7d") or 0)
        ops_24h = int(gf_st.get("ops_24h") or 0)
        ops_5h = int(gf_st.get("ops_5h") or 0)
        tot_img_7d += img_7d
        tot_vid_7d += vid_7d
        tot_ops_7d += ops_7d
        tot_ops_24h += ops_24h
        tot_ops_5h += ops_5h
        tot_veo_used += veo_used
        tot_veo_limit += veo_limit
        if veo_status == "limit_reached":
            veo_exhausted += 1
        elif veo_status == "ready" or (veo_status == "idle" and authenticated):
            veo_ready += 1

        weekly_obj = {
            "week_id": weekly_tel["current_week_id"],
            "weekly_credit_budget": pinfo["weekly_credit_budget"],
            "gflow_images_7d": img_7d,
            "gflow_videos_7d": vid_7d,
            "gflow_ops_7d": ops_7d,
            "gflow_ops_24h": ops_24h,
            "gflow_ops_5h": ops_5h,
            "gflow_succeeded_7d": int(gf_st.get("succeeded_7d") or 0),
            "gflow_failed_7d": int(gf_st.get("failed_7d") or 0),
            "models_7d": gf_st.get("models_7d") or {},
            "chrome_profile_dir": CHROME_PROFILE_MAP.get(nm_low),
            "last_active_ist": _fmt_utc_to_ist(gf_st.get("last_ts")),
            "veo_weekly_used": veo_used,
            "veo_weekly_limit": veo_limit,
            "veo_weekly_remaining": veo_rem,
            "veo_weekly_pct": veo_pct,
            "veo_status": veo_status,
            "agy_weekly_pct_left": agy_ov.get("agy_weekly_pct_left"),
            "agy_5h_pct_left": agy_ov.get("agy_5h_pct_left"),
            "agy_weekly_reset_ms": agy_ov.get("agy_weekly_reset_ms"),
            "agy_synced_at_ist": agy_ov.get("synced_at_ist"),
            "agy_5h_reset_ms": agy_ov.get("agy_5h_reset_ms"),
            "weekly_reset_ist": weekly_tel["weekly_reset_ist"],
            "weekly_reset_epoch_ms": weekly_tel["weekly_reset_epoch_ms"],
        }

        workspace_accounts.append(
            {
                "name": acct["name"],
                "email": acct["email"],
                "role": acct["role"],
                "plan": plan,
                "plan_label": pinfo["plan_label"],
                "price_inr": pinfo["price_inr"],
                "antigravity_reset": pinfo["antigravity_reset"],
                "chrome_profile_dir": CHROME_PROFILE_MAP.get(nm_low),
                "monthly_credits": monthly_allowance,
                "remaining_credits": credits_rem,
                "credits_cached": credits_cached,
                "credits_synced_ist": credits_synced_ist,
                "used_credits": used_credits,
                "used_pct": used_pct,
                "authenticated": authenticated,
                "status": "ok" if authenticated else (gf_prof.get("status") if gf_prof else "not_linked"),
                "sku": gf_prof.get("sku") if gf_prof else None,
                "weekly": weekly_obj,
            }
        )

    return {
        "status": primary_status,
        "http_status": primary_http,
        "key_tail": primary_tail,
        "latency_ms": primary_latency_ms,
        "weekly_reset_ist": weekly_tel["weekly_reset_ist"],
        "weekly_reset_epoch_ms": weekly_tel["weekly_reset_epoch_ms"],
        "weekly_summary": {
            "week_id": weekly_tel["current_week_id"],
            "total_gflow_images_7d": tot_img_7d,
            "total_gflow_videos_7d": tot_vid_7d,
            "total_gflow_ops_7d": tot_ops_7d,
            "total_gflow_ops_24h": tot_ops_24h,
            "total_gflow_ops_5h": tot_ops_5h,
            "total_veo_weekly_used": tot_veo_used,
            "total_veo_weekly_limit": tot_veo_limit,
            "veo_accounts_ready": veo_ready,
            "veo_accounts_exhausted": veo_exhausted,
            "daily_7d": weekly_tel["daily_7d"],
        },
        "workspace_accounts": workspace_accounts,
        "keys": keys_report,
        "total_models": len(catalog_models),
        "category_counts": category_counts,
        "flagship_models": flagship_models,
        "monitoring_source": monitoring_source,
        "gcp_project": gcp_project,
        "requests_24h": requests_24h,
        "errors_24h": errors_24h,
        "daily_requests": daily_requests,
        "links": {
            "ai_studio_usage": "https://aistudio.google.com/app/usage",
            "ai_studio_keys": "https://aistudio.google.com/app/apikey",
            "cloud_metrics": (
                f"https://console.cloud.google.com/apis/api/generativelanguage.googleapis.com/metrics?project={gcp_project}"
                if gcp_project
                else "https://console.cloud.google.com/apis/api/generativelanguage.googleapis.com/metrics"
            ),
            "cloud_quotas": (
                f"https://console.cloud.google.com/apis/api/generativelanguage.googleapis.com/quotas?project={gcp_project}"
                if gcp_project
                else "https://console.cloud.google.com/apis/api/generativelanguage.googleapis.com/quotas"
            ),
        },
    }


def collect_youtube_and_google(
    env: dict[str, str],
    probe_youtube: bool = False,
    gflow_data: dict[str, Any] | None = None,
) -> dict[str, Any]:
    creds_dir = GKD_REPO / "data" / "credentials"
    projects_dir = creds_dir / "projects"

    exhausted_map: dict[str, Any] = {}
    for ex_file in sorted(creds_dir.glob("quota_exhausted*.json")):
        try:
            data = json.loads(ex_file.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                exhausted_map.update(data)
        except Exception:
            pass

    projects: list[dict[str, Any]] = []
    seen_pids: set[str] = set()
    if projects_dir.exists():
        for f in sorted(projects_dir.glob("client_secret_*.json")):
            m = re.search(r"(\d{10,})", f.name)
            pid = m.group(1) if m else f.stem
            if pid in seen_pids:
                continue
            seen_pids.add(pid)
            client_id = None
            try:
                raw_sec = json.loads(f.read_text(encoding="utf-8"))
                inner = raw_sec.get("installed") or raw_sec.get("web") or {}
                client_id = inner.get("client_id")
            except Exception:
                pass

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
                    "client_type": "web" if "_web" in f.name else "installed",
                    "client_id_prefix": (client_id[:22] + "…") if client_id else None,
                    "daily_quota_units": 10000,
                    "is_exhausted": is_exhausted,
                    "exhausted_at": exhausted_at_str,
                    "next_reset_ist": next_youtube_quota_reset_ist(),
                    "status": "exhausted" if is_exhausted else "available",
                    "console_url": f"https://console.cloud.google.com/apis/api/youtube.googleapis.com/quotas?project={pid}",
                }
            )

    tokens: list[dict[str, Any]] = []
    working_creds = None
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
                            if working_creds is None:
                                working_creds = creds
                            snip = items[0].get("snippet", {})
                            stats = items[0].get("statistics", {})
                            entry["channel_id"] = items[0].get("id")
                            entry["channel_title"] = snip.get("title")
                            entry["subscribers"] = int(stats.get("subscriberCount") or 0)
                            entry["total_views"] = int(stats.get("viewCount") or 0)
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

    # Fetch live stats for ALL 7 canonical channels in 1 API call using working_creds
    channels_summary: list[dict[str, Any]] = []
    channel_map: dict[str, dict[str, Any]] = {}
    if probe_youtube and working_creds is not None:
        try:
            from googleapiclient.discovery import build

            yt = build("youtube", "v3", credentials=working_creds)
            ids = ",".join(c["id"] for c in CANONICAL_CHANNELS)
            resp = yt.channels().list(part="snippet,statistics", id=ids).execute()
            for item in resp.get("items", []):
                snip = item.get("snippet", {})
                stats = item.get("statistics", {})
                channel_map[item["id"]] = {
                    "title": snip.get("title"),
                    "custom_url": snip.get("customUrl"),
                    "subscribers": int(stats.get("subscriberCount") or 0),
                    "total_views": int(stats.get("viewCount") or 0),
                    "video_count": int(stats.get("videoCount") or 0),
                }
        except Exception:
            pass

    for c in CANONICAL_CHANNELS:
        live = channel_map.get(c["id"], {})
        channels_summary.append(
            {
                "channel_id": c["id"],
                "handle": live.get("custom_url") or c["handle"],
                "title": live.get("title") or c["handle"],
                "account": c["account"],
                "subscribers": live.get("subscribers"),
                "total_views": live.get("total_views"),
                "video_count": live.get("video_count"),
                "studio_url": f"https://studio.youtube.com/channel/{c['id']}",
            }
        )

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

    gemini_info = collect_gemini_usage(env, projects, gflow_data=gflow_data)

    return {
        "cloud_projects": projects,
        "youtube_channels": channels_summary,
        "youtube_tokens": tokens,
        "google_drive": drive_info,
        "google_colab": collect_colab_usage(),
        "gemini_api": gemini_info,
    }


def collect_agent_routing(
    elevenlabs: dict[str, Any],
    gflow: dict[str, Any],
    google: dict[str, Any],
) -> dict[str, Any]:
    """Read/update ~/.gemini/agent_routing.json and build 6-stage autonomy readiness summary."""
    routing_path = Path.home() / ".gemini" / "agent_routing.json"
    saved: dict[str, Any] = {}
    if routing_path.exists():
        try:
            saved = json.loads(routing_path.read_text(encoding="utf-8"))
        except Exception:
            saved = {}

    gf_profiles = gflow.get("profiles") or []
    auth_profiles = [p for p in gf_profiles if p.get("authenticated")]
    cur_default = next((p.get("profile") for p in gf_profiles if p.get("is_default")), None)
    best_visual = max(auth_profiles, key=lambda p: int(p.get("credits") or 0), default={}).get("profile") or cur_default or "sashanaga"

    ws_accts = (google.get("gemini_api") or {}).get("workspace_accounts") or []
    ready_web_accts = [
        a["name"]
        for a in ws_accts
        if (a.get("weekly") or {}).get("veo_status") not in ("limit_reached", "signed_out", "tool_unavailable")
        and int((a.get("weekly") or {}).get("veo_weekly_remaining") or 0) > 0
    ]
    rec_web_video = ready_web_accts[0] if ready_web_accts else "gurukuladesam"

    projects = google.get("cloud_projects") or []
    avail_projects = [p["project_id"] for p in projects if not p.get("is_exhausted")]
    rec_yt_proj = avail_projects[0] if avail_projects else (projects[0]["project_id"] if projects else None)

    routing: dict[str, Any] = {
        "auto_failover": bool(saved.get("auto_failover", True)),
        "visual_cli_profile": cur_default or saved.get("visual_cli_profile") or best_visual,
        "web_video_primary": saved.get("web_video_primary") or rec_web_video,
        "web_video_priority": saved.get("web_video_priority") or ["gurukuladesam", "shishyan", "sashanaga", "nagaraj957"],
        "flowmusic_account": saved.get("flowmusic_account") or "gurukuladesam",
        "voice_slot": saved.get("voice_slot") or "auto",
        "youtube_gcp_project": saved.get("youtube_gcp_project") or rec_yt_proj,
        "last_auto_heal": saved.get("last_auto_heal"),
        "recommended_visual_cli": best_visual,
        "recommended_web_video": rec_web_video,
    }

    if not routing_path.exists():
        try:
            routing_path.parent.mkdir(parents=True, exist_ok=True)
            routing_path.write_text(json.dumps(routing, indent=2) + "\n", encoding="utf-8")
        except Exception:
            pass

    colab = google.get("google_colab") or {}
    el_rem = int(elevenlabs.get("total_remaining_chars") or 0)
    vis_prof = next((p for p in gf_profiles if p.get("profile") == routing["visual_cli_profile"]), None)
    vis_credits = int((vis_prof or {}).get("credits") or 0)
    web_acct_obj = next((a for a in ws_accts if a.get("name") == routing["web_video_primary"]), None)
    web_st = ((web_acct_obj or {}).get("weekly") or {}).get("veo_status") or "idle"

    autonomy_stages = [
        {
            "stage": "AI Reasoning & Quotas",
            "active_account": f"{len(auth_profiles)}/{len(ws_accts)} linked",
            "status": "ready" if (google.get("gemini_api") or {}).get("status") == "ok" else "degraded",
            "detail": f"API {(google.get('gemini_api') or {}).get('status', 'unknown')} · {len(ready_web_accts)} web video ready",
        },
        {
            "stage": "Visual & Video Studio",
            "active_account": routing["visual_cli_profile"],
            "status": "ready" if (vis_prof and vis_prof.get("authenticated") and vis_credits > 0) else ("degraded" if best_visual else "blocked"),
            "detail": f"CLI: {vis_credits} cr · Web Video #1: {routing['web_video_primary']} ({web_st})",
        },
        {
            "stage": "Voice Synthesis",
            "active_account": routing["voice_slot"],
            "status": "ready" if el_rem > 5000 else ("degraded" if el_rem > 0 else "blocked"),
            "detail": f"{el_rem:,} chars remaining across pool",
        },
        {
            "stage": "GPU Render Compute",
            "active_account": colab.get("primary_account") or "shishyan@gmail.com",
            "status": "ready" if (colab.get("compute_units_balance") or 0) > 5 else "degraded",
            "detail": f"{colab.get('compute_units_balance', '—')} CU · {colab.get('active_assignments', 0)} active GPUs",
        },
        {
            "stage": "Channel Publishing",
            "active_account": routing["youtube_gcp_project"] or "none",
            "status": "ready" if avail_projects else "blocked",
            "detail": f"{len(avail_projects)}/{len(projects)} GCP quota projects ready",
        },
    ]
    routing["autonomy_stages"] = autonomy_stages
    return routing


def collect_all(refresh_gflow: bool = False, probe_youtube: bool = False) -> dict[str, Any]:
    env = load_env_files()
    elevenlabs = collect_elevenlabs(env)
    gflow = collect_gflow(refresh=refresh_gflow)
    flow_music = collect_flow_music(env, gflow, elevenlabs)
    google = collect_youtube_and_google(env, probe_youtube=probe_youtube, gflow_data=gflow)
    agent_routing = collect_agent_routing(elevenlabs, gflow, google)

    return {
        "schema_version": 2,
        "generated_at_ist": now_ist_iso(),
        "generated_at_utc": now_utc_iso(),
        "agent_routing": agent_routing,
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

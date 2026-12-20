#!/usr/bin/env python3
"""
scripts/ai_quota_guardian.py

Proactive Zero-Interruption Multi-Account Quota Guardian & Profile Switcher.

Covers BOTH:
  1. Antigravity Desktop App & CLI AI Reasoning Quota (5-hour & weekly Gemini 4 buckets):
     - Polls the live local Antigravity Language Server (`GetUserStatus` + `RetrieveUserQuotaSummary`).
     - Updates `~/.gemini/antigravity_usage.json` automatically so the dashboard always displays
       real live `agy_5h_pct_left`, `agy_weekly_pct_left`, and reset countdowns (zero manual typing).
     - Auto-Snapshots the active signed-in Antigravity OAuth session (`~/.gemini/jetski-standalone-oauth-token`
       + `~/.config/antigravity/credential-user-scope`) into a local `0700` Profile Vault
       (`~/.gemini/antigravity_profiles/<account>/`) whenever you sign in to any of your 4+ accounts!
     - When the active Antigravity account drops to `<= 5%` remaining (`--agy-min-pct 5.0`),
       automatically switches to the next vaulted account whose 5h/weekly quota is healthy (or whose
       cooldown reset has already passed), waiting cleanly for any active turn (`*.db-wal` idle >= 45s)
       unless `--force` is passed so an active agent response is NEVER interrupted mid-stream!
     - Also maintains a zero-downtime BYOK Gemini API CLI fallback wrapper (`agy-safe`) if all
       vaulted consumer accounts are simultaneously in cooldown.

  2. Production Tool Account Pools (`gflow-headless`, Gemini Web Video, ElevenLabs, YouTube GCP Projects):
     - Google Flow (`gflow-headless`): Proactively switches default profile BEFORE hitting 0
       when remaining credits drop to `<= 15` (`--gflow-min-credits 15`), and verifies actual profile
       email identity (handling duplicate/aliased profile directories like `profile_nagaraj97` -> `shishyan@gmail.com`).
     - Gemini Web Video (`web_video_primary` / `web_video_priority`): Promotes the next ready account
       when weekly remaining clips drop to `<= 1` (`<= 5%` of 20).
     - ElevenLabs (`voice_slot`): Auto-switches `voice_slot` away from any account at `<= 5%` remaining chars
       (or `< 6,000` chars) to the healthiest account in the pool.
     - YouTube Data API v3 (`youtube_gcp_project`): Auto-rotates away from exhausted GCP projects.

Usage:
  python3 scripts/ai_quota_guardian.py status
  python3 scripts/ai_quota_guardian.py check               # Run proactive check & auto-switch (cron-safe)
  python3 scripts/ai_quota_guardian.py save [name]         # Snapshot currently signed-in Antigravity account to vault
  python3 scripts/ai_quota_guardian.py switch-agy <name> [--force] [--relaunch-app]
  python3 scripts/ai_quota_guardian.py login-agy <name>    # Open Chrome in that account's profile to enroll into vault
"""

from __future__ import annotations

import argparse
import datetime as dt
import fcntl
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import time
import urllib.request
from pathlib import Path
from typing import Any

SCRIPT_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPT_DIR))

from collect_usage import (  # noqa: E402
    CHROME_PROFILE_MAP,
    DEFAULT_OUT,
    IST,
    KNOWN_GOOGLE_ACCOUNTS,
    WORKSPACE_ACCOUNT_PLANS,
    _load_gflow_cache,
    _parse_first_json_dict,
    _save_gflow_cache,
    collect_agent_routing,
    collect_elevenlabs,
    load_env_files,
    now_ist_iso,
)

GEMINI_DIR = Path.home() / ".gemini"
ROUTING_PATH = GEMINI_DIR / "agent_routing.json"
AGY_USAGE_PATH = GEMINI_DIR / "antigravity_usage.json"
VAULT_DIR = GEMINI_DIR / "antigravity_profiles"
GUARDIAN_LOG_PATH = GEMINI_DIR / "quota_guardian_events.jsonl"

JETSKI_TOKEN_PATH = GEMINI_DIR / "jetski-standalone-oauth-token"
CRED_SCOPE_PATH = Path.home() / ".config" / "antigravity" / "credential-user-scope"
DAEMON_DIR = GEMINI_DIR / "antigravity" / "daemon"
CONVOS_DIR = GEMINI_DIR / "antigravity" / "conversations"
GFLOW_ROOT = Path.home() / ".local" / "share" / "gflow-cli"

EMAIL_TO_NAME: dict[str, str] = {a["email"].lower(): a["name"].lower() for a in KNOWN_GOOGLE_ACCOUNTS}
NAME_TO_EMAIL: dict[str, str] = {a["name"].lower(): a["email"].lower() for a in KNOWN_GOOGLE_ACCOUNTS}

# Preferred rotation order: Ultra accounts (highest 5h & weekly ceilings) -> Pro accounts -> Free accounts
ACCOUNT_PRIORITY_ORDER = [
    "shishyan",
    "nagaraj957",
    "sashanaga",
    "gurukuladesam",
    "influenzian",
    "karmicgenie",
    "lotusnaga",
]


def log_event(event_type: str, message: str, details: dict[str, Any] | None = None) -> None:
    entry = {
        "ts_ist": now_ist_iso(),
        "ts_epoch": round(time.time(), 2),
        "event": event_type,
        "message": message,
        "details": details or {},
    }
    try:
        GUARDIAN_LOG_PATH.parent.mkdir(parents=True, exist_ok=True)
        with GUARDIAN_LOG_PATH.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(entry, ensure_ascii=False) + "\n")
    except OSError:
        pass


def send_desktop_toast(title: str, body: str) -> None:
    """Non-intrusive passive desktop toast (never steals focus or blocks)."""
    notify_bin = shutil.which("notify-send")
    if not notify_bin:
        return
    env = os.environ.copy()
    env.setdefault("DISPLAY", ":0")
    env.setdefault("XDG_RUNTIME_DIR", f"/run/user/{os.getuid()}")
    env.setdefault("DBUS_SESSION_BUS_ADDRESS", f"unix:path=/run/user/{os.getuid()}/bus")
    try:
        subprocess.run(
            [notify_bin, "-a", "AI Quota Guardian", "-u", "low", "-t", "5000", title, body],
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=3,
        )
    except Exception:
        pass


def load_json(path: Path, default: Any) -> Any:
    if path.exists():
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            return default
    return default


def save_json_atomic(path: Path, data: Any, mode: int | None = None) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    if mode is not None:
        os.chmod(tmp, mode)
    tmp.replace(path)


def account_name_for_email(email: str | None) -> str | None:
    if not email:
        return None
    em = email.strip().lower()
    if em in EMAIL_TO_NAME:
        return EMAIL_TO_NAME[em]
    local = em.split("@", 1)[0]
    return re.sub(r"[^a-z0-9_-]", "", local) or None


# ---------------------------------------------------------------------------
# 1. Antigravity Live Quota Probe & Profile Vault
# ---------------------------------------------------------------------------


def find_active_antigravity_hub() -> dict[str, Any] | None:
    if not DAEMON_DIR.exists():
        return None
    hubs = sorted(DAEMON_DIR.glob("hub_*.json"), key=lambda p: p.stat().st_mtime, reverse=True)
    for hp in hubs:
        try:
            d = json.loads(hp.read_text(encoding="utf-8"))
            pid = int(d.get("pid") or 0)
            port = int(d.get("httpPort") or 0)
            csrf = str(d.get("csrfToken") or "")
            if pid > 0 and port > 0 and csrf and Path(f"/proc/{pid}").exists():
                return {"path": str(hp), "pid": pid, "httpPort": port, "csrfToken": csrf}
        except Exception:
            continue
    return None


def _ls_post(hub: dict[str, Any], method: str, payload: dict[str, Any] | None = None, timeout: float = 4.0) -> dict[str, Any] | None:
    url = f"http://127.0.0.1:{hub['httpPort']}/exa.language_server_pb.LanguageServerService/{method}"
    req = urllib.request.Request(
        url,
        data=json.dumps(payload or {}).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "Connect-Protocol-Version": "1",
            "x-codeium-csrf-token": hub["csrfToken"],
            "x-antigravity-csrf-token": hub["csrfToken"],
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8", "ignore"))
    except Exception:
        return None


def _iso_to_epoch_ms(iso_str: str | None) -> int | None:
    if not iso_str:
        return None
    try:
        clean = iso_str.replace("Z", "+00:00")
        return int(dt.datetime.fromisoformat(clean).timestamp() * 1000)
    except Exception:
        return None


def probe_live_antigravity_quota() -> dict[str, Any] | None:
    """Query the running Antigravity Language Server for exact live 5h & weekly remaining %."""
    hub = find_active_antigravity_hub()
    if not hub:
        return None

    us_resp = _ls_post(hub, "GetUserStatus")
    qs_resp = _ls_post(hub, "RetrieveUserQuotaSummary")
    if not us_resp or "userStatus" not in us_resp:
        return None

    us = us_resp["userStatus"]
    email = str(us.get("email") or "").strip().lower()
    acct_name = account_name_for_email(email)
    plan_status = us.get("planStatus") or {}
    user_tier = us.get("userTier") or {}

    # Parse model-level remainingFraction (most granular 5h rolling window for Gemini 4 models)
    gemini_model_fracs: list[float] = []
    gemini_model_resets: list[str] = []
    claude_model_fracs: list[float] = []
    for m in (us.get("cascadeModelConfigData") or {}).get("clientModelConfigs") or []:
        lbl = str(m.get("label") or "")
        qi = m.get("quotaInfo") or {}
        if "remainingFraction" not in qi:
            continue
        frac = float(qi.get("remainingFraction", 1.0))
        if "gemini" in lbl.lower() or "orchestrator" in lbl.lower():
            gemini_model_fracs.append(frac)
            if qi.get("resetTime"):
                gemini_model_resets.append(str(qi["resetTime"]))
        elif "claude" in lbl.lower():
            claude_model_fracs.append(frac)

    # Parse bucket summary (gemini-weekly & gemini-5h)
    wk_frac: float | None = None
    wk_reset_iso: str | None = None
    h5_frac: float | None = None
    h5_reset_iso: str | None = None
    if qs_resp and isinstance(qs_resp.get("response"), dict):
        for grp in qs_resp["response"].get("groups") or []:
            for b in grp.get("buckets") or []:
                bid = str(b.get("bucketId") or "")
                if bid == "gemini-weekly":
                    wk_frac = float(b.get("remainingFraction", 1.0))
                    wk_reset_iso = b.get("resetTime")
                elif bid == "gemini-5h":
                    h5_frac = float(b.get("remainingFraction", 1.0))
                    h5_reset_iso = b.get("resetTime")

    # Take the more conservative (minimum) of model-level quotaInfo and bucket-level gemini-5h
    effective_5h_candidates = [x for x in ([h5_frac] + gemini_model_fracs) if x is not None]
    eff_5h_frac = min(effective_5h_candidates) if effective_5h_candidates else 1.0
    eff_wk_frac = wk_frac if wk_frac is not None else 1.0

    if not h5_reset_iso and gemini_model_resets:
        h5_reset_iso = sorted(gemini_model_resets)[0]

    pct_5h = round(max(0.0, min(1.0, eff_5h_frac)) * 100.0, 1)
    pct_wk = round(max(0.0, min(1.0, eff_wk_frac)) * 100.0, 1)
    effective_min_pct = min(pct_5h, pct_wk)

    return {
        "account": acct_name,
        "email": email,
        "tier_name": user_tier.get("name") or (plan_status.get("planInfo") or {}).get("planName"),
        "tier_id": user_tier.get("id"),
        "agy_5h_pct_left": pct_5h,
        "agy_weekly_pct_left": pct_wk,
        "effective_min_pct_left": effective_min_pct,
        "agy_5h_reset_iso": h5_reset_iso,
        "agy_5h_reset_ms": _iso_to_epoch_ms(h5_reset_iso),
        "agy_weekly_reset_iso": wk_reset_iso,
        "agy_weekly_reset_ms": _iso_to_epoch_ms(wk_reset_iso),
        "available_prompt_credits": plan_status.get("availablePromptCredits"),
        "available_flow_credits": plan_status.get("availableFlowCredits"),
        "synced_at_ist": now_ist_iso(),
        "synced_epoch": time.time(),
    }


def read_cli_keyring_token() -> str | None:
    try:
        import secretstorage

        bus = secretstorage.dbus_init()
        candidates: list[tuple[int, float, str]] = []
        for col in secretstorage.get_all_collections(bus):
            if col.is_locked():
                continue
            col_prio = 2 if col.get_label() == "Login" else 1
            for item in col.get_all_items():
                attrs = item.get_attributes()
                uname = attrs.get("username")
                if attrs.get("service") == "gemini" and uname in ("antigravity-unified", "antigravity"):
                    val = item.get_secret().decode("utf-8", "ignore")
                    if val.strip().startswith("{"):
                        uprio = 2 if uname == "antigravity-unified" else 1
                        mtime = float(item.get_modified() or 0.0)
                        candidates.append((col_prio * 10 + uprio, mtime, val))
        if candidates:
            # Sort by newest modified timestamp first, then Login/antigravity-unified priority
            candidates.sort(key=lambda x: (x[1], x[0]), reverse=True)
            return candidates[0][2]
    except Exception:
        pass
    return None


def write_cli_keyring_token(raw_json: str) -> bool:
    try:
        import secretstorage

        bus = secretstorage.dbus_init()
        wrote = False
        for col in secretstorage.get_all_collections(bus):
            if col.is_locked() or not col.get_label():
                continue
            for uname in ("antigravity-unified", "antigravity"):
                col.create_item(
                    f"Password for '{uname}' on 'gemini'",
                    {"service": "gemini", "username": uname, "xdg:schema": "org.freedesktop.Secret.Generic"},
                    raw_json.encode("utf-8"),
                    replace=True,
                )
                wrote = True
        return wrote
    except Exception:
        return False


def snapshot_active_agy_profile(
    explicit_name: str | None = None,
    live_quota: dict[str, Any] | None = None,
    prefer_keyring: bool = False,
) -> str | None:
    """Save signed-in OAuth JSON (from Desktop App file or CLI GNOME Keyring) into ~/.gemini/antigravity_profiles/<verified_account>/."""
    raw_tok: str | None = None
    if prefer_keyring:
        raw_tok = read_cli_keyring_token()
    if not raw_tok and JETSKI_TOKEN_PATH.exists():
        raw_tok = JETSKI_TOKEN_PATH.read_text(encoding="utf-8")
    if not raw_tok and not prefer_keyring:
        raw_tok = read_cli_keyring_token()
    if not raw_tok:
        return None

    try:
        tok_obj = json.loads(raw_tok)
    except Exception:
        return None

    email = str(tok_obj.get("id_token_email") or "").strip().lower()
    if not tok_obj.get("token") or not email:
        return None

    # Always derive canonical account name from verified id_token_email so accounts can never be mis-filed
    acct = (account_name_for_email(email) or explicit_name or "").strip().lower()
    if not acct:
        return None

    VAULT_DIR.mkdir(parents=True, exist_ok=True)
    os.chmod(VAULT_DIR, 0o700)
    prof_dir = VAULT_DIR / acct
    prof_dir.mkdir(parents=True, exist_ok=True)
    os.chmod(prof_dir, 0o700)

    tok_dest = prof_dir / "jetski-standalone-oauth-token"
    tok_dest.write_text(raw_tok, encoding="utf-8")
    os.chmod(tok_dest, 0o600)
    if CRED_SCOPE_PATH.exists():
        shutil.copy2(CRED_SCOPE_PATH, prof_dir / "credential-user-scope")
        os.chmod(prof_dir / "credential-user-scope", 0o600)

    meta_path = prof_dir / "meta.json"
    prev_meta = load_json(meta_path, {})
    meta = {
        **prev_meta,
        "account": acct,
        "email": email,
        "auth_method": tok_obj.get("auth_method"),
        "has_credential_scope": CRED_SCOPE_PATH.exists(),
        "saved_at_ist": now_ist_iso(),
        "saved_epoch": time.time(),
    }
    if live_quota and live_quota.get("account") == acct:
        meta["last_quota"] = live_quota
    save_json_atomic(meta_path, meta, mode=0o600)
    return acct


def update_agy_usage_ledger(live_quota: dict[str, Any]) -> None:
    acct = live_quota.get("account")
    if not acct:
        return
    usage = load_json(AGY_USAGE_PATH, {})
    entry = dict(usage.get(acct) or {})
    entry["agy_5h_pct_left"] = live_quota["agy_5h_pct_left"]
    entry["agy_weekly_pct_left"] = live_quota["agy_weekly_pct_left"]
    if live_quota.get("agy_5h_reset_ms"):
        entry["agy_5h_reset_ms"] = live_quota["agy_5h_reset_ms"]
    if live_quota.get("agy_weekly_reset_ms"):
        entry["agy_weekly_reset_ms"] = live_quota["agy_weekly_reset_ms"]
    entry["tier_name"] = live_quota.get("tier_name")
    entry["synced_at_ist"] = live_quota.get("synced_at_ist")
    usage[acct] = entry
    save_json_atomic(AGY_USAGE_PATH, usage)


def list_vaulted_agy_profiles() -> list[dict[str, Any]]:
    if not VAULT_DIR.exists():
        return []
    usage_map = load_json(AGY_USAGE_PATH, {})
    now_ms = int(time.time() * 1000)
    results: list[dict[str, Any]] = []
    for prof_dir in sorted(VAULT_DIR.iterdir()):
        if not prof_dir.is_dir() or not (prof_dir / "jetski-standalone-oauth-token").exists():
            continue
        acct = prof_dir.name.lower()
        meta = load_json(prof_dir / "meta.json", {})
        u = usage_map.get(acct) or (meta.get("last_quota") or {})

        pct_5h = u.get("agy_5h_pct_left")
        pct_wk = u.get("agy_weekly_pct_left")
        r5_ms = u.get("agy_5h_reset_ms")
        rw_ms = u.get("agy_weekly_reset_ms")

        # If a recorded reset timestamp is already in the past, that window has refreshed to 100%!
        if pct_5h is not None and r5_ms and int(r5_ms) <= now_ms:
            pct_5h = 100.0
        if pct_wk is not None and rw_ms and int(rw_ms) <= now_ms:
            pct_wk = 100.0

        eff_pct = min(
            float(pct_5h) if pct_5h is not None else 100.0,
            float(pct_wk) if pct_wk is not None else 100.0,
        )
        plan_info = WORKSPACE_ACCOUNT_PLANS.get(acct, {"plan": "Free"})
        prio_idx = ACCOUNT_PRIORITY_ORDER.index(acct) if acct in ACCOUNT_PRIORITY_ORDER else 99
        results.append(
            {
                "account": acct,
                "email": meta.get("email") or NAME_TO_EMAIL.get(acct) or acct,
                "plan": plan_info.get("plan", "Free"),
                "priority_rank": prio_idx,
                "agy_5h_pct_left": pct_5h,
                "agy_weekly_pct_left": pct_wk,
                "effective_pct_left": eff_pct,
                "saved_at_ist": meta.get("saved_at_ist"),
            }
        )
    results.sort(key=lambda r: (r["priority_rank"], -r["effective_pct_left"]))
    return results


def active_conversation_wals(idle_threshold_sec: float = 45.0) -> list[str]:
    """Return conversation DB WAL filenames modified within the last `idle_threshold_sec` seconds."""
    if not CONVOS_DIR.exists():
        return []
    now = time.time()
    busy: list[str] = []
    for p in CONVOS_DIR.glob("*.db-wal"):
        try:
            st = p.stat()
            if st.st_size > 0 and (now - st.st_mtime) < idle_threshold_sec:
                busy.append(p.stem.replace(".db", ""))
        except OSError:
            continue
    return busy


def pick_best_agy_failover_target(current_acct: str | None, min_pct: float) -> dict[str, Any] | None:
    vaulted = list_vaulted_agy_profiles()
    candidates = [
        v
        for v in vaulted
        if v["account"] != (current_acct or "").lower() and v["effective_pct_left"] > (min_pct + 5.0)
    ]
    if not candidates:
        return None
    # Sort by plan priority first (Ultra -> Pro -> Free), then highest remaining %
    candidates.sort(key=lambda v: (v["priority_rank"], -v["effective_pct_left"]))
    return candidates[0]


def switch_antigravity_profile(
    target_acct: str,
    force: bool = False,
    relaunch_app: bool = False,
    idle_wait_sec: float = 45.0,
) -> dict[str, Any]:
    """Swap vaulted Antigravity credentials onto disk; optionally hot-reload when idle."""
    target = target_acct.strip().lower()
    prof_dir = VAULT_DIR / target
    tok_src = prof_dir / "jetski-standalone-oauth-token"
    scope_src = prof_dir / "credential-user-scope"
    if not tok_src.exists():
        return {
            "ok": False,
            "reason": "not_in_vault",
            "message": f"Account '{target}' is not yet in ~/.gemini/antigravity_profiles/. Sign in once and run `ai_quota_guardian.py save {target}`.",
        }

    # Always snapshot the currently active account first so we never lose its refreshed token
    live = probe_live_antigravity_quota()
    if live:
        update_agy_usage_ledger(live)
    snapshot_active_agy_profile(live_quota=live)

    busy = active_conversation_wals(idle_threshold_sec=idle_wait_sec)
    if busy and not force:
        routing = load_json(ROUTING_PATH, {"auto_failover": True})
        routing["pending_agy_switch"] = target
        routing["pending_agy_reason"] = f"Deferred while {len(busy)} conversation(s) actively streaming"
        save_json_atomic(ROUTING_PATH, routing)
        return {
            "ok": False,
            "deferred": True,
            "busy_conversations": busy,
            "message": f"Deferred Antigravity switch to '{target}' because {len(busy)} conversation(s) are active right now (zero-interruption guard). Will auto-apply as soon as turn finishes.",
        }

    # Atomically swap token files (Desktop App + CLI GNOME Keyring)
    raw_target_tok = tok_src.read_text(encoding="utf-8")
    JETSKI_TOKEN_PATH.parent.mkdir(parents=True, exist_ok=True)
    tmp_tok = JETSKI_TOKEN_PATH.with_suffix(".tmp")
    shutil.copy2(tok_src, tmp_tok)
    os.chmod(tmp_tok, 0o600)
    tmp_tok.replace(JETSKI_TOKEN_PATH)
    write_cli_keyring_token(raw_target_tok)

    if scope_src.exists():
        CRED_SCOPE_PATH.parent.mkdir(parents=True, exist_ok=True)
        tmp_sc = CRED_SCOPE_PATH.with_suffix(".tmp")
        shutil.copy2(scope_src, tmp_sc)
        os.chmod(tmp_sc, 0o600)
        tmp_sc.replace(CRED_SCOPE_PATH)

    restarted_app = False
    if relaunch_app:
        # Gracefully restart Antigravity desktop app in background if running
        hub = find_active_antigravity_hub()
        if hub:
            try:
                subprocess.run(["pkill", "-TERM", "-f", "/opt/antigravity/antigravity"], timeout=5)
                time.sleep(2.0)
                env = os.environ.copy()
                env.setdefault("DISPLAY", ":0")
                env.setdefault("XDG_RUNTIME_DIR", f"/run/user/{os.getuid()}")
                env.setdefault("DBUS_SESSION_BUS_ADDRESS", f"unix:path=/run/user/{os.getuid()}/bus")
                agy_app_bin = "/snap/bin/antigravity" if Path("/snap/bin/antigravity").exists() else shutil.which("antigravity")
                if agy_app_bin:
                    subprocess.Popen(
                        [agy_app_bin],
                        env=env,
                        stdin=subprocess.DEVNULL,
                        stdout=subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL,
                        start_new_session=True,
                    )
                    restarted_app = True
            except Exception:
                pass

    routing = load_json(ROUTING_PATH, {"auto_failover": True})
    routing["antigravity_account"] = target
    routing.pop("pending_agy_switch", None)
    routing.pop("pending_agy_reason", None)
    routing["last_agy_switch"] = f"{now_ist_iso()}: switched Antigravity -> {target}" + (" (relaunched)" if restarted_app else " (staged on disk)")
    save_json_atomic(ROUTING_PATH, routing)

    msg = f"Switched Antigravity profile -> '{target}'" + (" & relaunched idle App." if restarted_app else " (credentials active on disk).")
    log_event("agy_switch", msg, {"target": target, "restarted_app": restarted_app})
    send_desktop_toast("Antigravity Profile Auto-Switched", msg)
    return {"ok": True, "target": target, "restarted_app": restarted_app, "message": msg}


# ---------------------------------------------------------------------------
# 2. Google Flow (`gflow-headless`), Gemini Web Video, ElevenLabs & YouTube
# ---------------------------------------------------------------------------


def probe_all_gflow_profiles_fast() -> list[dict[str, Any]]:
    """Query ALL `profile_*` directories in `~/.local/share/gflow-cli` (including `profile_nagaraj97` which holds `shishyan@gmail.com`!)."""
    env = os.environ.copy()
    env["GFLOW_CLI_UPDATE_CHECK"] = "0"
    env["GFLOW_CLI_LEASE_WAIT_SECONDS"] = "10"
    env.pop("DBUS_SESSION_BUS_ADDRESS", None)

    default_prof = None
    cfg_toml = GFLOW_ROOT / "config.toml"
    if cfg_toml.exists():
        m = re.search(r'default_profile\s*=\s*"([^"]+)"', cfg_toml.read_text(encoding="utf-8", errors="ignore"))
        if m:
            default_prof = m.group(1).strip()

    cache = _load_gflow_cache()
    found: list[dict[str, Any]] = []
    if not GFLOW_ROOT.exists():
        return found

    for pdir in sorted(GFLOW_ROOT.glob("profile_*")):
        if not pdir.is_dir():
            continue
        prof_name = pdir.name.replace("profile_", "", 1)
        cmd = ["gflow-headless", "credits", "user", "--profile", prof_name, "--json"]
        parsed = None
        err_msg = None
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
                out_s, err_s = proc.communicate(timeout=45)
                parsed = _parse_first_json_dict((out_s or "").strip())
                if not parsed:
                    err_msg = (err_s or "").strip()[:140]
            except subprocess.TimeoutExpired:
                try:
                    os.killpg(proc.pid, signal.SIGTERM)
                except ProcessLookupError:
                    pass
                proc.communicate(timeout=3)
                err_msg = "TimeoutError"
        except Exception as exc:
            err_msg = str(exc)[:140]

        if parsed and parsed.get("authenticated") and parsed.get("credits") is not None:
            credits = int(parsed["credits"])
            email = str(parsed.get("email") or "").strip().lower()
            canonical_acct = account_name_for_email(email) or prof_name.lower()
            cache[canonical_acct] = {
                "credits": credits,
                "email": email,
                "gflow_profile": prof_name,
                "synced_at_ist": now_ist_iso(),
            }
            found.append(
                {
                    "profile": prof_name,
                    "canonical_account": canonical_acct,
                    "email": email,
                    "is_default": prof_name == default_prof,
                    "authenticated": True,
                    "credits": credits,
                    "error": None,
                }
            )
        else:
            found.append(
                {
                    "profile": prof_name,
                    "canonical_account": prof_name.lower(),
                    "email": NAME_TO_EMAIL.get(prof_name.lower()),
                    "is_default": prof_name == default_prof,
                    "authenticated": False,
                    "credits": None,
                    "error": err_msg or (str((parsed or {}).get("error"))[:140] if parsed else "unauthenticated"),
                }
            )

    _save_gflow_cache(cache)
    return found


# Exact Low-Effort MODEL_PLACEHOLDER clamp map (preserves model family while clamping effort strictly to Low)
LOW_PLACEHOLDER_CLAMP: dict[str, str] = {
    # Gemini 4 Neon (High/XHigh/Medium/Orchestrator -> Neon Low M534)
    "MODEL_PLACEHOLDER_M532": "MODEL_PLACEHOLDER_M534",
    "MODEL_PLACEHOLDER_M533": "MODEL_PLACEHOLDER_M534",
    "MODEL_PLACEHOLDER_M535": "MODEL_PLACEHOLDER_M534",
    "MODEL_PLACEHOLDER_M537": "MODEL_PLACEHOLDER_M534",
    # Gemini 4 Carbon (High/Medium/Orchestrator -> Carbon Low M438)
    "MODEL_PLACEHOLDER_M427": "MODEL_PLACEHOLDER_M438",
    "MODEL_PLACEHOLDER_M437": "MODEL_PLACEHOLDER_M438",
    "MODEL_PLACEHOLDER_M667": "MODEL_PLACEHOLDER_M438",
    # Gemini 4 Hydrogen (High/XHigh/Medium -> Hydrogen Low M527)
    "MODEL_PLACEHOLDER_M525": "MODEL_PLACEHOLDER_M527",
    "MODEL_PLACEHOLDER_M526": "MODEL_PLACEHOLDER_M527",
    "MODEL_PLACEHOLDER_M528": "MODEL_PLACEHOLDER_M527",
    # Claude Opus 5.5 (Medium/High -> Opus Low M400)
    "MODEL_PLACEHOLDER_M401": "MODEL_PLACEHOLDER_M400",
    "MODEL_PLACEHOLDER_M402": "MODEL_PLACEHOLDER_M400",
    # Claude Sonnet 5.5 (Medium/High -> Sonnet Low M403)
    "MODEL_PLACEHOLDER_M404": "MODEL_PLACEHOLDER_M403",
    "MODEL_PLACEHOLDER_M405": "MODEL_PLACEHOLDER_M403",
}


def _clamp_label_or_slug_to_low(val: str, is_slug: bool = False) -> str:
    low = val.strip().lower()
    if "neon" in low:
        return "gemini-4-neon-low" if is_slug else "Gemini 4 Neon (Low)"
    if "hydrogen" in low or "flash" in low:
        return "gemini-4-hydrogen-low" if is_slug else "Gemini 4 Hydrogen (Low)"
    if "opus" in low:
        return "claude-opus-5-5-low" if is_slug else "Claude Opus 5.5 (Low)"
    if "sonnet" in low:
        return "claude-sonnet-5-5-low" if is_slug else "Claude Sonnet 5.5 (Low)"
    return "gemini-4-carbon-low" if is_slug else "Gemini 4 Carbon (Low)"


def enforce_low_effort_configs() -> list[str]:
    """Ensure App state, App Orchestrator, CLI settings.json, and all sidecars are strictly clamped to LOW effort."""
    clamped: list[str] = []

    # 1. Antigravity App state (`antigravity_state.pbtxt`: last_selected_agent_model)
    state_pb = GEMINI_DIR / "antigravity" / "antigravity_state.pbtxt"
    if state_pb.exists():
        try:
            txt = state_pb.read_text(encoding="utf-8")
            m = re.search(r"(last_selected_agent_model:\s*)(MODEL_PLACEHOLDER_M\d+)", txt)
            if m and m.group(2) in LOW_PLACEHOLDER_CLAMP:
                old_m, new_m = m.group(2), LOW_PLACEHOLDER_CLAMP[m.group(2)]
                new_txt = txt[: m.start(2)] + new_m + txt[m.end(2) :]
                tmp = state_pb.with_suffix(".pbtxt.tmp")
                tmp.write_text(new_txt, encoding="utf-8")
                os.chmod(tmp, 0o600)
                tmp.replace(state_pb)
                clamped.append(f"Clamped Desktop App last_selected_agent_model {old_m} -> {new_m} (Low)")
        except Exception:
            pass

    # 2. Antigravity App global `config.json` (`orchestratorModel` & `orchestratorExecutorModel`)
    app_cfg_path = GEMINI_DIR / "config" / "config.json"
    if app_cfg_path.exists():
        try:
            cfg = json.loads(app_cfg_path.read_text(encoding="utf-8"))
            us = cfg.setdefault("userSettings", {})
            cfg_changed = False
            for key, default_low in (("orchestratorModel", "MODEL_PLACEHOLDER_M438"), ("orchestratorExecutorModel", "MODEL_PLACEHOLDER_M527")):
                cur_v = str(us.get(key) or "")
                if cur_v in LOW_PLACEHOLDER_CLAMP:
                    us[key] = LOW_PLACEHOLDER_CLAMP[cur_v]
                    cfg_changed = True
                    clamped.append(f"Clamped config.json {key} {cur_v} -> {us[key]} (Low)")
                elif not cur_v:
                    us[key] = default_low
                    cfg_changed = True
            if cfg_changed:
                save_json_atomic(app_cfg_path, cfg, mode=0o600)
        except Exception:
            pass

    # 3. Antigravity CLI `settings.json` (`model` + `orchestrator.planner` / `orchestrator.executor`)
    cli_cfg_path = GEMINI_DIR / "antigravity-cli" / "settings.json"
    if cli_cfg_path.exists():
        try:
            cli_cfg = json.loads(cli_cfg_path.read_text(encoding="utf-8"))
            cli_changed = False
            cur_mdl = str(cli_cfg.get("model") or "")
            if not cur_mdl or "(low)" not in cur_mdl.lower() or "argon" in cur_mdl.lower():
                new_mdl = _clamp_label_or_slug_to_low(cur_mdl, is_slug=False)
                if new_mdl != cur_mdl:
                    cli_cfg["model"] = new_mdl
                    cli_changed = True
                    clamped.append(f"Clamped CLI settings.json model '{cur_mdl}' -> '{new_mdl}'")
            orch = cli_cfg.get("orchestrator")
            if not isinstance(orch, dict):
                orch = {}
                cli_cfg["orchestrator"] = orch
                cli_changed = True
            for role, def_lbl in (("planner", "Gemini 4 Carbon (Low)"), ("executor", "Gemini 4 Hydrogen (Low)")):
                rv = str(orch.get(role) or "")
                if not rv or "(low)" not in rv.lower() or "argon" in rv.lower():
                    new_rv = _clamp_label_or_slug_to_low(rv, is_slug=False) if rv else def_lbl
                    orch[role] = new_rv
                    cli_changed = True
                    clamped.append(f"Clamped CLI orchestrator.{role} -> '{new_rv}'")
            if cli_changed:
                save_json_atomic(cli_cfg_path, cli_cfg, mode=0o600)
        except Exception:
            pass

    # 4. Scheduled background `sidecars/*/sidecar.json` (`agentapi new-conversation --model=*-low`)
    sidecars_dir = GEMINI_DIR / "config" / "sidecars"
    if sidecars_dir.exists():
        for sc_path in sorted(sidecars_dir.glob("*/sidecar.json")):
            try:
                sc = json.loads(sc_path.read_text(encoding="utf-8"))
                args = sc.get("args")
                if not isinstance(args, list) or "new-conversation" not in args:
                    continue
                nc_idx = args.index("new-conversation")
                sep_idx = args.index("--") if "--" in args else len(args)
                has_model = False
                sc_changed = False
                for i in range(nc_idx + 1, sep_idx):
                    a = str(args[i])
                    if a.startswith("--model="):
                        has_model = True
                        cur_s = a.split("=", 1)[1]
                        if not cur_s.endswith("-low"):
                            new_s = _clamp_label_or_slug_to_low(cur_s, is_slug=True)
                            args[i] = f"--model={new_s}"
                            sc_changed = True
                            clamped.append(f"Clamped sidecar {sc_path.parent.name} --model={cur_s} -> --model={new_s}")
                    elif a == "--model" and (i + 1) < sep_idx:
                        has_model = True
                        cur_s = str(args[i + 1])
                        if not cur_s.endswith("-low"):
                            new_s = _clamp_label_or_slug_to_low(cur_s, is_slug=True)
                            args[i + 1] = new_s
                            sc_changed = True
                            clamped.append(f"Clamped sidecar {sc_path.parent.name} --model {cur_s} -> {new_s}")
                if not has_model:
                    args.insert(nc_idx + 1, "--model=gemini-4-carbon-low")
                    sc_changed = True
                    clamped.append(f"Added --model=gemini-4-carbon-low to sidecar {sc_path.parent.name}")
                if sc_changed:
                    save_json_atomic(sc_path, sc)
            except Exception:
                continue

    for msg in clamped:
        log_event("low_effort_clamp", msg)
    return clamped


def run_proactive_quota_check(
    agy_min_pct: float = 5.0,
    gflow_min_credits: int = 15,
    el_min_pct: float = 5.0,
    relaunch_agy_when_idle: bool = True,
    probe_gflow_live: bool = True,
) -> dict[str, Any]:
    """Check all AI & tool quotas against the ~5% / <=15-credit pre-exhaustion threshold and switch proactively."""
    actions_taken: list[str] = enforce_low_effort_configs()
    warnings: list[str] = []
    routing = load_json(ROUTING_PATH, {"auto_failover": True})
    auto_enabled = bool(routing.get("auto_failover", True))

    # --- A. Antigravity App / CLI AI Reasoning Quota ---
    live_agy = probe_live_antigravity_quota()
    if live_agy:
        update_agy_usage_ledger(live_agy)
        saved_acct = snapshot_active_agy_profile(live_quota=live_agy)
        routing["antigravity_account"] = saved_acct or live_agy.get("account")
        eff_pct = float(live_agy.get("effective_min_pct_left", 100.0))

        # Check if there was a previously deferred switch or if current account hit <= agy_min_pct
        pending_target = routing.get("pending_agy_switch")
        if auto_enabled and (pending_target or eff_pct <= agy_min_pct):
            target_info = (
                {"account": pending_target, "effective_pct_left": 100.0}
                if pending_target
                else pick_best_agy_failover_target(live_agy.get("account"), agy_min_pct)
            )
            if target_info:
                sw_res = switch_antigravity_profile(
                    target_info["account"],
                    force=False,
                    relaunch_app=relaunch_agy_when_idle,
                )
                routing = load_json(ROUTING_PATH, routing)
                if sw_res.get("ok"):
                    actions_taken.append(
                        f"Antigravity quota at {eff_pct}% (<= {agy_min_pct}%) on '{live_agy.get('account')}': {sw_res['message']}"
                    )
                elif sw_res.get("deferred"):
                    warnings.append(sw_res["message"])
            else:
                warnings.append(
                    f"Antigravity account '{live_agy.get('account')}' is at {eff_pct}% remaining, and no other healthy account is vaulted yet in ~/.gemini/antigravity_profiles/ (enroll your other accounts once via `ai_quota_guardian.py save`)."
                )

    # --- B. Google Flow (`gflow-headless`) Pre-Limit Switcher (<= 15 credits) ---
    gflow_profiles: list[dict[str, Any]] = []
    if probe_gflow_live:
        gflow_profiles = probe_all_gflow_profiles_fast()
    else:
        status_data = load_json(DEFAULT_OUT, {})
        gflow_profiles = (status_data.get("gflow") or {}).get("profiles") or []

    if gflow_profiles and auto_enabled:
        cur_def = next((p for p in gflow_profiles if p.get("is_default")), None)
        cur_credits = int(cur_def["credits"]) if (cur_def and cur_def.get("authenticated") and cur_def.get("credits") is not None) else -1
        healthy_gflow = [
            p
            for p in gflow_profiles
            if p.get("authenticated") and int(p.get("credits") or 0) > gflow_min_credits
        ]
        # Fallback: if no profile has > gflow_min_credits, still prefer any profile with strictly MORE credits than current when current <= gflow_min_credits
        if not healthy_gflow and cur_credits <= gflow_min_credits:
            healthy_gflow = [
                p
                for p in gflow_profiles
                if p.get("authenticated") and int(p.get("credits") or 0) > max(0, cur_credits)
            ]

        if cur_credits <= gflow_min_credits and healthy_gflow:
            best_gf = max(healthy_gflow, key=lambda p: int(p.get("credits") or 0))
            best_prof = str(best_gf["profile"])
            if not cur_def or cur_def.get("profile") != best_prof:
                proc = subprocess.run(
                    ["gflow-headless", "auth", "use", best_prof],
                    capture_output=True,
                    text=True,
                    timeout=25,
                    env={**os.environ, "GFLOW_CLI_UPDATE_CHECK": "0"},
                )
                if proc.returncode == 0:
                    old_name = cur_def.get("profile") if cur_def else "none"
                    routing["visual_cli_profile"] = best_prof
                    routing["visual_cli_account"] = best_gf.get("canonical_account") or best_prof
                    routing["last_auto_heal"] = (
                        f"{time.strftime('%H:%M IST')}: pre-limit switched gflow CLI {old_name} ({max(0, cur_credits)} cr) -> "
                        f"{best_prof} ({best_gf.get('email')}, {best_gf.get('credits')} cr)"
                    )
                    msg = f"Switched default gflow profile '{old_name}' ({max(0, cur_credits)} cr <= {gflow_min_credits}) -> '{best_prof}' ({best_gf.get('credits')} cr, {best_gf.get('email')})."
                    actions_taken.append(msg)
                    log_event("gflow_switch", msg, {"from": old_name, "to": best_prof, "credits": best_gf.get("credits")})

    # --- C. ElevenLabs Voice Pool Pre-Limit Switcher (<= 5% remaining) ---
    env = load_env_files()
    el_data = collect_elevenlabs(env)
    el_accts = el_data.get("accounts") or []
    if len(el_accts) >= 2 and auto_enabled:
        pri, sec = el_accts[0], el_accts[1]
        pri_rem_pct = round(100.0 - float(pri.get("used_pct") or 100.0), 1) if pri.get("status") == "ok" else 0.0
        sec_rem_pct = round(100.0 - float(sec.get("used_pct") or 100.0), 1) if sec.get("status") == "ok" else 0.0
        cur_slot = str(routing.get("voice_slot") or "auto")

        if pri_rem_pct <= el_min_pct and sec_rem_pct > el_min_pct:
            if cur_slot in ("primary", "auto") and routing.get("active_elevenlabs_env") != sec.get("env_var"):
                routing["voice_slot"] = "secondary"
                routing["active_elevenlabs_env"] = sec.get("env_var")
                msg = (
                    f"ElevenLabs Primary at {pri_rem_pct}% ({pri.get('remaining_chars')} chars <= {el_min_pct}%): "
                    f"auto-routed voice_slot -> 'secondary' ({sec.get('env_var')}, {sec.get('remaining_chars'):,} chars / {sec_rem_pct}% left)."
                )
                actions_taken.append(msg)
                log_event("elevenlabs_switch", msg, {"active_env": sec.get("env_var"), "remaining_chars": sec.get("remaining_chars")})
        elif sec_rem_pct <= el_min_pct and pri_rem_pct > el_min_pct:
            if cur_slot in ("secondary", "auto") and routing.get("active_elevenlabs_env") != pri.get("env_var"):
                routing["voice_slot"] = "primary"
                routing["active_elevenlabs_env"] = pri.get("env_var")
                msg = (
                    f"ElevenLabs Secondary at {sec_rem_pct}%: auto-routed voice_slot -> 'primary' "
                    f"({pri.get('env_var')}, {pri.get('remaining_chars'):,} chars / {pri_rem_pct}% left)."
                )
                actions_taken.append(msg)
                log_event("elevenlabs_switch", msg, {"active_env": pri.get("env_var"), "remaining_chars": pri.get("remaining_chars")})

    # --- D. Gemini Web Video Weekly Cap Pre-Limit Switcher (<= 1 clip / <= 5% left) ---
    status_snapshot = load_json(DEFAULT_OUT, {})
    ws_accts = ((status_snapshot.get("google") or {}).get("gemini_api") or {}).get("workspace_accounts") or []
    if ws_accts and auto_enabled:
        cur_web = str(routing.get("web_video_primary") or "gurukuladesam").lower()
        cur_web_obj = next((a for a in ws_accts if str(a.get("name") or "").lower() == cur_web), None)
        cur_wk = (cur_web_obj or {}).get("weekly") or {}
        cur_veo_rem = int(cur_wk.get("veo_weekly_remaining") or 0)
        cur_veo_st = str(cur_wk.get("veo_status") or "idle")
        cur_bad = cur_veo_st in ("limit_reached", "signed_out", "tool_unavailable") or cur_veo_rem <= 1

        if cur_bad:
            ready_candidates = [
                a
                for a in ws_accts
                if str((a.get("weekly") or {}).get("veo_status") or "idle") not in ("limit_reached", "signed_out", "tool_unavailable")
                and int((a.get("weekly") or {}).get("veo_weekly_remaining") or 0) > 1
            ]
            if ready_candidates:
                best_web = ready_candidates[0]["name"]
                if best_web.lower() != cur_web:
                    prio = [x for x in (routing.get("web_video_priority") or ACCOUNT_PRIORITY_ORDER[:4]) if x.lower() != best_web.lower()]
                    routing["web_video_primary"] = best_web
                    routing["web_video_priority"] = [best_web] + prio
                    msg = f"Switched Web Video primary '{cur_web}' ({cur_veo_st}, {cur_veo_rem} left) -> '{best_web}'."
                    actions_taken.append(msg)
                    log_event("web_video_switch", msg, {"from": cur_web, "to": best_web})

    routing["guardian_last_check_ist"] = now_ist_iso()
    routing["thresholds"] = {
        "agy_min_pct": agy_min_pct,
        "gflow_min_credits": gflow_min_credits,
        "elevenlabs_min_pct": el_min_pct,
    }
    save_json_atomic(ROUTING_PATH, routing)

    return {
        "checked_at_ist": now_ist_iso(),
        "antigravity_live": live_agy,
        "vaulted_agy_profiles": list_vaulted_agy_profiles(),
        "gflow_profiles": gflow_profiles,
        "elevenlabs_accounts": [
            {
                "label": a.get("label"),
                "env_var": a.get("env_var"),
                "remaining_chars": a.get("remaining_chars"),
                "used_pct": a.get("used_pct"),
            }
            for a in el_accts
        ],
        "routing": routing,
        "actions_taken": actions_taken,
        "warnings": warnings,
    }


ACCOUNT_POOL_PATH = GEMINI_DIR / "account_pool.json"
ACCOUNT_POOL_MD_PATH = GEMINI_DIR / "account_pool.md"
ACCOUNT_POOL_DRIVE = "gdrive:GuruKulaDesam/account_pool"

ELEVENLABS_VOICE_TABLE = {
    "ELEVENLABS_GURUKULADESAM_API_KEY": {"account": "gurukuladesam@gmail.com", "Lotus": "aOrWgeWqWfcrISGWwF9O", "GuruKulaDesam": "uFeQuyJntdNJxKblDVFm", "ShishyanTM": "mPzsPDw147uLrgQ3SkCM", "ShishyanEN": "5X5wSkiNuHhtqJ3HiYqS", "ShishyanTM_Storytelling": "9MQ3c3wvS37DNRMMxkG6"},
    "ELEVENLABS_API_KEY": {"account": "shishyan@gmail.com", "Lotus": "chBM3yDFjv5lOWh6yX2D", "GuruKulaDesam": "Mu63hpI1uigjGMdYVTDr", "ShishyanEN": "or59qp1AdLQQiyGE2f0K", "ShishyanTM_Storytelling": "u1zXL8YCVYqfQKDrd0mQ"},
    "ELEVENLABS_FALLBACK_API_KEY": {"account": "nagaraj957@gmail.com", "Lotus": "afG28uTUsQ1e3MwHwQln", "ShishyanTM": "4Ti6ecav4G1JU5JkCUn5", "ShishyanEN": "Nk3ySQLp8D2ib5z5sqpT"},
}


def publish_account_pool_registry(res: dict[str, Any]) -> None:
    """Write the always-fresh 7-account resource pool (Flow, Flow Music, ElevenLabs, Colab roles) for every agent."""
    routing = res.get("routing") or {}
    gflow_by_email: dict[str, dict[str, Any]] = {}
    for p in res.get("gflow_profiles") or []:
        em = str(p.get("email") or "").lower()
        if em and (em not in gflow_by_email or p.get("authenticated")):
            gflow_by_email[em] = p
    colab_caps = {"nagaraj957": 3, "sashanaga": 3, "shishyan": 3, "gurukuladesam": 3, "influenzian": 1, "karmicgenie": 1, "lotusnaga": 1}
    accounts = []
    for a in KNOWN_GOOGLE_ACCOUNTS:
        nm = a["name"].lower()
        plan = WORKSPACE_ACCOUNT_PLANS.get(nm, {})
        gf = gflow_by_email.get(a["email"].lower()) or {}
        if not gf and nm == "shishyan":
            gf = next((p for p in (res.get("gflow_profiles") or []) if str(p.get("profile")) in ("nagaraj97", "shishyan") and str(p.get("email", "")).lower() == a["email"].lower()), {})
            gf = gf or {"profile": "nagaraj97", "status": "reauth_needed (gflow auth open --profile nagaraj97)", "credits": (_load_gflow_cache().get("shishyan") or {}).get("credits")}
        accounts.append({
            "account": nm,
            "email": a["email"],
            "plan": plan.get("plan"),
            "monthly_flow_credits": plan.get("monthly_credits"),
            "gflow_live_credits": gf.get("credits"),
            "gflow_profile": gf.get("profile") or gf.get("cli_profile"),
            "gflow_status": gf.get("status") or "not_linked",
            "chrome_profile": CHROME_PROFILE_MAP.get(nm),
            "flowmusic_primary": routing.get("flowmusic_account") == nm,
            "colab_slots": colab_caps.get(nm, 0),
            "colab_adc": f"~/.config/colab-cli/accounts/{nm}_adc.json",
        })
    pool = {
        "generated_at_ist": now_ist_iso(),
        "refreshed_every": "5 min (ai-quota-guardian.timer)",
        "how_to_rotate": {
            "gflow": "pick account with gflow_live_credits > 15 and gflow_status=ok; run `gflow-headless auth use <gflow_profile>` (never exit-10 retry on same profile; 35 min cooldown)",
            "flowmusic": "https://www.flowmusic.app/session in chrome_profile of routing.flowmusic_account; rotate to next account with credits",
            "elevenlabs": "use elevenlabs[] entry with highest remaining_chars >= need; voice IDs are per key",
            "colab": "claim 0-active accounts first via tools/colab_7account_pool.py; never touch pre-existing sessions",
        },
        "routing": routing,
        "accounts": accounts,
        "elevenlabs": [
            {**ELEVENLABS_VOICE_TABLE.get("ELEVENLABS_GURUKULADESAM_API_KEY" if str(e.get("env_var")) == "ELEVENLABS_BACKUP_API_KEY" else str(e.get("env_var")), {}), "env_var": e.get("env_var"), "label": e.get("label"), "remaining_chars": e.get("remaining_chars"), "used_pct": e.get("used_pct")}
            for e in (res.get("elevenlabs_accounts") or [])
        ],
        "flow_total_unique_credits": sum(int(p.get("gflow_live_credits") or 0) for p in accounts),
    }
    ACCOUNT_POOL_PATH.write_text(json.dumps(pool, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    md = ["# 7-Account Resource Pool (auto-refreshed)", f"_Updated {pool['generated_at_ist']}_", "", "| Account | Plan | Flow credits (live/monthly) | gflow profile | Chrome | Colab slots |", "|---|---|---|---|---|---|"]
    for a in accounts:
        star = " ★FlowMusic" if a["flowmusic_primary"] else ""
        md.append(f"| {a['account']}{star} | {a['plan']} | {a['gflow_live_credits']}/{a['monthly_flow_credits']} | {a['gflow_profile']} ({a['gflow_status']}) | {a['chrome_profile']} | {a['colab_slots']} |")
    md += ["", "| ElevenLabs key | Account | Remaining chars |", "|---|---|---|"]
    for e in pool["elevenlabs"]:
        md.append(f"| {e.get('env_var')} | {e.get('account')} | {e.get('remaining_chars')} |")
    ACCOUNT_POOL_MD_PATH.write_text("\n".join(md) + "\n", encoding="utf-8")
    if shutil.which("rclone"):
        for p in (ACCOUNT_POOL_PATH, ACCOUNT_POOL_MD_PATH):
            subprocess.run(["rclone", "copy", str(p), ACCOUNT_POOL_DRIVE], capture_output=True, timeout=60)


def print_status_report() -> int:
    live_agy = probe_live_antigravity_quota()
    if live_agy:
        update_agy_usage_ledger(live_agy)
        snapshot_active_agy_profile(live_quota=live_agy)

    vaulted = list_vaulted_agy_profiles()
    routing = load_json(ROUTING_PATH, {})

    print("=== 1. Antigravity AI Reasoning Quota & Vault ===")
    if live_agy:
        print(
            f"  Active Signed-In Account : {live_agy['account']} ({live_agy['email']}) [{live_agy['tier_name']}]\n"
            f"  5-Hour Rolling Remaining : {live_agy['agy_5h_pct_left']}%  (resets {live_agy.get('agy_5h_reset_iso') or 'rolling'})\n"
            f"  Weekly Window Remaining  : {live_agy['agy_weekly_pct_left']}%  (resets {live_agy.get('agy_weekly_reset_iso') or 'weekly'})\n"
            f"  Auto-Switch Threshold    : <= {routing.get('thresholds', {}).get('agy_min_pct', 5.0)}% remaining"
        )
    else:
        print("  Antigravity Desktop Language Server not currently running.")

    print(f"\n  Vaulted Antigravity Profiles ({len(vaulted)} saved in ~/.gemini/antigravity_profiles/):")
    for v in vaulted:
        marker = "★ ACTIVE" if (live_agy and v["account"] == live_agy.get("account")) else "  ready "
        print(
            f"    {marker} | {v['account']:<14} | {v['plan']:<5} | 5h: {str(v['agy_5h_pct_left'])+'%':<7} | "
            f"Wk: {str(v['agy_weekly_pct_left'])+'%':<7} | {v['email']}"
        )
    missing = [a["name"] for a in KNOWN_GOOGLE_ACCOUNTS[:4] if a["name"].lower() not in {v["account"] for v in vaulted}]
    if missing:
        print(f"    [Tip] To enroll remaining paid accounts into 1-ms auto-rotation, sign in once to: {', '.join(missing)}")
        print("          (The guardian auto-captures every account into the vault the moment you sign in!)")

    print("\n=== 2. Tool & Production Account Routing (~/.gemini/agent_routing.json) ===")
    print(f"  Auto-Failover     : {routing.get('auto_failover', True)}")
    print(f"  Visual CLI (gflow): {routing.get('visual_cli_profile')}  (switches proactively at <= {routing.get('thresholds', {}).get('gflow_min_credits', 15)} credits)")
    print(f"  Web Video Primary : {routing.get('web_video_primary')}  (priority: {routing.get('web_video_priority')})")
    print(f"  ElevenLabs Slot   : {routing.get('voice_slot')} ({routing.get('active_elevenlabs_env', 'auto')})")
    print(f"  YouTube GCP Quota : {routing.get('youtube_gcp_project')}")
    print(f"  Last Auto-Heal    : {routing.get('last_auto_heal')}")
    if routing.get("last_agy_switch"):
        print(f"  Last AGY Switch   : {routing.get('last_agy_switch')}")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Proactive Multi-Account AI Quota Guardian & Switcher")
    sub = parser.add_subparsers(dest="cmd")

    sub.add_parser("status", help="Show live Antigravity quota, vaulted profiles, and tool routing")

    p_chk = sub.add_parser("check", help="Run proactive pre-limit check and auto-switch accounts near exhaustion")
    p_chk.add_argument("--agy-min-pct", type=float, default=5.0, help="Switch Antigravity account at <= this % left (default: 5.0)")
    p_chk.add_argument("--gflow-min-credits", type=int, default=15, help="Switch gflow profile at <= this many credits (default: 15)")
    p_chk.add_argument("--el-min-pct", type=float, default=5.0, help="Switch ElevenLabs slot at <= this % left (default: 5.0)")
    p_chk.add_argument("--no-relaunch-agy", action="store_true", help="Stage Antigravity credentials on disk without restarting idle App")
    p_chk.add_argument("--skip-gflow-probe", action="store_true", help="Use cached status.json gflow balances instead of live headless probe")
    p_chk.add_argument("--json", action="store_true", help="Print JSON output")

    p_save = sub.add_parser("save", help="Snapshot currently signed-in Antigravity account into profile vault")
    p_save.add_argument("name", nargs="?", default=None, help="Optional profile alias (auto-detected from OAuth email if omitted)")

    p_sw = sub.add_parser("switch-agy", help="Switch active Antigravity account to a vaulted profile")
    p_sw.add_argument("name", help="Target vaulted account name (e.g. shishyan, nagaraj957, sashanaga, gurukuladesam)")
    p_sw.add_argument("--force", action="store_true", help="Switch immediately even if a conversation WAL was modified in last 45s")
    p_sw.add_argument("--relaunch-app", action="store_true", help="Gracefully relaunch Antigravity Desktop App to pick up new profile immediately")

    args = parser.parse_args()
    cmd = args.cmd or "status"

    if cmd == "status":
        return print_status_report()

    if cmd == "save":
        live = probe_live_antigravity_quota()
        if live:
            update_agy_usage_ledger(live)
        saved = snapshot_active_agy_profile(explicit_name=args.name, live_quota=live)
        if not saved:
            print("ERROR: Could not find a valid signed-in Antigravity OAuth token at ~/.gemini/jetski-standalone-oauth-token", file=sys.stderr)
            return 1
        print(f"Saved active Antigravity account into vault: ~/.gemini/antigravity_profiles/{saved}/")
        return 0

    if cmd == "switch-agy":
        res = switch_antigravity_profile(args.name, force=args.force, relaunch_app=args.relaunch_app)
        print(json.dumps(res, indent=2, ensure_ascii=False))
        return 0 if res.get("ok") else 1

    if cmd == "check":
        lock_fh = open("/tmp/ai_quota_guardian.lock", "w")
        try:
            fcntl.flock(lock_fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print("Another ai_quota_guardian check is already running; exiting.")
            return 0

        res = run_proactive_quota_check(
            agy_min_pct=args.agy_min_pct,
            gflow_min_credits=args.gflow_min_credits,
            el_min_pct=args.el_min_pct,
            relaunch_agy_when_idle=not args.no_relaunch_agy,
            probe_gflow_live=not args.skip_gflow_probe,
        )
        try:
            publish_account_pool_registry(res)
        except Exception as exc:  # never let registry publishing break the guardian
            log_event("account_pool_publish_error", str(exc)[:200])
        if args.json:
            print(json.dumps(res, indent=2, ensure_ascii=False))
        else:
            print(f"[{res['checked_at_ist']}] Quota Guardian check complete.")
            if res["antigravity_live"]:
                al = res["antigravity_live"]
                print(f"  Antigravity ({al['account']}): 5h={al['agy_5h_pct_left']}% left, weekly={al['agy_weekly_pct_left']}% left")
            for act in res["actions_taken"]:
                print(f"  [SWITCHED] {act}")
            for w in res["warnings"]:
                print(f"  [NOTICE]   {w}")
            if not res["actions_taken"] and not res["warnings"]:
                print("  All active accounts are healthy above thresholds.")
        return 0

    return 0


if __name__ == "__main__":
    raise SystemExit(main())

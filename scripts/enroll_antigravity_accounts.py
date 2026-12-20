#!/usr/bin/env python3
"""
scripts/enroll_antigravity_accounts.py

Enrolls remaining un-vaulted accounts (`shishyan@gmail.com` -> Profile 2, `sashanaga@gmail.com` -> Profile 3)
via `agy login` + GNOME Keyring capture, records each account's live `agy usage --json` 5h/weekly quota,
and restores the active healthy session (`gurukuladesam`) at the end.
"""

from __future__ import annotations

import json
import os
import stat
import subprocess
import sys
import tempfile
import urllib.parse
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPT_DIR))

from ai_quota_guardian import (  # noqa: E402
    AGY_USAGE_PATH,
    CRED_SCOPE_PATH,
    JETSKI_TOKEN_PATH,
    VAULT_DIR,
    _iso_to_epoch_ms,
    account_name_for_email,
    list_vaulted_agy_profiles,
    load_json,
    now_ist_iso,
    probe_live_antigravity_quota,
    read_cli_keyring_token,
    save_json_atomic,
    snapshot_active_agy_profile,
    update_agy_usage_ledger,
    write_cli_keyring_token,
)
from serve_local import enrich_desktop_env  # noqa: E402

TARGETS = [
    ("shishyan", "shishyan@gmail.com", "Profile 2"),
    ("nagaraj957", "nagaraj957@gmail.com", "Default"),
    ("sashanaga", "sashanaga@gmail.com", "Profile 3"),
]


def probe_cli_usage_for_current_keyring(acct: str) -> None:
    try:
        proc = subprocess.run(
            ["/home/shishyan/.local/bin/agy", "usage", "--json"],
            capture_output=True,
            text=True,
            timeout=20,
        )
        d = json.loads((proc.stdout or "").strip())
        groups = ((d.get("command") or {}).get("data") or {}).get("groups") or []
        wk_pct, h5_pct, wk_res, h5_res = None, None, None, None
        for g in groups:
            if "gemini" in str(g.get("name") or "").lower():
                for b in g.get("buckets") or []:
                    if b.get("id") == "gemini-weekly":
                        wk_pct = round(float(b.get("remaining_fraction", 0.0)) * 100.0, 1)
                        wk_res = _iso_to_epoch_ms(b.get("reset_time"))
                    elif b.get("id") == "gemini-5h":
                        if b.get("disabled"):
                            h5_pct = 0.0 if (wk_pct == 0.0) else 100.0
                        else:
                            h5_pct = round(float(b.get("remaining_fraction", 1.0)) * 100.0, 1)
                        h5_res = _iso_to_epoch_ms(b.get("reset_time"))
        if wk_pct is not None:
            u = load_json(AGY_USAGE_PATH, {})
            entry = dict(u.get(acct) or {})
            entry["agy_weekly_pct_left"] = wk_pct
            entry["agy_5h_pct_left"] = h5_pct if h5_pct is not None else wk_pct
            if wk_res:
                entry["agy_weekly_reset_ms"] = wk_res
            if h5_res:
                entry["agy_5h_reset_ms"] = h5_res
            entry["synced_at_ist"] = now_ist_iso()
            u[acct] = entry
            save_json_atomic(AGY_USAGE_PATH, u)
            print(f"[Enroll] Live quota for '{acct}': 5h={entry['agy_5h_pct_left']}% left, weekly={wk_pct}% left", flush=True)
    except Exception as exc:
        print(f"[Enroll] Note: could not read usage JSON for '{acct}': {exc}", flush=True)


def enroll_one(acct: str, email: str, chrome_profile: str, desktop_env: dict[str, str]) -> bool:
    print(f"\n[Enroll] Opening Chrome ({chrome_profile} -> {email}) for '{acct}'...", flush=True)
    enc_email = urllib.parse.quote(email)
    with tempfile.NamedTemporaryFile("w", suffix=".sh", delete=False) as tf:
        helper_path = Path(tf.name)
        tf.write(
            "#!/usr/bin/env bash\n"
            'URL="$1"\n'
            'URL="${URL/prompt=consent/prompt=select_account%20consent}"\n'
            'if [[ "$URL" == *"accounts.google.com"* ]] && [[ "$URL" != *"login_hint="* ]]; then\n'
            f'  URL="${{URL}}&login_hint={enc_email}"\n'
            "fi\n"
            f'nohup /usr/bin/google-chrome --profile-directory="{chrome_profile}" --new-window "$URL" >/dev/null 2>&1 &\n'
            "exit 0\n"
        )
    helper_path.chmod(helper_path.stat().st_mode | stat.S_IEXEC)

    env = dict(desktop_env)
    env["BROWSER"] = str(helper_path)

    try:
        proc = subprocess.Popen(
            ["/home/shishyan/.local/bin/agy", "login"],
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
        )
        try:
            out, _ = proc.communicate(timeout=240)
        except subprocess.TimeoutExpired:
            proc.kill()
            print(f"[Enroll] Timed out waiting 240s for '{acct}' sign-in.", flush=True)
            return False

        if proc.returncode != 0:
            print(f"[Enroll] Failed for '{acct}' (rc={proc.returncode}): {(out or '').strip()[:200]}", flush=True)
            return False

        saved = snapshot_active_agy_profile(explicit_name=acct, prefer_keyring=True)
        raw_kr = read_cli_keyring_token()
        actual_email = json.loads(raw_kr).get("id_token_email") if raw_kr else "unknown"
        print(f"[Enroll] SUCCESS: Vaulted '{saved}' (signed in as {actual_email}) into {VAULT_DIR / (saved or acct)}/", flush=True)
        if saved:
            probe_cli_usage_for_current_keyring(saved)
        return saved == acct
    finally:
        helper_path.unlink(missing_ok=True)


def main() -> int:
    import argparse

    ap = argparse.ArgumentParser(description="Enroll workspace Google accounts into Antigravity OAuth Vault.")
    ap.add_argument("--account", default=None, help="Enroll a single specific account (e.g. shishyan, sashanaga, nagaraj957)")
    args = ap.parse_args()

    live = probe_live_antigravity_quota()
    if live:
        update_agy_usage_ledger(live)
    orig_acct = snapshot_active_agy_profile(live_quota=live, prefer_keyring=False) or "gurukuladesam"
    orig_tok_text = JETSKI_TOKEN_PATH.read_text(encoding="utf-8") if JETSKI_TOKEN_PATH.exists() else None
    orig_scope_bytes = CRED_SCOPE_PATH.read_bytes() if CRED_SCOPE_PATH.exists() else None

    if args.account:
        req = args.account.strip().lower()
        todo = [t for t in TARGETS if t[0] == req]
        if not todo:
            email = f"{req}@gmail.com"
            todo = [(req, email, "Default")]
    else:
        already = {v["account"] for v in list_vaulted_agy_profiles()}
        todo = [t for t in TARGETS if t[0] not in already]
        if not todo:
            print("All 4 paid accounts are already enrolled in ~/.gemini/antigravity_profiles/!")
            return 0

    desktop_env = enrich_desktop_env()
    try:
        for acct, email, cprof in todo:
            # Re-check in case user picked another account in chooser and vaulted it
            if acct in {v["account"] for v in list_vaulted_agy_profiles()}:
                continue
            ok = enroll_one(acct, email, cprof, desktop_env)
            if not ok and acct not in {v["account"] for v in list_vaulted_agy_profiles()}:
                print(f"[Enroll] Note: expected '{email}' for '{acct}'; retrying '{acct}' once with account chooser...", flush=True)
                enroll_one(acct, email, cprof, desktop_env)
    finally:
        if orig_tok_text is not None:
            tmp = JETSKI_TOKEN_PATH.with_suffix(".restore.tmp")
            tmp.write_text(orig_tok_text, encoding="utf-8")
            os.chmod(tmp, 0o600)
            tmp.replace(JETSKI_TOKEN_PATH)
            write_cli_keyring_token(orig_tok_text)
        if orig_scope_bytes is not None:
            tmp_s = CRED_SCOPE_PATH.with_suffix(".restore.tmp")
            tmp_s.write_bytes(orig_scope_bytes)
            os.chmod(tmp_s, 0o600)
            tmp_s.replace(CRED_SCOPE_PATH)
        print(f"\n[Enroll] Restored active healthy session '{orig_acct}' across App + CLI.", flush=True)

    for v in list_vaulted_agy_profiles():
        print(f"  ✓ Vaulted: {v['account']:<14} ({v['plan']}) | 5h: {v['agy_5h_pct_left']}% | Wk: {v['agy_weekly_pct_left']}% | {v['email']}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

const LOCAL_EL_KEYS_STORAGE = "usage_dashboard_elevenlabs_keys_v1";
const LOCAL_GEMINI_KEYS_STORAGE = "usage_dashboard_gemini_keys_v1";
const LOCAL_GEMINI_PLANS_STORAGE = "usage_dashboard_gemini_plans_v1";
const LOCAL_AGY_TIMERS_STORAGE = "usage_dashboard_agy_timers_v1";
const LOCAL_WEEKLY_OVERRIDES_STORAGE = "usage_dashboard_weekly_overrides_v1";
const GEMINI_PLAN_META = {
  Ultra: { label: "Ultra (₹6,500)", monthly: 25000, weeklyBudget: 6250, veoWeeklyLimit: 20, reset: "5h rolling", resetHours: 5, badge: "pill-violet" },
  Pro: { label: "Pro", monthly: 1000, weeklyBudget: 250, veoWeeklyLimit: 20, reset: "5h rolling", resetHours: 5, badge: "pill-teal" },
  Free: { label: "Free", monthly: 100, weeklyBudget: 25, veoWeeklyLimit: 5, reset: "Weekly (7d)", resetHours: 168, badge: "pill-ok" },
};
const LOCAL_BRIDGE_BASE = "http://127.0.0.1:8787";
const LOCAL_BRIDGE_URL = `${LOCAL_BRIDGE_BASE}/api/status`;

const setHtml = (id, html) => {
  const el = document.getElementById(id);
  if (el) el.innerHTML = html;
};
const setText = (id, txt) => {
  const el = document.getElementById(id);
  if (el) el.textContent = txt;
};

let livePollMs = 3600000;
let pollTimerId = null;

const TEAL = "#0d9488";
const GREEN = "#16a34a";
const VIOLET = "#7c3aed";
const RED = "#e11d48";

let currentData = null;
let currentTab = "overview";
let currentQuery = "";
const charts = {};

const fmtNum = (n) => (n == null ? "—" : Number(n).toLocaleString("en-US"));

const fmtBytes = (bytes) => {
  if (bytes == null) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let val = Number(bytes);
  let i = 0;
  while (val >= 1024 && i < units.length - 1) {
    val /= 1024;
    i += 1;
  }
  return `${val.toFixed(i >= 3 ? 2 : 1)} ${units[i]}`;
};

const pillClass = (status) => {
  const s = String(status || "").toLowerCase();
  if (["ok", "available", "active", "ready", "idle", "configured"].includes(s)) return "pill-ok";
  if (["partial", "quota_exceeded", "exhausted"].includes(s)) return "pill-teal";
  return "pill-violet";
};

function acctBadge(nameOrEmail) {
  const raw = String(nameOrEmail || "ACC").replace(/^@/, "").trim().toUpperCase();
  const code = raw.slice(0, 3);
  const colorMap = {
    GUR: "acct-green",
    SHI: "acct-teal",
    SAS: "acct-violet",
    NAG: "acct-teal",
    INF: "acct-violet",
    KAR: "acct-green",
    LOT: "acct-teal",
    TAM: "acct-green",
  };
  const cls = colorMap[code] || "acct-teal";
  return `<span class="acct-badge ${cls}">${code}</span>`;
}

function showAlert(msg, timeoutMs = 6000) {
  const el = document.getElementById("alert-banner");
  el.textContent = msg;
  el.classList.remove("hidden");
  if (timeoutMs > 0) setTimeout(() => el.classList.add("hidden"), timeoutMs);
}

let authWatchTimer = null;

function watchAccountReauth(targetName) {
  if (authWatchTimer) clearInterval(authWatchTimer);
  let ticks = 0;
  authWatchTimer = setInterval(async () => {
    ticks += 1;
    if (ticks > 36) {
      clearInterval(authWatchTimer);
      authWatchTimer = null;
      return;
    }
    try {
      const r = await fetch(`${LOCAL_BRIDGE_URL}?t=${Date.now()}`, { cache: "no-store" });
      if (!r.ok) return;
      const d = await r.json();
      const ws = ((d.google || {}).gemini_api || {}).workspace_accounts || [];
      const acct = ws.find((a) => String(a.name || "").toLowerCase() === String(targetName || "").toLowerCase());
      if (acct && acct.authenticated) {
        clearInterval(authWatchTimer);
        authWatchTimer = null;
        await renderAll(d);
        showAlert(`✅ '${targetName}' re-authenticated! Live balance: ${fmtNum(acct.remaining_credits)} credits.`, 10000);
      }
    } catch {
      // ignore transient poll error
    }
  }, 5000);
}

async function triggerFix(type, target, fallbackCmd) {
  if (type === "elevenlabs") {
    document.getElementById("el-modal").showModal();
    return;
  }
  showAlert(`Opening desktop auth for ${target}…`, 0);
  try {
    const res = await fetch(`${LOCAL_BRIDGE_BASE}/api/fix`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type, target }),
    });
    const d = await res.json();
    showAlert(d.message || "Auth window opened.", 15000);
    if (d.ok && d.action === "browser_login") {
      watchAccountReauth(target);
    } else if (d.ok && d.action === "renewed") {
      const sRes = await fetch(`${LOCAL_BRIDGE_URL}?t=${Date.now()}`);
      if (sRes.ok) await renderAll(await sRes.json());
    }
  } catch {
    showAlert(
      `Browser blocked loopback or bridge offline — click "Allow" on Chrome's Local Network prompt (or open http://127.0.0.1:8787/ directly), or run: ${fallbackCmd}`,
      14000
    );
  }
}
window.triggerFix = triggerFix;

function getBrowserElKeys() {
  try {
    return JSON.parse(localStorage.getItem(LOCAL_EL_KEYS_STORAGE) || "[]");
  } catch {
    return [];
  }
}

function saveBrowserElKeys(list) {
  localStorage.setItem(LOCAL_EL_KEYS_STORAGE, JSON.stringify(list));
}

function getBrowserGeminiKeys() {
  try {
    return JSON.parse(localStorage.getItem(LOCAL_GEMINI_KEYS_STORAGE) || "[]");
  } catch {
    return [];
  }
}

function saveBrowserGeminiKeys(list) {
  localStorage.setItem(LOCAL_GEMINI_KEYS_STORAGE, JSON.stringify(list));
}

function getGeminiPlanOverrides() {
  try {
    return JSON.parse(localStorage.getItem(LOCAL_GEMINI_PLANS_STORAGE) || "{}");
  } catch {
    return {};
  }
}

function setGeminiPlanOverride(accountName, plan) {
  const map = getGeminiPlanOverrides();
  map[accountName] = plan;
  localStorage.setItem(LOCAL_GEMINI_PLANS_STORAGE, JSON.stringify(map));
  if (currentData) renderAll(currentData);
}
window.setGeminiPlanOverride = setGeminiPlanOverride;

function getAgyTimers() {
  try {
    return JSON.parse(localStorage.getItem(LOCAL_AGY_TIMERS_STORAGE) || "{}");
  } catch {
    return {};
  }
}

function startAgyTimer(accountName, hours) {
  const map = getAgyTimers();
  map[accountName] = Date.now() + hours * 3600 * 1000;
  localStorage.setItem(LOCAL_AGY_TIMERS_STORAGE, JSON.stringify(map));
  if (currentData) renderAll(currentData);
}
window.startAgyTimer = startAgyTimer;

function clearAgyTimer(accountName) {
  const map = getAgyTimers();
  delete map[accountName];
  localStorage.setItem(LOCAL_AGY_TIMERS_STORAGE, JSON.stringify(map));
  if (currentData) renderAll(currentData);
}
window.clearAgyTimer = clearAgyTimer;

function switchTab(tabName) {
  document.querySelectorAll(".tab[data-tab]").forEach((b) => b.classList.toggle("active", b.dataset.tab === tabName));
  currentTab = tabName;
  applyTabVisibility();
  window.scrollTo({ top: 0, behavior: "smooth" });
}
window.switchTab = switchTab;

async function switchAccount(targetType, targetValue) {
  showAlert(`Switching ${targetType} → ${targetValue}…`, 0);
  try {
    const body = targetType === "auto_failover" ? { target_type: targetType, enabled: Boolean(targetValue) } : { target_type: targetType, target: targetValue };
    const res = await fetch(`${LOCAL_BRIDGE_BASE}/api/switch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const d = await res.json();
    if (d.status) await renderAll(d.status);
    showAlert(d.message || "Switched active account.", 6000);
  } catch {
    showAlert("Local bridge offline — start `python3 scripts/serve_local.py` to switch accounts from browser.", 8000);
  }
}
window.switchAccount = switchAccount;

function renderAgentRouter(data, elAccounts) {
  const ar = data.agent_routing || {};
  const ws = getWorkspaceGeminiAccounts(data);
  const gfProfiles = (data.gflow || {}).profiles || [];
  const projects = (data.google || {}).cloud_projects || [];
  const colab = (data.google || {}).google_colab || {};
  const sunoAccts = (data.flow_music || {}).suno_accounts || [];

  const autoBtn = document.getElementById("btn-toggle-autofailover");
  if (autoBtn) {
    const on = Boolean(ar.auto_failover !== false);
    autoBtn.textContent = on ? "⚡ Auto-Failover: ON" : "Auto-Failover: OFF";
    autoBtn.className = on ? "btn btn-sm btn-primary" : "btn btn-sm btn-secondary";
    autoBtn.onclick = () => switchAccount("auto_failover", !on);
  }

  const stages = ar.autonomy_stages || [];
  const readyStages = stages.filter((s) => s.status === "ready").length;
  const rPill = document.getElementById("routing-summary-pill");
  if (rPill) {
    rPill.className = `pill ${readyStages === stages.length && stages.length ? "pill-ok" : "pill-teal"}`;
    rPill.textContent = stages.length ? `${readyStages}/${stages.length} stages ready${ar.last_auto_heal ? " · Auto-healed" : ""}` : "Ready";
  }

  const visSel = ar.visual_cli_profile || ar.recommended_visual_cli || "sashanaga";
  const webSel = ar.web_video_primary || ar.recommended_web_video || "gurukuladesam";
  const fmSel = ar.flowmusic_account || "gurukuladesam";
  const voiceSel = ar.voice_slot || "auto";
  const ytSel = ar.youtube_gcp_project || (projects[0] && projects[0].project_id) || "";

  const cliOpts = (gfProfiles.length ? gfProfiles : ws.map((a) => ({ profile: a.name, authenticated: a.authenticated, credits: a.remaining_credits })))
    .map((p) => `<option value="${p.profile}" ${p.profile === visSel ? "selected" : ""}>${p.profile} (${p.authenticated ? `${fmtNum(p.credits)} cr` : "needs auth"})</option>`)
    .join("");
  const webOpts = ws
    .slice(0, 4)
    .map((a) => `<option value="${a.name}" ${a.name === webSel ? "selected" : ""}>${a.name} (${a.weekly.veo_weekly_used}/${a.weekly.veo_weekly_limit} · ${a.weekly.veo_status})</option>`)
    .join("");
  const fmOpts = ws
    .map((a) => `<option value="${a.name}" ${a.name === fmSel ? "selected" : ""}>${a.name} (${a.chrome_profile_dir || "Chrome"})</option>`)
    .join("");
  const voiceOpts = [
    ["auto", `Auto (${fmtNum((data.elevenlabs || {}).total_remaining_chars)} chars)`],
    ["primary", `Primary (${fmtNum((elAccounts[0] || {}).remaining_chars)} chars)`],
    ["secondary", `Secondary (${fmtNum((elAccounts[1] || {}).remaining_chars)} chars)`],
  ]
    .map(([v, lbl]) => `<option value="${v}" ${v === voiceSel ? "selected" : ""}>${lbl}</option>`)
    .join("");
  const ytOpts = projects.length
    ? projects.map((p) => `<option value="${p.project_id}" ${p.project_id === ytSel ? "selected" : ""}>${p.project_id} (${p.status})</option>`).join("")
    : `<option value="">No GCP projects</option>`;

  const activeSessions = colab.active_sessions || [];
  const stopGpuBtns = activeSessions
    .map((s) => `<button class="btn btn-fix" onclick="triggerFix('colab_stop','${s.endpoint || s.alias}','colab stop -s ${s.endpoint || s.alias}')">⏹ Stop ${s.hardware || "GPU"}</button>`)
    .join("");

  const cards = [
    {
      title: "Visual & Image CLI (gflow)",
      stageStatus: (gfProfiles.find((p) => p.profile === visSel)?.credits || 0) > 0 ? "ready" : "degraded",
      badge: visSel,
      selectHtml: `<select class="router-select" onchange="switchAccount('visual_cli', this.value)">${cliOpts}</select>`,
      btnHtml: `<button class="btn btn-secondary btn-xs" onclick="triggerFix('gflow','${visSel}','gflow auth login --profile ${visSel}')">🔑 Auth</button>`,
      note: ar.last_auto_heal || `Recommended: ${ar.recommended_visual_cli || visSel}`,
    },
    {
      title: "Web Video Animator (:98)",
      stageStatus: (ws.find((a) => a.name === webSel)?.weekly?.veo_status === "ready") ? "ready" : "degraded",
      badge: webSel,
      selectHtml: `<select class="router-select" onchange="switchAccount('web_video', this.value)">${webOpts}</select>`,
      btnHtml: `<button class="btn btn-secondary btn-xs" onclick="triggerFix('gemini_web','${webSel}','google-chrome gemini.google.com')">🔑 Auth Web</button>`,
      note: `Recommended next: ${ar.recommended_web_video || "—"}`,
    },
    {
      title: "Long-Form Music Video Studio",
      stageStatus: "ready",
      badge: fmSel,
      selectHtml: `<select class="router-select" onchange="switchAccount('flowmusic', this.value)">${fmOpts}</select>`,
      btnHtml: `<button class="btn btn-secondary btn-xs" onclick="triggerFix('flowmusic','${fmSel}','google-chrome flowmusic.app')">🔑 Auth Studio</button>`,
      note: `Suno ready: ${sunoAccts.length} accounts · 4-stem WAVs`,
    },
    {
      title: "Voice Synthesis (TTS Pool)",
      stageStatus: ((data.elevenlabs || {}).total_remaining_chars || 0) > 5000 ? "ready" : "degraded",
      badge: voiceSel,
      selectHtml: `<select class="router-select" onchange="switchAccount('voice_slot', this.value)">${voiceOpts}</select>`,
      btnHtml: `<button class="btn btn-secondary btn-xs" onclick="document.getElementById('el-modal')?.showModal()">+ Key</button>`,
      note: `Primary resets ${(elAccounts[0] || {}).reset_ist || "—"}`,
    },
    {
      title: "GPU Render Compute (Colab)",
      stageStatus: (colab.compute_units_balance || 0) > 5 ? "ready" : "degraded",
      badge: `${colab.compute_units_balance ?? "—"} CU`,
      selectHtml: `<span class="weekly-main" style="flex:1;">${colab.primary_account || "shishyan@gmail.com"}</span>`,
      btnHtml: stopGpuBtns || `<span class="pill pill-sm pill-ok">${colab.active_assignments || 0} active</span>`,
      note: `Burn: ${colab.usage_rate_per_hr || 0}/hr · ~${colab.est_hours_remaining ?? "—"}h left`,
    },
    {
      title: "Channel Publishing (OAuth Pool)",
      stageStatus: projects.some((p) => !p.is_exhausted) ? "ready" : "blocked",
      badge: ytSel ? ytSel.slice(-6) : "none",
      selectHtml: `<select class="router-select" onchange="switchAccount('youtube_project', this.value)">${ytOpts}</select>`,
      btnHtml: ytSel ? `<button class="btn btn-secondary btn-xs" onclick="triggerFix('youtube_token','${ytSel}','quota_rotator.py --authorize --project ${ytSel}')">🔑 OAuth</button>` : "",
      note: `${projects.filter((p) => !p.is_exhausted).length}/${projects.length} quota projects ready`,
    },
  ];

  setHtml(
    "agent-router-grid",
    cards
      .map(
        (c) => `
      <div class="router-card stage-${c.stageStatus}">
        <div class="card-top">
          <span class="card-title" style="font-size:0.84rem;">${c.title}</span>
          <span class="pill pill-sm ${pillClass(c.stageStatus === "ready" ? "ok" : c.stageStatus === "blocked" ? "error" : "partial")}">${c.badge}</span>
        </div>
        <div class="router-controls">${c.selectHtml}${c.btnHtml}</div>
        <div class="weekly-sub">${c.note}</div>
      </div>`
      )
      .join("")
  );
}

function renderAgyTimerCell(accountName, plan) {
  const meta = GEMINI_PLAN_META[plan] || GEMINI_PLAN_META.Free;
  const timers = getAgyTimers();
  const targetMs = timers[accountName];
  if (targetMs && targetMs > Date.now()) {
    const diffMin = Math.ceil((targetMs - Date.now()) / 60000);
    const hrs = Math.floor(diffMin / 60);
    const mins = diffMin % 60;
    const label = hrs >= 24 ? `${Math.floor(hrs / 24)}d ${hrs % 24}h` : `${hrs}h ${mins}m`;
    return `<span class="pill pill-violet">⏳ ${label}</span> <button class="btn btn-sm btn-secondary" style="padding:2px 6px;" onclick="clearAgyTimer('${accountName}')">✕</button>`;
  }
  const btnText = meta.resetHours === 5 ? "▶ Start 5h" : "▶ Start 7d";
  return `<span class="pill pill-ok">Ready</span> <button class="btn btn-sm btn-secondary" style="padding:2px 6px;" onclick="startAgyTimer('${accountName}', ${meta.resetHours})">${btnText}</button>`;
}

function formatCountdown(targetEpochMs) {
  if (!targetEpochMs || targetEpochMs <= Date.now()) return "Resetting…";
  const diffSec = Math.max(0, Math.floor((targetEpochMs - Date.now()) / 1000));
  const days = Math.floor(diffSec / 86400);
  const hrs = Math.floor((diffSec % 86400) / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  const secs = diffSec % 60;
  if (days >= 1) return `${days}d ${hrs}h ${mins}m`;
  if (hrs >= 1) return `${hrs}h ${mins}m ${secs}s`;
  return `${mins}m ${secs}s`;
}

function getWeeklyOverrides() {
  try {
    return JSON.parse(localStorage.getItem(LOCAL_WEEKLY_OVERRIDES_STORAGE) || "{}");
  } catch {
    return {};
  }
}

function saveWeeklyOverrideLocal(accountName, entry) {
  const map = getWeeklyOverrides();
  map[accountName] = entry;
  localStorage.setItem(LOCAL_WEEKLY_OVERRIDES_STORAGE, JSON.stringify(map));
}

function openWeeklyModal(accountName) {
  const ws = currentData ? getWorkspaceGeminiAccounts(currentData) : [];
  const acct = ws.find((a) => a.name === accountName);
  const w = (acct && acct.weekly) || {};
  setText("weekly-modal-title", `Calibrate Weekly & 5h Limits — ${accountName}`);
  const setVal = (id, v) => {
    const el = document.getElementById(id);
    if (el) el.value = v == null ? "" : String(v);
  };
  setVal("weekly-acct-name", accountName);
  setVal("weekly-veo-used", w.veo_weekly_used ?? 0);
  setVal("weekly-veo-limit", w.veo_weekly_limit ?? 20);
  setVal("weekly-agy-w-pct", w.agy_weekly_pct_left ?? "");
  setVal("weekly-agy-w-hrs", w.agy_weekly_reset_ms ? Math.max(0, (w.agy_weekly_reset_ms - Date.now()) / 3600000).toFixed(1) : "");
  setVal("weekly-agy-5-pct", w.agy_5h_pct_left ?? "");
  setVal("weekly-agy-5-hrs", w.agy_5h_reset_ms ? Math.max(0, (w.agy_5h_reset_ms - Date.now()) / 3600000).toFixed(1) : "");
  const dlg = document.getElementById("weekly-modal");
  if (dlg) dlg.showModal();
}
window.openWeeklyModal = openWeeklyModal;

function getWorkspaceGeminiAccounts(data) {
  const g = data.google || {};
  const gem = g.gemini_api || {};
  const gfProfiles = (data.gflow || {}).profiles || [];
  const gfByName = Object.fromEntries(gfProfiles.map((p) => [String(p.profile || "").toLowerCase(), p]));
  const overrides = getGeminiPlanOverrides();
  const weeklyOvMap = getWeeklyOverrides();
  const defaultResetMs = gem.weekly_reset_epoch_ms || (Date.now() + 5 * 86400 * 1000);
  const defaultResetIst = gem.weekly_reset_ist || "Mon 00:00 IST";

  const baseList = (gem.workspace_accounts && gem.workspace_accounts.length)
    ? gem.workspace_accounts
    : (g.google_colab?.accounts || []).map((a) => {
        const gf = gfByName[String(a.name || "").toLowerCase()];
        return {
          name: a.name,
          email: a.email,
          role: a.role,
          plan: "Free",
          monthly_credits: 100,
          remaining_credits: gf && gf.authenticated ? gf.credits : null,
          authenticated: Boolean(gf && gf.authenticated),
          status: gf && gf.authenticated ? "ok" : (gf?.status || "not_linked"),
        };
      });

  return baseList.map((a) => {
    const plan = overrides[a.name] || a.plan || "Free";
    const meta = GEMINI_PLAN_META[plan] || GEMINI_PLAN_META.Free;
    const monthly = meta.monthly;
    const rem = a.remaining_credits;
    const used = rem != null ? Math.max(0, monthly - Number(rem)) : null;
    const pct = used != null && monthly > 0 ? Number(((used / monthly) * 100).toFixed(1)) : null;

    const srvW = a.weekly || {};
    const locW = weeklyOvMap[a.name] || {};
    const veoUsed = locW.veo_weekly_used != null ? Number(locW.veo_weekly_used) : Number(srvW.veo_weekly_used || 0);
    const veoLimit = locW.veo_weekly_limit != null ? Number(locW.veo_weekly_limit) : Number(srvW.veo_weekly_limit || meta.veoWeeklyLimit);
    const veoRem = Math.max(0, veoLimit - veoUsed);
    const veoPct = veoLimit > 0 ? Number(((veoUsed / veoLimit) * 100).toFixed(1)) : 0;
    let veoStatus = srvW.veo_status || (a.authenticated ? "ready" : "idle");
    if (veoLimit > 0 && veoUsed >= veoLimit) veoStatus = "limit_reached";

    const weekly = {
      week_id: srvW.week_id || "current",
      weekly_credit_budget: srvW.weekly_credit_budget || meta.weeklyBudget,
      gflow_images_7d: Number(srvW.gflow_images_7d || 0),
      gflow_videos_7d: Number(srvW.gflow_videos_7d || 0),
      gflow_ops_7d: Number(srvW.gflow_ops_7d || 0),
      gflow_ops_5h: Number(srvW.gflow_ops_5h || 0),
      last_active_ist: srvW.last_active_ist || null,
      veo_weekly_used: veoUsed,
      veo_weekly_limit: veoLimit,
      veo_weekly_remaining: veoRem,
      veo_weekly_pct: veoPct,
      veo_status: veoStatus,
      agy_weekly_pct_left: locW.agy_weekly_pct_left != null ? locW.agy_weekly_pct_left : srvW.agy_weekly_pct_left,
      agy_5h_pct_left: locW.agy_5h_pct_left != null ? locW.agy_5h_pct_left : srvW.agy_5h_pct_left,
      agy_weekly_reset_ms: locW.agy_weekly_reset_ms || srvW.agy_weekly_reset_ms || defaultResetMs,
      agy_5h_reset_ms: locW.agy_5h_reset_ms || srvW.agy_5h_reset_ms || null,
      weekly_reset_ist: srvW.weekly_reset_ist || defaultResetIst,
      weekly_reset_epoch_ms: srvW.weekly_reset_epoch_ms || defaultResetMs,
    };

    return {
      ...a,
      plan,
      plan_label: meta.label,
      antigravity_reset: meta.reset,
      reset_hours: meta.resetHours,
      plan_badge: meta.badge,
      monthly_credits: monthly,
      used_credits: used,
      used_pct: pct,
      weekly,
    };
  });
}

function classifyGeminiAccount(a) {
  const rem = a.remaining_credits != null ? Number(a.remaining_credits) : null;
  const monthly = Number(a.monthly_credits || 100);
  const remPct = rem != null && monthly > 0 ? Number(((rem / monthly) * 100).toFixed(1)) : null;
  const timers = getAgyTimers();
  const hasCooldown = Boolean(timers[a.name] && timers[a.name] > Date.now());
  const w = a.weekly || {};
  const agyLow = (w.agy_5h_pct_left != null && Number(w.agy_5h_pct_left) <= 20) || (w.agy_weekly_pct_left != null && Number(w.agy_weekly_pct_left) <= 20);

  if (rem == null && !a.authenticated) {
    return { tier: "unlinked", rank: 3, isLow: false, remPct: null, rowCls: "row-unlinked", badgeHtml: `<span class="pill pill-violet">Not Linked</span>` };
  }
  if ((rem != null && (rem <= 55 || (remPct != null && remPct <= 5))) || hasCooldown) {
    return { tier: "critical", rank: 0, isLow: true, remPct, rowCls: "row-low", badgeHtml: `<span class="pill pill-bad">🔴 LOW (${remPct != null ? `${remPct}%` : "Cooldown"})</span>` };
  }
  if ((rem != null && (rem <= 150 || (remPct != null && remPct <= 15))) || agyLow) {
    return { tier: "low", rank: 1, isLow: true, remPct, rowCls: "row-low", badgeHtml: `<span class="pill pill-bad">🟠 LOW (${remPct != null ? `${remPct}%` : "Quota"})</span>` };
  }
  return { tier: "healthy", rank: 2, isLow: false, remPct, rowCls: "row-healthy", badgeHtml: `<span class="pill pill-ok">🟢 HEALTHY (${remPct != null ? `${remPct}%` : "OK"})</span>` };
}

async function fetchGeminiLive(apiKey, label) {
  const t0 = performance.now();
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?pageSize=100&key=${encodeURIComponent(apiKey)}`);
  const latencyMs = Math.round(performance.now() - t0);
  const tail = `...${apiKey.slice(-4)}`;
  if (!res.ok) {
    return {
      keyEntry: { label, key_tail: tail, status: "error", http_status: res.status, latency_ms: latencyMs, models_count: 0, browser_live: true },
      models: [],
    };
  }
  const d = await res.json();
  const rawModels = d.models || [];
  const categoryCounts = { gemini_2_5: 0, gemini_2_0: 0, imagen_veo: 0, embeddings: 0, other: 0 };
  const models = rawModels.map((m) => {
    const name = String(m.name || "").replace("models/", "");
    const low = name.toLowerCase();
    let cat = "other";
    if (low.includes("gemini-2.5")) cat = "gemini_2_5";
    else if (low.includes("gemini-2.0")) cat = "gemini_2_0";
    else if (low.includes("imagen") || low.includes("veo")) cat = "imagen_veo";
    else if (low.includes("embed")) cat = "embeddings";
    categoryCounts[cat] += 1;
    return {
      name,
      display_name: m.displayName || name,
      category: cat,
      input_token_limit: m.inputTokenLimit,
      output_token_limit: m.outputTokenLimit,
      methods: m.supportedGenerationMethods || [],
    };
  });
  return {
    keyEntry: { label, key_tail: tail, status: "ok", http_status: res.status, latency_ms: latencyMs, models_count: models.length, browser_live: true },
    models,
    categoryCounts,
  };
}

async function fetchElevenLabsSub(apiKey, label) {
  const res = await fetch("https://api.elevenlabs.io/v1/user/subscription", {
    headers: { "xi-api-key": apiKey },
  });
  if (!res.ok) {
    return { label, key_tail: `...${apiKey.slice(-4)}`, status: "error", error: `HTTP ${res.status}`, browser_live: true };
  }
  const d = await res.json();
  const used = Number(d.character_count || 0);
  const limit = Number(d.character_limit || 0);
  const rem = Math.max(0, limit - used);
  const pct = limit > 0 ? Number(((used / limit) * 100).toFixed(1)) : 0;
  const resetIst = d.next_character_count_reset_unix
    ? new Date(d.next_character_count_reset_unix * 1000).toLocaleString("en-IN", {
        timeZone: "Asia/Kolkata",
        dateStyle: "medium",
        timeStyle: "short",
      }) + " IST"
    : "—";
  return {
    label,
    key_tail: `...${apiKey.slice(-4)}`,
    status: "ok",
    tier: d.tier,
    used_chars: used,
    limit_chars: limit,
    remaining_chars: rem,
    used_pct: pct,
    reset_ist: resetIst,
    browser_live: true,
  };
}

function matchesQuery(text) {
  if (!currentQuery) return true;
  return String(text || "").toLowerCase().includes(currentQuery);
}

function upsertChart(id, config) {
  if (typeof Chart === "undefined") return;
  const ctx = document.getElementById(id);
  if (!ctx) return;
  if (charts[id]) charts[id].destroy();
  charts[id] = new Chart(ctx, config);
}

function renderKpiStrip(containerId, items) {
  const themes = ["theme-teal", "theme-green", "theme-violet"];
  document.getElementById(containerId).innerHTML = items
    .map(
      (k, idx) => `
      <div class="kpi-card ${k.theme || themes[idx % 3]}">
        <div class="kpi-top">
          <div class="kpi-label">${k.label}</div>
          <div class="kpi-icon">${k.icon}</div>
        </div>
        <div class="kpi-value">${k.value}</div>
        <div class="kpi-meta">${k.meta}</div>
      </div>`
    )
    .join("");
}

const ICONS = {
  cpu: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/></svg>`,
  cloud: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 10h-1.26A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z"/></svg>`,
  flow: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2"/></svg>`,
  music: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>`,
  mic: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/></svg>`,
  yt: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="5 3 19 12 5 21 5 3"/></svg>`,
  sparkle: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2l2.4 7.6L22 12l-7.6 2.4L12 22l-2.4-7.6L2 12l7.6-2.4L12 2z"/></svg>`,
};

function renderAllKPIs(data, elAccounts) {
  const g = data.google || {};
  const colab = g.google_colab || {};
  const drive = g.google_drive || {};
  const gem = g.gemini_api || {};
  const projects = g.cloud_projects || [];
  const availProjects = projects.filter((p) => !p.is_exhausted).length;
  const gf = data.gflow || {};
  const okProfiles = (gf.profiles || []).filter((p) => p.authenticated).length;
  const fm = data.flow_music || {};
  const channels = g.youtube_channels || [];
  const totalSubs = channels.reduce((s, c) => s + Number(c.subscribers || 0), 0);
  const totalViews = channels.reduce((s, c) => s + Number(c.total_views || 0), 0);
  const totalVideos = channels.reduce((s, c) => s + Number(c.video_count || 0), 0);
  const el = data.elevenlabs || {};

  // Overview KPIs: Simplified — 100% focused on which Gemini accounts are low vs best to use
  const wsGemAccts = getWorkspaceGeminiAccounts(data).map((a) => ({ ...a, _cls: classifyGeminiAccount(a) }));
  const totalGemCredits = wsGemAccts.reduce((s, a) => s + Number(a.remaining_credits || 0), 0);
  const totalGemQuota = wsGemAccts.reduce((s, a) => s + Number(a.monthly_credits || 0), 0);
  const linkedGemAccts = wsGemAccts.filter((a) => a.authenticated || a.remaining_credits != null).length;
  const ultraCount = wsGemAccts.filter((a) => a.plan === "Ultra").length;
  const proCount = wsGemAccts.filter((a) => a.plan === "Pro").length;
  const freeCount = wsGemAccts.filter((a) => a.plan === "Free").length;

  const lowGemAccts = wsGemAccts
    .filter((a) => a._cls.isLow)
    .sort((a, b) => Number(a.remaining_credits ?? 0) - Number(b.remaining_credits ?? 0));
  const healthyGemAccts = wsGemAccts
    .filter((a) => !a._cls.isLow && a.remaining_credits != null)
    .sort((a, b) => Number(b.remaining_credits ?? 0) - Number(a.remaining_credits ?? 0));
  const bestGemAcct = healthyGemAccts[0] || [...wsGemAccts].sort((a, b) => Number(b.remaining_credits ?? -1) - Number(a.remaining_credits ?? -1))[0];
  const ovResetIst = gem.weekly_reset_ist || (wsGemAccts[0]?.weekly?.weekly_reset_ist) || "Mon 00:00 IST";

  renderKpiStrip("kpi-overview", [
    {
      label: "Low on Gemini Usage",
      icon: ICONS.sparkle,
      theme: lowGemAccts.length ? "theme-rose" : "theme-green",
      value: lowGemAccts.length ? `${lowGemAccts.length} Account${lowGemAccts.length > 1 ? "s" : ""} Low` : "0 Low",
      meta: lowGemAccts.length
        ? lowGemAccts.map((a) => `${a.name} (${fmtNum(a.remaining_credits)} left)`).join(" · ")
        : "All tracked accounts have healthy Gemini balance",
    },
    {
      label: "Best Account to Use",
      icon: ICONS.sparkle,
      theme: "theme-green",
      value: bestGemAcct && bestGemAcct.remaining_credits != null ? `${bestGemAcct.name} (${fmtNum(bestGemAcct.remaining_credits)})` : "—",
      meta: bestGemAcct && bestGemAcct.remaining_credits != null
        ? `${bestGemAcct.plan_label} · ${bestGemAcct._cls.remPct}% left of ${fmtNum(bestGemAcct.monthly_credits)}`
        : "Link an account below",
    },
    {
      label: "Total Gemini Credits Left",
      icon: ICONS.cloud,
      theme: "theme-violet",
      value: `${fmtNum(totalGemCredits)} left`,
      meta: `${linkedGemAccts} tracked · ${wsGemAccts.length - linkedGemAccts} Free unlinked`,
    },
    {
      label: "Auto-Update Schedule",
      icon: ICONS.cpu,
      theme: "theme-teal",
      value: "Every 1 Hour",
      meta: `Weekly window resets ${ovResetIst}`,
    },
  ]);

  // Broader AI Accounts & Models KPIs
  const totalWeeklyBudget = wsGemAccts.reduce((s, a) => s + Number(a.weekly.weekly_credit_budget || 0), 0);
  const totalImg7d = wsGemAccts.reduce((s, a) => s + Number(a.weekly.gflow_images_7d || 0), 0);
  const totalVid7d = wsGemAccts.reduce((s, a) => s + Number(a.weekly.gflow_videos_7d || 0), 0);
  const totalOps7d = wsGemAccts.reduce((s, a) => s + Number(a.weekly.gflow_ops_7d || 0), 0);
  const totalOps24h = wsGemAccts.reduce((s, a) => s + Number(a.weekly.gflow_ops_24h || 0), 0);
  const totalOps5h = wsGemAccts.reduce((s, a) => s + Number(a.weekly.gflow_ops_5h || 0), 0);
  const veoUsedTotal = wsGemAccts.reduce((s, a) => s + Number(a.weekly.veo_weekly_used || 0), 0);
  const veoLimitTotal = wsGemAccts.reduce((s, a) => s + Number(a.weekly.veo_weekly_limit || 0), 0);
  const veoExhaustedCount = wsGemAccts.filter((a) => a.weekly.veo_status === "limit_reached").length;
  const wkResetMs = gem.weekly_reset_epoch_ms || (wsGemAccts[0]?.weekly?.weekly_reset_epoch_ms);
  const wkResetIst = gem.weekly_reset_ist || (wsGemAccts[0]?.weekly?.weekly_reset_ist) || "Mon 00:00 IST";

  renderKpiStrip("kpi-gemini", [
    { label: "Total AI Credits Left", icon: ICONS.sparkle, theme: "theme-violet", value: fmtNum(totalGemCredits), meta: `of ${fmtNum(totalGemQuota)} monthly quota across ${wsGemAccts.length} accounts` },
    { label: "Workspace Plans", icon: ICONS.sparkle, theme: "theme-teal", value: `${ultraCount}U · ${proCount}P · ${freeCount}F`, meta: `Ultra (25K) · Pro (1K) · Free (100)` },
    { label: "Weekly Veo Summary", icon: ICONS.flow, theme: "theme-amber", value: `${veoUsedTotal} / ${veoLimitTotal} clips`, meta: `${fmtNum(totalImg7d)} img · ${fmtNum(totalVid7d)} vid (7d) · Resets ${wkResetIst}` },
    { label: "Gemini API Health", icon: ICONS.cpu, theme: "theme-green", value: String(gem.status || "unknown").toUpperCase(), meta: `Key ${gem.key_tail || "—"} · ${gem.latency_ms != null ? `${gem.latency_ms} ms` : `HTTP ${gem.http_status || "—"}`}` },
  ]);

  const sunoAccts = fm.suno_accounts || [];
  const healthyStackCount = linkedGemAccts + elAccounts.filter((a) => a.status === "ok").length + sunoAccts.length + availProjects;
  const totalStackCount = wsGemAccts.length + elAccounts.length + sunoAccts.length + projects.length;
  renderKpiStrip("kpi-weekly-limits", [
    { label: "Weekly Window Reset", icon: ICONS.sparkle, theme: "theme-violet", value: formatCountdown(wkResetMs), meta: `Next reset: ${wkResetIst}` },
    { label: "Weekly AI Credit Budget", icon: ICONS.cloud, theme: "theme-teal", value: `${fmtNum(totalWeeklyBudget)} / wk`, meta: `${fmtNum(totalGemCredits)} Flow credits currently left` },
    { label: "Web Video Weekly Cap", icon: ICONS.flow, theme: "theme-rose", value: `${veoUsedTotal} / ${veoLimitTotal} clips`, meta: `${veoExhaustedCount} at weekly cap · ${wsGemAccts.length - veoExhaustedCount} under cap` },
    { label: "Rolling 7d / 5h Activity", icon: ICONS.cpu, theme: "theme-amber", value: `${fmtNum(totalImg7d)} img · ${fmtNum(totalVid7d)} vid`, meta: `${fmtNum(totalOps5h)} ops/5h · ${fmtNum(totalOps24h)}/24h · ${fmtNum(totalOps7d)}/7d` },
    { label: "All Workflow Accounts", icon: ICONS.mic, theme: "theme-green", value: `${healthyStackCount} / ${totalStackCount} ready`, meta: `${wsGemAccts.length} AI · ${elAccounts.length} Voice · ${sunoAccts.length} Music · ${projects.length} GCP` },
  ]);

  // Google AI & Cloud KPIs
  renderKpiStrip("kpi-google-ai", [
    { label: "Colab Compute Balance", icon: ICONS.cpu, value: `${colab.compute_units_balance ?? "—"} CU`, meta: `Burn rate: ${colab.usage_rate_per_hr || 0}/hr` },
    { label: "Active Colab GPUs", icon: ICONS.cpu, value: `${colab.active_assignments || 0} GPUs`, meta: (colab.active_sessions || []).map((s) => s.hardware).join(", ") || "None" },
    { label: "Google Drive Free", icon: ICONS.cloud, value: fmtBytes(drive.free_bytes), meta: `${fmtBytes(drive.used_bytes)} / ${fmtBytes(drive.total_bytes)} used` },
    { label: "Cloud API Projects", icon: ICONS.cloud, value: `${availProjects}/${projects.length} ready`, meta: `Gemini API: ${gem.status}` },
  ]);

  // Google Flow KPIs
  renderKpiStrip("kpi-gflow", [
    { label: "Total Flow Credits", icon: ICONS.flow, value: fmtNum(gf.total_credits), meta: "Shared across image, video & music" },
    { label: "Active Profiles", icon: ICONS.flow, value: `${okProfiles} / ${gf.count || 0}`, meta: "Authenticated Google Flow sessions" },
    { label: "Profiles Needing Auth", icon: ICONS.flow, value: `${(gf.count || 0) - okProfiles}`, meta: "Click Fix Auth in report below" },
  ]);

  // Suno KPIs (separate tab)
  renderKpiStrip("kpi-suno", [
    { label: "Suno Accounts", icon: ICONS.music, theme: "theme-amber", value: `${sunoAccts.length} tracked`, meta: sunoAccts.map((s) => s.handle).join(" · ") },
    { label: "Suno Cached Tracks", icon: ICONS.music, theme: "theme-violet", value: `${fmtNum((fm.suno_catalog || {}).metadata_cached)} tracks`, meta: `${fmtNum((fm.suno_catalog || {}).lyrics_cached)} lyrics files cached` },
    { label: "4-Stem Studio WAVs", icon: ICONS.music, theme: "theme-green", value: (fm.studio_music_stems || {}).all_present ? "All 4 Ready" : "Incomplete", meta: "Intro · Interlude · Background · Outro" },
  ]);

  // ElevenLabs KPIs
  const primaryEl = elAccounts[0] || {};
  renderKpiStrip("kpi-elevenlabs", [
    { label: "Primary (GuruKulaDesam)", icon: ICONS.mic, value: `${fmtNum(primaryEl.remaining_chars)} chars`, meta: `Tier: ${primaryEl.tier || "—"} · Resets ${primaryEl.reset_ist || "—"}` },
    { label: "Total Remaining Pool", icon: ICONS.mic, value: `${fmtNum(el.total_remaining_chars)} chars`, meta: `${fmtNum(el.total_used_chars)} / ${fmtNum(el.total_limit_chars)} used` },
    { label: "Pending Temple Queue", icon: ICONS.mic, value: `${(el.pending_queue || {}).pending_thala_varalaru_count || 0} episodes`, meta: "Staged for ElevenLabs synthesis" },
  ]);

  // YouTube KPIs
  const okTokens = (g.youtube_tokens || []).filter((t) => t.status === "ok").length;
  renderKpiStrip("kpi-youtube", [
    { label: "Total Subscribers", icon: ICONS.yt, value: fmtNum(totalSubs), meta: `Across ${channels.length} channels` },
    { label: "Total Network Views", icon: ICONS.yt, value: fmtNum(totalViews), meta: `${fmtNum(totalVideos)} published videos` },
    { label: "Healthy OAuth Tokens", icon: ICONS.yt, value: `${okTokens} / ${(g.youtube_tokens || []).length}`, meta: "Use Fix Auth for expired tokens" },
  ]);
}

function renderCharts(data, elAccounts) {
  const gfProfiles = ((data.gflow || {}).profiles || []).filter((p) => p.authenticated);
  const channels = (data.google || {}).youtube_channels || [];
  const drive = (data.google || {}).google_drive || {};
  const colab = (data.google || {}).google_colab || {};
  const fm = data.flow_music || {};

  Chart.defaults.color = "#4b5563";
  Chart.defaults.borderColor = "#e5e7eb";

  const usedTB = Number(((drive.used_bytes || 0) / 1e12).toFixed(2));
  const freeTB = Number(((drive.free_bytes || 0) / 1e12).toFixed(2));
  const driveConfig = {
    type: "doughnut",
    data: {
      labels: [`Used (${usedTB} TB)`, `Free (${freeTB} TB)`],
      datasets: [{ data: [usedTB, freeTB], backgroundColor: [VIOLET, GREEN], borderWidth: 0 }],
    },
    options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: "bottom" } } },
  };
  upsertChart("chart-drive", driveConfig);
  upsertChart("chart-drive-tab", driveConfig);

  const gflowConfig = {
    type: "bar",
    data: {
      labels: gfProfiles.map((p) => p.profile),
      datasets: [{ label: "Credits", data: gfProfiles.map((p) => p.credits || 0), backgroundColor: [TEAL, GREEN, VIOLET] }],
    },
    options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } } },
  };
  upsertChart("chart-gflow", gflowConfig);
  upsertChart("chart-gflow-tab", gflowConfig);

  upsertChart("chart-elevenlabs", {
    type: "doughnut",
    data: {
      labels: elAccounts.flatMap((a) => [`${a.label} Left`, `${a.label} Used`]),
      datasets: [{ data: elAccounts.flatMap((a) => [a.remaining_chars || 0, a.used_chars || 0]), backgroundColor: [GREEN, TEAL, TEAL, VIOLET], borderWidth: 0 }],
    },
    options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: "bottom" } } },
  });

  upsertChart("chart-elevenlabs-bars", {
    type: "bar",
    data: {
      labels: elAccounts.map((a) => a.label),
      datasets: [
        { label: "Remaining Chars", data: elAccounts.map((a) => a.remaining_chars || 0), backgroundColor: GREEN },
        { label: "Used Chars", data: elAccounts.map((a) => a.used_chars || 0), backgroundColor: RED },
      ],
    },
    options: { indexAxis: "y", responsive: true, maintainAspectRatio: false, scales: { x: { stacked: true }, y: { stacked: true } } },
  });

  const ytConfig = {
    type: "bar",
    data: {
      labels: channels.map((c) => c.handle),
      datasets: [
        { label: "Total Views", data: channels.map((c) => c.total_views || 0), backgroundColor: VIOLET },
        { label: "Subscribers", data: channels.map((c) => c.subscribers || 0), backgroundColor: TEAL },
      ],
    },
    options: { responsive: true, maintainAspectRatio: false, scales: { y: { type: "logarithmic" } }, plugins: { legend: { position: "bottom" } } },
  };
  upsertChart("chart-youtube", ytConfig);
  upsertChart("chart-youtube-tab", ytConfig);

  upsertChart("chart-colab-tab", {
    type: "bar",
    data: {
      labels: ["Compute Balance (CU)", "Burn Rate (/hr)", "Active GPUs"],
      datasets: [{ label: "Colab Metrics", data: [colab.compute_units_balance || 0, colab.usage_rate_per_hr || 0, colab.active_assignments || 0], backgroundColor: [TEAL, VIOLET, GREEN] }],
    },
    options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } } },
  });

  upsertChart("chart-suno-tab", {
    type: "bar",
    data: {
      labels: ["Suno Meta Tracks", "Suno Lyrics Cached", "Studio WAV Stems"],
      datasets: [{ label: "Count", data: [(fm.suno_catalog || {}).metadata_cached || 0, (fm.suno_catalog || {}).lyrics_cached || 0, 4], backgroundColor: ["#f59e0b", VIOLET, GREEN] }],
    },
    options: { responsive: true, maintainAspectRatio: false, scales: { y: { type: "logarithmic" } }, plugins: { legend: { display: false } } },
  });
}

function renderReadinessAlerts(data) {
  const alerts = [];
  const g = data.google || {};
  const colab = g.google_colab || {};
  const gf = data.gflow || {};
  const el = data.elevenlabs || {};

  if ((colab.compute_units_balance || 0) < 50) {
    alerts.push({ title: "Colab Compute Units Low", status: "warn", mild: "mild-violet", detail: `Only ${colab.compute_units_balance} CU left.` });
  } else {
    alerts.push({ title: "Colab GPU Pool Healthy", status: "ok", mild: "mild-green", detail: `${colab.compute_units_balance} CU (~${Math.floor((colab.compute_units_balance || 0) / (colab.usage_rate_per_hr || 6.2))}h at current rate).` });
  }

  const badFlow = (gf.profiles || []).filter((p) => !p.authenticated);
  if (badFlow.length) {
    alerts.push({
      title: `${badFlow.length} gflow Profile(s) Need Auth`,
      status: "warn",
      mild: "mild-violet",
      detail: badFlow.map((p) => `${p.profile} (${p.error_type || p.status})`).join(", "),
      fixType: "gflow",
      fixTarget: badFlow[0].profile,
      fixLabel: `Fix ${badFlow[0].profile}`,
      fallbackCmd: `gflow auth open --profile ${badFlow[0].profile}`,
    });
  }

  const lowEl = (el.accounts || []).filter((a) => (a.remaining_chars || 0) < 5000);
  if (lowEl.length) {
    alerts.push({
      title: "ElevenLabs Low-Balance Account",
      status: "warn",
      mild: "mild-teal",
      detail: lowEl.map((a) => `${a.label}: ${fmtNum(a.remaining_chars)} chars left`).join("; "),
      fixType: "elevenlabs",
      fixTarget: lowEl[0].label,
      fixLabel: "Add Key",
      fallbackCmd: "Update ELEVENLABS_API_KEY in .env",
    });
  }

  const badTokens = (g.youtube_tokens || []).filter((t) => t.status === "error" || t.status === "quota_exceeded");
  if (badTokens.length) {
    const firstErr = badTokens.find((t) => t.status === "error") || badTokens[0];
    alerts.push({
      title: `${badTokens.length} YouTube Token(s) Flagged`,
      status: "warn",
      mild: "mild-violet",
      detail: `${badTokens.filter((t) => t.status === "quota_exceeded").length} quota_exceeded, ${badTokens.filter((t) => t.status === "error").length} expired/revoked.`,
      fixType: "youtube_token",
      fixTarget: firstErr.name,
      fixLabel: "Fix Token",
      fallbackCmd: "python3 tools/quota_rotator.py --authorize",
    });
  }

  const warnCount = alerts.filter((a) => a.status !== "ok").length;
  const pill = document.getElementById("readiness-pill");
  pill.className = `pill ${warnCount ? "pill-red" : "pill-green"}`;
  pill.textContent = warnCount ? `${warnCount} item(s) need attention` : "All systems go";

  document.getElementById("readiness-alerts").innerHTML = alerts
    .map(
      (a) => `
      <div class="card ${a.mild || ""}">
        <div class="card-top">
          <span class="card-title">${a.title}</span>
          <span class="pill ${pillClass(a.status)}">${a.status}</span>
        </div>
        <div class="kpi-meta">${a.detail}</div>
        ${a.fixType ? `<div><button class="btn btn-fix" onclick="triggerFix('${a.fixType}','${a.fixTarget}','${a.fallbackCmd}')">⚡ ${a.fixLabel}</button></div>` : ""}
      </div>`
    )
    .join("");
}

function renderGoogleAI(data) {
  const g = data.google || {};
  const colab = g.google_colab || {};
  const drive = g.google_drive || {};
  const gem = g.gemini_api || {};

  const pill = document.getElementById("colab-summary-pill");
  pill.className = `pill ${pillClass(colab.status)}`;
  pill.textContent = `${colab.compute_units_balance ?? "—"} CU · ${colab.active_assignments || 0} active GPUs`;

  const sessions = colab.active_sessions || [];
  document.getElementById("colab-sessions-cards").innerHTML = sessions.length
    ? sessions
        .map(
          (s, i) => `
        <div class="card ${["mild-teal", "mild-green", "mild-violet"][i % 3]}">
          <div class="card-top"><span class="card-title">GPU ${s.hardware} (${s.shape})</span><span class="pill pill-green">${s.variant}</span></div>
          <div class="kv"><span>Session Alias</span><strong><code>${s.alias}</code></strong></div>
          <div class="kv"><span>Endpoint</span><strong><code>${s.endpoint}</code></strong></div>
          <div class="action-group" style="margin-top:4px;"><button class="btn btn-fix" onclick="triggerFix('colab_stop','${s.endpoint || s.alias}','colab stop -s ${s.endpoint || s.alias}')">⏹ Stop GPU</button></div>
        </div>`
        )
        .join("")
    : `<div class="card"><div class="card-title">No active Colab GPU sessions</div></div>`;

  const accts = (colab.accounts || []).filter((a) => matchesQuery(`${a.name} ${a.email} ${a.role}`));
  document.querySelector("#colab-accounts-table tbody").innerHTML = accts
    .map(
      (a) => `
      <tr>
        <td><span class="acct-cell">${acctBadge(a.name)}<strong>${a.name}</strong></span></td>
        <td>${a.email}</td>
        <td>${a.role}</td>
        <td><strong>${a.compute_units != null ? `${a.compute_units} CU` : "—"}</strong></td>
        <td>${a.usage_rate_per_hr != null ? `${a.usage_rate_per_hr}/hr` : "—"}</td>
        <td>${a.active_gpus || 0}</td>
        <td><span class="pill ${pillClass(a.status)}">${a.status}</span></td>
      </tr>`
    )
    .join("");

  const projects = (g.cloud_projects || []).filter((p) => matchesQuery(`${p.project_id} ${p.status}`));
  document.querySelector("#projects-table tbody").innerHTML = projects
    .map(
      (p) => `
      <tr>
        <td><code>${p.project_id}</code></td>
        <td>${p.client_type || "installed"}</td>
        <td>${fmtNum(p.daily_quota_units)} / day (resets ${p.next_reset_ist || "12:30 IST"})</td>
        <td><span class="pill ${pillClass(p.status)}">${p.status}</span></td>
        <td><a href="${p.console_url}" target="_blank" rel="noopener">Quotas ↗</a></td>
      </tr>`
    )
    .join("");

  document.getElementById("google-infra-cards").innerHTML = [
    { title: "Google Drive (rclone gdrive:)", mild: "mild-green", status: drive.status, rows: [["Used / Total", `${fmtBytes(drive.used_bytes)} / ${fmtBytes(drive.total_bytes)}`], ["Free Space", fmtBytes(drive.free_bytes)], ["Trashed", fmtBytes(drive.trashed_bytes)]] },
    { title: "Gemini API Key", mild: "mild-teal", status: gem.status, rows: [["Key Tail", gem.key_tail || "—"], ["HTTP Status", gem.http_status || "—"], ["Models Available", fmtNum(gem.total_models || (gem.flagship_models || []).length || null)], ["Latency", gem.latency_ms != null ? `${gem.latency_ms} ms` : "—"]] },
  ]
    .map(
      (c) => `
      <div class="card ${c.mild}">
        <div class="card-top"><span class="card-title">${c.title}</span><span class="pill ${pillClass(c.status)}">${c.status}</span></div>
        ${c.rows.map(([k, v]) => `<div class="kv"><span>${k}</span><strong>${v}</strong></div>`).join("")}
      </div>`
    )
    .join("");
}

function renderGemini(data) {
  const g = data.google || {};
  const gem = g.gemini_api || {};
  const wsAccts = getWorkspaceGeminiAccounts(data);
  const filteredAccts = wsAccts.filter((a) => matchesQuery(`${a.name} ${a.email} ${a.role} ${a.plan} ${a.status}`));
  const flagships = (gem.flagship_models || []).filter((m) => matchesQuery(`${m.name} ${m.display_name} ${m.category}`));
  const links = gem.links || {
    ai_studio_usage: "https://aistudio.google.com/app/usage",
    ai_studio_keys: "https://aistudio.google.com/app/apikey",
    cloud_metrics: "https://console.cloud.google.com/apis/api/generativelanguage.googleapis.com/metrics",
    cloud_quotas: "https://console.cloud.google.com/apis/api/generativelanguage.googleapis.com/quotas",
  };

  const totalRem = wsAccts.reduce((s, a) => s + Number(a.remaining_credits || 0), 0);
  const totalQuota = wsAccts.reduce((s, a) => s + Number(a.monthly_credits || 0), 0);
  const acctPill = document.getElementById("gemini-accounts-pill");
  if (acctPill) {
    acctPill.textContent = `${fmtNum(totalRem)} / ${fmtNum(totalQuota)} credits · 2 Ultra · 2 Pro · 3 Free`;
  }
  const lowCount = wsAccts.filter((a) => classifyGeminiAccount(a).isLow).length;
  const ovPill = document.getElementById("overview-gemini-pill");
  if (ovPill) {
    ovPill.className = `pill ${lowCount ? "pill-bad" : "pill-ok"}`;
    ovPill.textContent = lowCount ? `${lowCount} account(s) low · ${fmtNum(totalRem)} total left` : `All healthy · ${fmtNum(totalRem)} total left`;
  }

  // Overview (Main Page) Top Table: Sorted LOWEST remaining Gemini usage FIRST
  const ovTbody = document.querySelector("#overview-gemini-table tbody");
  if (ovTbody) {
    const sortedOverview = [...filteredAccts]
      .map((a) => ({ ...a, _cls: classifyGeminiAccount(a) }))
      .sort((a, b) => (a._cls.rank - b._cls.rank) || (Number(a.remaining_credits ?? 999999) - Number(b.remaining_credits ?? 999999)));
    const topHealthyName = sortedOverview.filter((a) => !a._cls.isLow && a.remaining_credits != null).sort((a, b) => Number(b.remaining_credits) - Number(a.remaining_credits))[0]?.name;

    ovTbody.innerHTML = sortedOverview
      .map((a) => {
        const w = a.weekly;
        const c = a._cls;
        const remPct = c.remPct != null ? Math.max(2, Math.min(100, c.remPct)) : 0;
        const barCls = c.isLow ? "bad" : "good";
        const bestTag = a.name === topHealthyName ? ` <span class="pill pill-sm pill-ok">Best to Use</span>` : "";
        const syncNote = a.credits_cached ? `<span class="muted" style="font-size:0.72rem;"> · cached (${a.credits_synced_ist || "last sync"})</span>` : "";
        const creditsCell = a.remaining_credits != null
          ? `<div style="min-width:170px;">
               <div><span class="credits-big ${c.isLow ? "is-low" : "is-ok"}">${fmtNum(a.remaining_credits)}</span> <span class="muted">/ ${fmtNum(a.monthly_credits)}</span>${syncNote}</div>
               <div class="progress" style="margin:5px 0 0;"><div class="progress-bar ${barCls}" style="width:${remPct}%"></div></div>
             </div>`
          : `<span class="muted">Not linked yet</span>`;
        const actionCell = a.authenticated
          ? `<button class="btn btn-secondary btn-xs" onclick="switchAccount('visual_cli','${a.name}')">✓ Use</button>`
          : `<button class="btn btn-fix" onclick="triggerFix('gflow','${a.name}','gflow auth login --browser chrome --profile ${a.name}')">🔑 ${a.credits_cached ? "Re-Auth" : "Link"}</button>`;

        return `
      <tr class="${c.rowCls}">
        <td>${c.badgeHtml}${bestTag}</td>
        <td>
          <span class="acct-cell">${acctBadge(a.name)}<span><strong>${a.name}</strong><div class="weekly-sub">${a.email}</div></span></span>
        </td>
        <td><span class="pill ${a.plan_badge}">${a.plan_label}</span></td>
        <td>${creditsCell}</td>
        <td>
          ${(() => {
            const fmtIst = (ms) => new Date(ms).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) + " IST";
            const wk = w.agy_weekly_reset_ms || w.weekly_reset_epoch_ms;
            const h5 = w.agy_5h_reset_ms;
            const wkLeft = w.agy_weekly_pct_left;
            const line5 = h5 ? (h5 > Date.now() ? `5h: <strong>${fmtIst(h5)}</strong> · <span class="muted" data-countdown-ms="${h5}">${formatCountdown(h5)}</span>` : `5h: <strong>ready</strong>`) : `5h: ${a.antigravity_reset}`;
            const lineW = `Weekly${wkLeft === 0 ? " (EXHAUSTED → usable again)" : ""}: <strong>${fmtIst(wk)}</strong> · <span class="muted" data-countdown-ms="${wk}">${formatCountdown(wk)}</span>`;
            return `<div>${lineW}</div><div>${line5}</div>`;
          })()}
          <div style="margin-top:3px;">${renderAgyTimerCell(a.name, a.plan)}</div>
        </td>
        <td>${actionCell}</td>
      </tr>`;
      })
      .join("");
  }

  const pill = document.getElementById("gemini-summary-pill");
  if (pill) {
    pill.className = `pill ${pillClass(gem.status)}`;
    pill.textContent = `${gem.status || "unknown"} · ${fmtNum(gem.total_models || flagships.length)} models · ${gem.key_tail || "—"}`;
  }

  // Chart 1: Remaining vs Used Gemini Credits per Google Account
  upsertChart("chart-gemini-models", {
    type: "bar",
    data: {
      labels: wsAccts.map((a) => `${a.name} (${a.plan})`),
      datasets: [
        { label: "Remaining Credits", data: wsAccts.map((a) => a.remaining_credits || 0), backgroundColor: GREEN },
        { label: "Used Credits", data: wsAccts.map((a) => a.used_credits || 0), backgroundColor: VIOLET },
      ],
    },
    options: { responsive: true, maintainAspectRatio: false, scales: { x: { stacked: true }, y: { stacked: true } }, plugins: { legend: { position: "bottom" } } },
  });

  // Chart 2: Broader Workspace Plan Breakdown (Ultra / Pro / Free)
  setText("gemini-usage-chart-title", "Workspace Plan Breakdown");
  setText("gemini-usage-chart-sub", "Ultra (25,000/mo) · Pro (1,000/mo) · Free (100/mo)");
  const ultraCnt = wsAccts.filter((a) => a.plan === "Ultra").length;
  const proCnt = wsAccts.filter((a) => a.plan === "Pro").length;
  const freeCnt = wsAccts.filter((a) => a.plan === "Free").length;
  upsertChart("chart-gemini-usage", {
    type: "doughnut",
    data: {
      labels: [`Ultra (${ultraCnt})`, `Pro (${proCnt})`, `Free (${freeCnt})`],
      datasets: [{ data: [ultraCnt, proCnt, freeCnt], backgroundColor: [VIOLET, TEAL, GREEN], borderWidth: 0 }],
    },
    options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: "bottom" } } },
  });

  // Table: Broader AI Accounts Overview (concise weekly snapshot + link to AI Weekly Limits tab)
  const acctTbody = document.querySelector("#gemini-accounts-table tbody");
  if (acctTbody) {
    acctTbody.innerHTML = filteredAccts
      .map((a) => {
        const pct = a.used_pct != null ? Math.min(100, a.used_pct) : 0;
        const barCls = pct >= 95 ? "bad" : pct >= 80 ? "warn" : "";
        const w = a.weekly;
        const planSelect = `<select class="btn btn-sm btn-secondary" style="padding:2px 6px;" onchange="setGeminiPlanOverride('${a.name}', this.value)">
          <option value="Ultra" ${a.plan === "Ultra" ? "selected" : ""}>Ultra (₹6,500 · 25K)</option>
          <option value="Pro" ${a.plan === "Pro" ? "selected" : ""}>Pro (1K)</option>
          <option value="Free" ${a.plan === "Free" ? "selected" : ""}>Free (100)</option>
        </select>`;
        const veoBadgeCls = w.veo_status === "limit_reached" || w.veo_status === "signed_out" ? "pill-bad" : w.veo_status === "tool_unavailable" ? "pill-violet" : "pill-ok";
        return `
        <tr>
          <td><span class="acct-cell">${acctBadge(a.name)}<strong>${a.name}</strong></span></td>
          <td>${a.email}</td>
          <td>${planSelect}</td>
          <td><strong>${a.remaining_credits != null ? fmtNum(a.remaining_credits) : "—"}</strong></td>
          <td>${fmtNum(a.monthly_credits)} / mo</td>
          <td>
            <div class="weekly-cell">
              <span class="weekly-sub"><span class="pill pill-sm ${veoBadgeCls}">Veo ${w.veo_weekly_used}/${w.veo_weekly_limit}</span> ${fmtNum(w.gflow_images_7d)} img · ${fmtNum(w.gflow_videos_7d)} vid</span>
              <span class="weekly-sub"><button class="link-btn" onclick="switchTab('weekly-limits')">Weekly Details →</button></span>
            </div>
          </td>
          <td style="min-width:110px;">
            ${a.used_pct != null ? `<div class="progress" style="margin:0 0 4px;"><div class="progress-bar ${barCls}" style="width:${pct}%"></div></div><span class="muted">${a.used_pct}% used</span>` : `<span class="muted">Not synced</span>`}
          </td>
          <td>
            <div class="action-group">
              <span class="pill ${pillClass(a.authenticated ? "ok" : a.status)}">${a.authenticated ? "synced" : a.status}</span>
              ${a.authenticated ? `<button class="btn btn-secondary btn-xs" onclick="switchAccount('visual_cli','${a.name}')">✓ Use CLI</button>` : `<button class="btn btn-fix" onclick="triggerFix('gflow','${a.name}','gflow auth login --browser chrome --profile ${a.name}')">⚡ Auth</button>`}
            </div>
          </td>
        </tr>`;
      })
      .join("");
  }

  // Cards: API Keys + Console Quick Links
  const keys = gem.keys && gem.keys.length
    ? gem.keys
    : [{ label: "Primary (GEMINI_API_KEY)", env_var: "GEMINI_API_KEY", key_tail: gem.key_tail || "—", status: gem.status || "unknown", http_status: gem.http_status, latency_ms: gem.latency_ms, models_count: gem.total_models }];

  const cardsHtml = [
    ...keys
      .filter((k) => matchesQuery(`${k.label} ${k.key_tail} ${k.status}`))
      .map(
        (k, i) => `
      <div class="card ${i % 2 === 0 ? "mild-teal" : "mild-violet"}">
        <div class="card-top">
          <span class="card-title">${k.label}</span>
          <span class="pill ${pillClass(k.status)}">${k.status}${k.browser_live ? " · live" : ""}</span>
        </div>
        <div class="kv"><span>Key Tail</span><strong><code>${k.key_tail || "—"}</code></strong></div>
        <div class="kv"><span>HTTP / Latency</span><strong>${k.http_status || "—"} · ${k.latency_ms != null ? `${k.latency_ms} ms` : "—"}</strong></div>
        <div class="kv"><span>Models Accessible</span><strong>${fmtNum(k.models_count)}</strong></div>
      </div>`
      ),
    `<div class="card mild-green">
      <div class="card-top">
        <span class="card-title">Live Billing, Quotas &amp; Telemetry</span>
        <span class="pill pill-ok">${gem.monitoring_source || "ai_studio"}</span>
      </div>
      <div class="kv"><span>AI Studio Usage &amp; Spend</span><strong><a href="${links.ai_studio_usage}" target="_blank" rel="noopener">Open Usage ↗</a></strong></div>
      <div class="kv"><span>AI Studio API Keys</span><strong><a href="${links.ai_studio_keys}" target="_blank" rel="noopener">Manage Keys ↗</a></strong></div>
      <div class="kv"><span>Cloud Console Metrics</span><strong><a href="${links.cloud_metrics}" target="_blank" rel="noopener">API Metrics ↗</a></strong></div>
      <div class="kv"><span>Cloud Console Quotas</span><strong><a href="${links.cloud_quotas}" target="_blank" rel="noopener">RPM / TPM Quotas ↗</a></strong></div>
    </div>`,
  ].join("");
  const keysWrap = document.getElementById("gemini-keys-cards");
  if (keysWrap) keysWrap.innerHTML = cardsHtml;

  // Table: Flagship Models
  const tbody = document.querySelector("#gemini-models-table tbody");
  if (tbody) {
    tbody.innerHTML = flagships.length
      ? flagships
          .map(
            (m) => `
        <tr>
          <td><code>${m.name}</code></td>
          <td><span class="pill pill-teal">${m.category || "gemini"}</span></td>
          <td><strong>${fmtNum(m.input_token_limit)}</strong></td>
          <td><strong>${fmtNum(m.output_token_limit)}</strong></td>
          <td class="muted">${(m.methods || []).slice(0, 3).join(", ") || "generateContent"}</td>
        </tr>`
          )
          .join("")
      : `<tr><td colspan="5" class="muted">Click "Live-Check Gemini Key" or run <code>scripts/collect_usage.py</code> to populate live model limits.</td></tr>`;
  }
}

function renderGflow(data) {
  const gf = data.gflow || {};
  const pill = document.getElementById("gflow-summary-pill");
  pill.className = `pill ${pillClass(gf.status)}`;
  pill.textContent = `${gf.total_credits || 0} total credits · ${gf.status || "unknown"}`;

  const rows = (gf.profiles || []).filter((p) => matchesQuery(`${p.profile} ${p.email} ${p.status} ${p.error || ""}`));
  document.querySelector("#gflow-table tbody").innerHTML = rows
    .map(
      (p) => `
      <tr>
        <td><span class="acct-cell">${acctBadge(p.profile)}<strong>${p.profile}</strong> ${p.is_default ? '<span class="pill pill-teal">default</span>' : ""}</span></td>
        <td>${p.email || "—"}</td>
        <td><span class="pill ${pillClass(p.authenticated ? "ok" : p.status)}">${p.authenticated ? "ok" : p.error_type || p.status}</span></td>
        <td>
          <div class="action-group">
            <strong>${p.credits != null ? fmtNum(p.credits) : "—"}</strong>${p.credits_cached ? '<span class="muted" style="font-size:0.72rem;">(cached)</span>' : ""}
            ${p.authenticated && !p.is_default ? `<button class="btn btn-secondary btn-xs" onclick="switchAccount('visual_cli','${p.profile}')">✓ Set Default</button>` : ""}
          </div>
        </td>
        <td class="muted">${p.authenticated ? (p.sku ? `SKU: ${p.sku}` : "Ready") : `<button class="btn btn-fix" onclick="triggerFix('gflow','${p.profile}','gflow auth open --profile ${p.profile}')">⚡ Fix Auth</button> <span>${p.error || ""}</span>`}</td>
      </tr>`
    )
    .join("");
}

function renderFlowMusic(data) {
  const fm = data.flow_music || {};
  const sunoAccts = fm.suno_accounts || [];
  const pool = fm.google_flow_audio_pool || {};
  const sfx = fm.gflow_sound_fx || {};
  const sunoCat = fm.suno_catalog || {};
  const stems = fm.studio_music_stems || {};

  // Merged into Google Flow tab: Flow Media & Audio Pool
  const flowMediaCards = [
    { title: "Google Flow Video, Image & Music Pool", mild: "mild-green", status: pool.active_profiles > 0 ? "ok" : "warn", rows: [["Shared Flow Credits", fmtNum(pool.shared_credits)], ["Active Profiles", `${pool.active_profiles || 0} / ${pool.total_profiles || 0}`], ["Primary Use", "Video & Image Generation (gflow-headless)"]] },
    { title: "gflow Audio SFX Bridge", mild: "mild-teal", status: "ok", rows: [["CLI Command", "gflow audio generate"], ["Provider", "ElevenLabs Sound Effects"], ["ElevenLabs Pool", `${fmtNum(sfx.elevenlabs_remaining_chars)} chars`]] },
  ];
  const flowMediaEl = document.getElementById("flow-media-cards");
  if (flowMediaEl) {
    flowMediaEl.innerHTML = flowMediaCards
      .map(
        (c) => `
      <div class="card ${c.mild}">
        <div class="card-top"><span class="card-title">${c.title}</span><span class="pill ${pillClass(c.status)}">${c.status}</span></div>
        ${c.rows.map(([k, v]) => `<div class="kv"><span>${k}</span><strong>${v}</strong></div>`).join("")}
      </div>`
      )
      .join("");
  }

  // Separate Suno tab
  const sunoCards = [
    ...sunoAccts.map((s, i) => ({
      title: `Suno ${s.handle}`,
      mild: i % 2 === 0 ? "mild-violet" : "mild-teal",
      status: s.status,
      rows: [["Google Account", s.email], ["Credits Left", s.credits_left != null ? fmtNum(s.credits_left) : "—"], ["Plan", s.plan || "—"], ["Status Note", s.note || "—"]],
    })),
    { title: "Suno Catalog & 4-Stem Studio WAVs", mild: "mild-green", status: stems.all_present ? "ok" : "warn", rows: [["Suno Meta Cached", fmtNum(sunoCat.metadata_cached)], ["Suno Lyrics Cached", fmtNum(sunoCat.lyrics_cached)], ["4-Stem Studio WAVs", stems.all_present ? "All 4 ready" : "Missing stems"]] },
  ];

  const sunoEl = document.getElementById("suno-cards");
  if (sunoEl) {
    sunoEl.innerHTML = sunoCards
      .filter((c) => matchesQuery(`${c.title} ${JSON.stringify(c.rows)}`))
      .map(
        (c) => `
      <div class="card ${c.mild}">
        <div class="card-top"><span class="card-title">${c.title}</span><span class="pill ${pillClass(c.status)}">${c.status}</span></div>
        ${c.rows.map(([k, v]) => `<div class="kv"><span>${k}</span><strong>${v}</strong></div>`).join("")}
      </div>`
      )
      .join("");
  }
}

function renderElevenLabs(data, elAccounts) {
  const el = data.elevenlabs || {};
  const filtered = elAccounts.filter((a) => matchesQuery(`${a.label} ${a.tier} ${a.key_tail}`));
  document.getElementById("elevenlabs-cards").innerHTML = filtered
    .map((a, i) => {
      const pct = Number(a.used_pct || 0);
      const barCls = pct >= 95 ? "bad" : pct >= 80 ? "warn" : "";
      const mild = i === 0 ? "mild-green" : "mild-violet";
      return `
        <div class="card ${mild}">
          <div class="card-top">
            <span class="card-title">${a.label}</span>
            <span class="pill ${pillClass(a.status)}">${a.status}${a.browser_live ? " · live" : ""}</span>
          </div>
          <div class="progress"><div class="progress-bar ${barCls}" style="width:${Math.min(100, pct)}%"></div></div>
          <div class="kv"><span>Remaining</span><strong>${fmtNum(a.remaining_chars)} chars</strong></div>
          <div class="kv"><span>Used / Limit</span><strong>${fmtNum(a.used_chars)} / ${fmtNum(a.limit_chars)} (${pct}%)</strong></div>
          <div class="kv"><span>Tier / Key</span><strong>${a.tier || "—"} · ${a.key_tail || ""}</strong></div>
          <div class="kv"><span>Reset (IST)</span><strong>${a.reset_ist || "—"}</strong></div>
        </div>`;
    })
    .join("");

  const pq = el.pending_queue || {};
  const actions = pq.pending_actions || [];
  const wrap = document.getElementById("pending-queue-wrap");
  if (!actions.length) {
    wrap.innerHTML = "";
    return;
  }
  wrap.innerHTML = `
    <h3>Pending Episode Queue (${pq.pending_thala_varalaru_count || 0} Temple Episodes Staged)</h3>
    <div class="table-wrap">
      <table class="data-table">
        <thead><tr><th>Priority</th><th>Channel</th><th>Episode</th><th>Est. Chars</th><th>Status</th></tr></thead>
        <tbody>
          ${actions.map((x) => `<tr><td>P${x.priority}</td><td>${x.channel || "—"}</td><td>${x.title_ta || x.id}</td><td>${fmtNum(x.estimated_chars)}</td><td><span class="pill pill-violet">${x.status}</span></td></tr>`).join("")}
        </tbody>
      </table>
    </div>`;
}

function renderYouTube(data) {
  const g = data.google || {};
  const channels = (g.youtube_channels || []).filter((c) => matchesQuery(`${c.handle} ${c.title} ${c.account}`));
  const totalSubs = channels.reduce((s, c) => s + Number(c.subscribers || 0), 0);
  const totalViews = channels.reduce((s, c) => s + Number(c.total_views || 0), 0);
  document.getElementById("yt-totals-pill").textContent = `${fmtNum(totalSubs)} subs · ${fmtNum(totalViews)} total views`;

  document.querySelector("#channels-table tbody").innerHTML = channels
    .map((c) => `<tr><td><span class="acct-cell">${acctBadge(c.handle)}<strong>${c.title}</strong></span></td><td><code>${c.handle}</code></td><td>${c.account}</td><td><strong>${fmtNum(c.subscribers)}</strong></td><td><strong>${fmtNum(c.total_views)}</strong></td><td>${fmtNum(c.video_count)}</td><td><a href="${c.studio_url}" target="_blank" rel="noopener">Open Studio ↗</a></td></tr>`)
    .join("");

  const tokens = (g.youtube_tokens || []).filter((t) => matchesQuery(`${t.name} ${t.channel_title || ""} ${t.status}`));
  document.querySelector("#tokens-table tbody").innerHTML = tokens
    .map(
      (t) => `
      <tr>
        <td><code>${t.name}</code></td>
        <td>${t.channel_title || "—"}</td>
        <td>${t.expiry ? t.expiry.slice(0, 10) : "—"}</td>
        <td>
          <span class="pill ${pillClass(t.status)}">${t.status}</span>
          ${t.status === "error" ? `<button class="btn btn-fix" onclick="triggerFix('youtube_token','${t.name}','python3 tools/quota_rotator.py --authorize')">⚡ Fix Auth</button>` : ""}
        </td>
      </tr>`
    )
    .join("");
}

function renderWeeklyLimits(data, elAccounts) {
  const g = data.google || {};
  const gem = g.gemini_api || {};
  const ar = data.agent_routing || {};
  const wsAccts = getWorkspaceGeminiAccounts(data);
  const filteredWs = wsAccts.filter((a) => matchesQuery(`${a.name} ${a.email} ${a.role} ${a.plan} ${a.weekly.veo_status}`));
  const wsSum = gem.weekly_summary || {};

  const totImg = wsAccts.reduce((s, a) => s + Number(a.weekly.gflow_images_7d || 0), 0);
  const totVid = wsAccts.reduce((s, a) => s + Number(a.weekly.gflow_videos_7d || 0), 0);
  const veoUsed = wsAccts.reduce((s, a) => s + Number(a.weekly.veo_weekly_used || 0), 0);
  const veoLim = wsAccts.reduce((s, a) => s + Number(a.weekly.veo_weekly_limit || 0), 0);
  setText("weekly-google-pill", `Week ${wsSum.week_id || "Current"} · ${fmtNum(totImg)} img + ${fmtNum(totVid)} vid (7d) · Veo ${veoUsed}/${veoLim}`);

  const wGoogleTbody = document.querySelector("#weekly-google-table tbody");
  if (wGoogleTbody) {
    wGoogleTbody.innerHTML = filteredWs
      .map((a) => {
        const w = a.weekly;
        const veoPct = Math.min(100, w.veo_weekly_pct || 0);
        const veoCls = veoPct >= 95 || w.veo_status === "limit_reached" ? "bad" : veoPct >= 75 ? "warn" : "";
        const veoLabel =
          w.veo_status === "limit_reached"
            ? "Weekly Limit Hit"
            : w.veo_status === "tool_unavailable"
            ? "Tool Off"
            : w.veo_status === "signed_out"
            ? "Signed Out"
            : w.veo_status === "ready"
            ? "Ready"
            : "Idle";
        const veoPillCls =
          w.veo_status === "limit_reached" || w.veo_status === "signed_out"
            ? "pill-bad"
            : w.veo_status === "tool_unavailable"
            ? "pill-violet"
            : w.veo_status === "ready"
            ? "pill-ok"
            : "pill-teal";

        const roleFlags = [];
        if (ar.visual_cli_profile === a.name) roleFlags.push('<span class="pill pill-sm pill-ok">★ Active CLI</span>');
        if (ar.web_video_primary === a.name) roleFlags.push('<span class="pill pill-sm pill-violet">★ Video #1</span>');
        if (ar.flowmusic_account === a.name) roleFlags.push('<span class="pill pill-sm pill-teal">★ Studio</span>');

        const modelEntries = Object.entries(w.models_7d || {}).sort((x, y) => y[1] - x[1]);
        const modelsHtml = modelEntries.length
          ? `<div class="model-tags">${modelEntries.map(([m, c]) => `<span class="model-tag">${m}: ${c}</span>`).join("")}</div>`
          : `<span class="muted">No 7d runs</span>`;

        return `
        <tr>
          <td>
            <div class="weekly-cell">
              <span class="acct-cell">${acctBadge(a.name)}<strong>${a.name}</strong></span>
              <span class="weekly-sub">${a.email}</span>
              <span class="weekly-sub">${a.role || ""}${roleFlags.length ? " " + roleFlags.join(" ") : ""}</span>
            </div>
          </td>
          <td>
            <div class="weekly-cell">
              <span><span class="pill pill-sm ${a.plan_badge}">${a.plan_label}</span></span>
              <span class="weekly-main">Flow left: ${a.remaining_credits != null ? fmtNum(a.remaining_credits) : "—"}</span>
              <span class="weekly-sub">Pace budget: ${fmtNum(w.weekly_credit_budget)} / wk (${fmtNum(a.monthly_credits)}/mo)</span>
            </div>
          </td>
          <td>
            <div class="weekly-cell">
              <div class="progress" style="margin:0;"><div class="progress-bar ${veoCls}" style="width:${veoPct}%"></div></div>
              <span class="weekly-main">${w.veo_weekly_used} / ${w.veo_weekly_limit} used (${w.veo_weekly_remaining} left)</span>
              <span class="weekly-sub"><span class="pill pill-sm ${veoPillCls}">${veoLabel}</span></span>
            </div>
          </td>
          <td>
            <div class="weekly-cell">
              <span class="weekly-main">${a.antigravity_reset}</span>
              <span class="weekly-sub">
                ${w.agy_weekly_pct_left != null ? `<span class="pill pill-sm pill-violet">Wk: ${w.agy_weekly_pct_left}% left</span>` : `<span class="muted">Auto-tracked</span>`}
                ${w.agy_5h_pct_left != null ? `<span class="pill pill-sm pill-teal">5h: ${w.agy_5h_pct_left}% left</span>` : ""}
              </span>
              <div>${renderAgyTimerCell(a.name, a.plan)}</div>
            </div>
          </td>
          <td>
            <div class="weekly-cell">
              <span class="weekly-main">5h: ${w.gflow_ops_5h} · 24h: ${w.gflow_ops_24h || 0} · 7d: ${w.gflow_ops_7d}</span>
              <span class="weekly-sub">✓ ${w.gflow_succeeded_7d || 0} ok · ✕ ${w.gflow_failed_7d || 0} fail</span>
              <span class="weekly-sub">Last: ${w.last_active_ist || "—"}</span>
            </div>
          </td>
          <td>${modelsHtml}</td>
          <td>
            <div class="weekly-cell">
              <span class="weekly-main"><span data-countdown-ms="${w.weekly_reset_epoch_ms}">${formatCountdown(w.weekly_reset_epoch_ms)}</span></span>
              <span class="weekly-sub">${w.weekly_reset_ist}</span>
              <div class="action-group" style="margin-top:2px;">
                <button class="btn btn-secondary btn-xs" title="Set as Active Visual CLI" onclick="switchAccount('visual_cli','${a.name}')">✓ CLI</button>
                <button class="btn btn-secondary btn-xs" title="Vault for Antigravity Auto-Switch" onclick="triggerFix('agy_vault','${a.name}','python3 scripts/enroll_antigravity_accounts.py --account ${a.name}')">🛡 Vault IDE</button>
                <button class="btn btn-secondary btn-xs" title="Promote to #1 Web Video" onclick="switchAccount('web_video','${a.name}')">★ Vid</button>
                <button class="btn btn-secondary btn-xs" title="Auth Gemini Web in Chrome" onclick="triggerFix('gemini_web','${a.name}','google-chrome gemini.google.com')">🔑 Web</button>
                <button class="btn btn-secondary btn-xs" title="Calibrate Weekly & 5h Limits" onclick="openWeeklyModal('${a.name}')">✎</button>
              </div>
            </div>
          </td>
        </tr>`;
      })
      .join("");
  }

  // Panel 2: All Other Workflow Accounts (Voice, GPU Compute, Music, Channel Publishing)
  const colab = g.google_colab || {};
  const sunoAccts = (data.flow_music || {}).suno_accounts || [];
  const projects = g.cloud_projects || [];
  const stackRows = [];

  elAccounts.forEach((el, idx) => {
    const slotName = idx === 0 ? "primary" : "secondary";
    const wkPace = Math.round((Number(el.limit_chars || 0)) / 4.33);
    const pct = Number(el.used_pct || 0);
    stackRows.push({
      stage: "Voice Synthesis",
      account: el.label,
      tier: `${el.tier || "Creator"} · ${el.key_tail || ""}`,
      balance: `${fmtNum(el.remaining_chars)} chars`,
      weeklyPace: `~${fmtNum(wkPace)} chars / wk`,
      pct,
      usageLabel: `${fmtNum(el.used_chars)} / ${fmtNum(el.limit_chars)} (${pct}%)`,
      reset: el.reset_ist || "Monthly",
      status: el.status || "ok",
      actionHtml: `<button class="btn btn-secondary btn-xs" onclick="switchAccount('voice_slot','${slotName}')">${ar.voice_slot === slotName ? "★ Active" : "✓ Use Slot"}</button>`,
    });
  });

  stackRows.push({
    stage: "GPU Compute",
    account: colab.primary_account || "shishyan@gmail.com",
    tier: "Colab Pro / L4 GPU",
    balance: `${colab.compute_units_balance ?? "—"} CU`,
    weeklyPace: `${colab.usage_rate_per_hr || 0} CU/hr (~${colab.est_hours_remaining ?? "—"}h left)`,
    pct: colab.active_assignments ? 50 : 10,
    usageLabel: `${colab.active_assignments || 0} active GPU sessions`,
    reset: "Pay-as-you-go CU",
    status: colab.status || "idle",
    actionHtml: (colab.active_sessions || []).length
      ? (colab.active_sessions || []).map((s) => `<button class="btn btn-fix" onclick="triggerFix('colab_stop','${s.endpoint || s.alias}','colab stop -s ${s.endpoint || s.alias}')">⏹ Stop ${s.hardware}</button>`).join(" ")
      : `<span class="muted">Idle</span>`,
  });

  sunoAccts.forEach((s) => {
    stackRows.push({
      stage: "Music Studio",
      account: `${s.handle} (${s.email})`,
      tier: s.plan || "Creator",
      balance: s.credits_left != null ? `${fmtNum(s.credits_left)} cr` : s.note || "Active",
      weeklyPace: "Rolling monthly / catalog",
      pct: 0,
      usageLabel: `${fmtNum(((data.flow_music || {}).suno_catalog || {}).metadata_cached)} tracks cached`,
      reset: "Monthly cycle",
      status: s.status || "ok",
      actionHtml: `<span class="muted">4-stem WAV ready</span>`,
    });
  });

  projects.forEach((p) => {
    const usedPct = p.is_exhausted ? 100 : 0;
    stackRows.push({
      stage: "Channel Publishing",
      account: p.project_id,
      tier: p.client_type || "YouTube Data API v3",
      balance: p.is_exhausted ? "0 units today" : "10,000 units/day",
      weeklyPace: "70,000 units / wk (10k/day)",
      pct: usedPct,
      usageLabel: p.is_exhausted ? "100% Daily Exhausted" : "0% Exhausted · Ready",
      reset: p.next_reset_ist || "12:30 IST",
      status: p.status || "available",
      actionHtml: `<div class="action-group"><button class="btn btn-secondary btn-xs" onclick="switchAccount('youtube_project','${p.project_id}')">${ar.youtube_gcp_project === p.project_id ? "★ Active" : "✓ Use"}</button><button class="btn btn-secondary btn-xs" onclick="triggerFix('youtube_token','${p.project_id}','quota_rotator.py --authorize --project ${p.project_id}')">🔑 OAuth</button></div>`,
    });
  });

  const filteredStack = stackRows.filter((r) => matchesQuery(`${r.stage} ${r.account} ${r.tier} ${r.status}`));
  setText("weekly-stack-pill", `${filteredStack.length} workflow accounts tracked`);
  const stackTbody = document.querySelector("#weekly-all-accounts-table tbody");
  if (stackTbody) {
    stackTbody.innerHTML = filteredStack
      .map((r) => {
        const barCls = r.pct >= 95 ? "bad" : r.pct >= 75 ? "warn" : "";
        return `
        <tr>
          <td><span class="pill pill-sm pill-teal">${r.stage}</span></td>
          <td><strong>${r.account}</strong></td>
          <td class="muted">${r.tier}</td>
          <td><strong>${r.balance}</strong></td>
          <td>${r.weeklyPace}</td>
          <td style="min-width:130px;">
            <div class="progress" style="margin:0 0 4px;"><div class="progress-bar ${barCls}" style="width:${Math.min(100, r.pct)}%"></div></div>
            <span class="weekly-sub">${r.usageLabel}</span>
          </td>
          <td>${r.reset}</td>
          <td><div class="action-group"><span class="pill pill-sm ${pillClass(r.status)}">${r.status}</span>${r.actionHtml}</div></td>
        </tr>`;
      })
      .join("");
  }

  // Weekly Tab Charts
  const daily7d = wsSum.daily_7d || [];
  upsertChart("chart-weekly-daily", {
    type: "bar",
    data: {
      labels: daily7d.map((d) => d.date.slice(5)),
      datasets: [
        { label: "Images", data: daily7d.map((d) => d.images), backgroundColor: TEAL },
        { label: "Videos", data: daily7d.map((d) => d.videos), backgroundColor: VIOLET },
      ],
    },
    options: { responsive: true, maintainAspectRatio: false, scales: { x: { stacked: true }, y: { stacked: true } }, plugins: { legend: { position: "bottom" } } },
  });

  upsertChart("chart-weekly-accounts", {
    type: "bar",
    data: {
      labels: wsAccts.map((a) => a.name),
      datasets: [
        { label: "Veo Weekly % Used", data: wsAccts.map((a) => a.weekly.veo_weekly_pct || 0), backgroundColor: RED, yAxisID: "y" },
        { label: "Monthly Credits % Used", data: wsAccts.map((a) => a.used_pct || 0), backgroundColor: VIOLET, yAxisID: "y" },
        { label: "7d Generations (img+vid)", data: wsAccts.map((a) => (a.weekly.gflow_images_7d || 0) + (a.weekly.gflow_videos_7d || 0)), backgroundColor: TEAL, yAxisID: "y1" },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      scales: {
        y: { type: "linear", position: "left", min: 0, max: 100, title: { display: true, text: "% Used" } },
        y1: { type: "linear", position: "right", min: 0, grid: { drawOnChartArea: false }, title: { display: true, text: "7d Assets" } },
      },
      plugins: { legend: { position: "bottom" } },
    },
  });
}

function applyTabVisibility() {
  document.querySelectorAll(".tab-panel[data-tab-panel]").forEach((panel) => {
    panel.classList.toggle("hidden", panel.dataset.tabPanel !== currentTab);
  });
}

async function renderAll(data) {
  currentData = data;
  document.getElementById("last-updated").textContent = `Updated: ${data.generated_at_ist || data.generated_at_utc}`;
  const browserKeys = getBrowserElKeys();
  const overrides = [];
  for (const item of browserKeys) {
    try {
      overrides.push(await fetchElevenLabsSub(item.key, item.label));
    } catch {
      // ignore offline error
    }
  }
  const elAccounts = [...((data.elevenlabs || {}).accounts || [])];
  for (const ov of overrides) {
    const idx = elAccounts.findIndex((a) => a.key_tail === ov.key_tail);
    if (idx >= 0) elAccounts[idx] = { ...elAccounts[idx], ...ov };
    else elAccounts.push(ov);
  }

  const browserGemKeys = getBrowserGeminiKeys();
  if (browserGemKeys.length) {
    const gem = { ...((data.google || {}).gemini_api || {}) };
    const existingKeys = [...(gem.keys || [])];
    for (const item of browserGemKeys) {
      try {
        const live = await fetchGeminiLive(item.key, item.label);
        const idx = existingKeys.findIndex((k) => k.key_tail === live.keyEntry.key_tail);
        if (idx >= 0) existingKeys[idx] = { ...existingKeys[idx], ...live.keyEntry };
        else existingKeys.push(live.keyEntry);
        if (live.keyEntry.status === "ok" && live.models.length) {
          gem.status = "ok";
          gem.http_status = live.keyEntry.http_status;
          gem.latency_ms = live.keyEntry.latency_ms;
          gem.total_models = live.models.length;
          gem.category_counts = live.categoryCounts;
          const order = ["gemini-2.5-pro", "gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-2.0-flash", "gemini-2.0-flash-lite", "text-embedding-004"];
          const picked = [];
          for (const fn of order) {
            const m = live.models.find((x) => x.name === fn) || live.models.find((x) => x.name.startsWith(fn));
            if (m && !picked.includes(m)) picked.push(m);
          }
          gem.flagship_models = picked.length ? picked : live.models.slice(0, 6);
        }
      } catch {
        // ignore offline error
      }
    }
    gem.keys = existingKeys;
    data = { ...data, google: { ...(data.google || {}), gemini_api: gem } };
  }

  renderAllKPIs(data, elAccounts);
  renderAgentRouter(data, elAccounts);
  renderCharts(data, elAccounts);
  renderReadinessAlerts(data);
  renderGemini(data);
  renderWeeklyLimits(data, elAccounts);
  renderGoogleAI(data);
  renderGflow(data);
  renderFlowMusic(data);
  renderElevenLabs(data, elAccounts);
  renderYouTube(data);
  applyTabVisibility();
}

function setLivePill(mode) {
  const lp = document.getElementById("live-mode-pill");
  if (!lp) return;
  if (mode === "bridge") {
    lp.className = "pill pill-ok";
    lp.textContent = "● Hourly Sync (Local)";
  } else {
    lp.className = "pill pill-teal";
    lp.textContent = "● Hourly Sync (Cloud)";
  }
}

function scheduleNextPoll() {
  if (pollTimerId) clearTimeout(pollTimerId);
  pollTimerId = setTimeout(async () => {
    if (!document.hidden) await fetchLatestStatus({ manual: false });
    scheduleNextPoll();
  }, livePollMs);
}

async function fetchLatestStatus({ manual = false } = {}) {
  try {
    const ac = new AbortController();
    const tid = setTimeout(() => ac.abort(), manual ? 180000 : 3500);
    const url = manual ? `${LOCAL_BRIDGE_URL}?force=1` : `${LOCAL_BRIDGE_URL}?t=${Date.now()}`;
    const res = await fetch(url, { cache: "no-store", signal: ac.signal });
    clearTimeout(tid);
    if (res.ok) {
      livePollMs = 3600000;
      setLivePill("bridge");
      await renderAll(await res.json());
      return true;
    }
  } catch {
    // fallback to static cloud snapshot
  }
  try {
    const res = await fetch(`data/status.json?t=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    livePollMs = 3600000;
    setLivePill("cloud");
    await renderAll(await res.json());
    return true;
  } catch (err) {
    if (manual || !currentData) showAlert(`Failed to load data/status.json: ${err.message}`, 0);
    return false;
  }
}

async function loadInitial() {
  await fetchLatestStatus({ manual: false });
  scheduleNextPoll();
}

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) fetchLatestStatus({ manual: false });
});

setInterval(() => {
  document.querySelectorAll("[data-countdown-ms]").forEach((el) => {
    const ms = Number(el.getAttribute("data-countdown-ms"));
    if (ms > 0) el.textContent = formatCountdown(ms);
  });
}, 1000);

document.querySelectorAll(".tab[data-tab]").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab[data-tab]").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    currentTab = btn.dataset.tab;
    applyTabVisibility();
  });
});

document.getElementById("search-input")?.addEventListener("input", (e) => {
  currentQuery = e.target.value.trim().toLowerCase();
  if (currentData) renderAll(currentData);
});

document.getElementById("btn-local-bridge")?.addEventListener("click", async () => {
  showAlert("Refreshing Gemini & account usage…");
  const ok = await fetchLatestStatus({ manual: true });
  if (ok && document.getElementById("live-mode-pill")?.textContent?.includes("Local")) {
    showAlert("Refreshed live usage from local workstation!");
  } else if (ok) {
    showAlert("Refreshed latest hourly Cloud Snapshot.");
  }
});

document.getElementById("btn-refresh-el-browser").addEventListener("click", async () => {
  const keys = getBrowserElKeys();
  if (!keys.length) {
    document.getElementById("el-modal").showModal();
    return;
  }
  if (currentData) await renderAll(currentData);
  showAlert(`Refreshed ${keys.length} ElevenLabs key(s) from browser localStorage.`);
});

document.getElementById("btn-byo-el").addEventListener("click", () => {
  document.getElementById("el-modal").showModal();
});

document.getElementById("el-modal-cancel").addEventListener("click", () => {
  document.getElementById("el-modal").close();
});

document.getElementById("el-modal-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const label = document.getElementById("el-key-label").value.trim();
  const key = document.getElementById("el-key-value").value.trim();
  if (!label || !key) return;
  const list = getBrowserElKeys().filter((x) => x.key !== key);
  list.push({ label, key });
  saveBrowserElKeys(list);
  document.getElementById("el-modal").close();
  document.getElementById("el-key-label").value = "";
  document.getElementById("el-key-value").value = "";
  if (currentData) await renderAll(currentData);
  showAlert(`Saved "${label}" to browser localStorage and fetched live ElevenLabs status.`);
});

document.getElementById("btn-byo-gemini").addEventListener("click", () => {
  document.getElementById("gemini-modal").showModal();
});

document.getElementById("gemini-modal-cancel").addEventListener("click", () => {
  document.getElementById("gemini-modal").close();
});

document.getElementById("gemini-modal-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const label = document.getElementById("gemini-key-label").value.trim();
  const key = document.getElementById("gemini-key-value").value.trim();
  if (!label || !key) return;
  const list = getBrowserGeminiKeys().filter((x) => x.key !== key);
  list.push({ label, key });
  saveBrowserGeminiKeys(list);
  document.getElementById("gemini-modal").close();
  document.getElementById("gemini-key-label").value = "";
  document.getElementById("gemini-key-value").value = "";
  if (currentData) await renderAll(currentData);
  showAlert(`Saved "${label}" to browser localStorage and fetched live Gemini models & latency.`);
});

document.getElementById("weekly-modal-cancel")?.addEventListener("click", () => {
  document.getElementById("weekly-modal")?.close();
});

document.getElementById("weekly-modal-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const acct = document.getElementById("weekly-acct-name").value.trim();
  if (!acct) return;
  const numOrNull = (id) => {
    const v = document.getElementById(id)?.value?.trim();
    return v === "" || v == null ? null : Number(v);
  };
  const nowMs = Date.now();
  const payload = {
    account: acct,
    veo_weekly_used: numOrNull("weekly-veo-used"),
    veo_weekly_limit: numOrNull("weekly-veo-limit"),
    agy_weekly_pct_left: numOrNull("weekly-agy-w-pct"),
    agy_weekly_reset_hours: numOrNull("weekly-agy-w-hrs"),
    agy_5h_pct_left: numOrNull("weekly-agy-5-pct"),
    agy_5h_reset_hours: numOrNull("weekly-agy-5-hrs"),
  };
  saveWeeklyOverrideLocal(acct, {
    veo_weekly_used: payload.veo_weekly_used,
    veo_weekly_limit: payload.veo_weekly_limit,
    agy_weekly_pct_left: payload.agy_weekly_pct_left,
    agy_weekly_reset_ms: payload.agy_weekly_reset_hours != null ? nowMs + payload.agy_weekly_reset_hours * 3600000 : null,
    agy_5h_pct_left: payload.agy_5h_pct_left,
    agy_5h_reset_ms: payload.agy_5h_reset_hours != null ? nowMs + payload.agy_5h_reset_hours * 3600000 : null,
  });
  document.getElementById("weekly-modal")?.close();
  try {
    const r = await fetch(`${LOCAL_BRIDGE_BASE}/api/weekly-override`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (r.ok) {
      const d = await r.json();
      if (d.status) await renderAll(d.status);
      showAlert(`Saved weekly limits for ${acct} to Local Bridge & browser.`);
      return;
    }
  } catch {
    // bridge offline; browser override already saved
  }
  if (currentData) await renderAll(currentData);
  showAlert(`Saved weekly limits for ${acct} in browser localStorage.`);
});

loadInitial();

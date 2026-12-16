const LOCAL_EL_KEYS_STORAGE = "usage_dashboard_elevenlabs_keys_v1";
const LOCAL_GEMINI_KEYS_STORAGE = "usage_dashboard_gemini_keys_v1";
const LOCAL_GEMINI_PLANS_STORAGE = "usage_dashboard_gemini_plans_v1";
const LOCAL_AGY_TIMERS_STORAGE = "usage_dashboard_agy_timers_v1";
const GEMINI_PLAN_META = {
  Ultra: { label: "Ultra (₹6,500)", monthly: 25000, reset: "5h rolling", resetHours: 5, badge: "pill-violet" },
  Pro: { label: "Pro", monthly: 1000, reset: "5h rolling", resetHours: 5, badge: "pill-teal" },
  Free: { label: "Free", monthly: 100, reset: "Weekly (7d)", resetHours: 168, badge: "pill-ok" },
};
const LOCAL_BRIDGE_BASE = "http://127.0.0.1:8787";
const LOCAL_BRIDGE_URL = `${LOCAL_BRIDGE_BASE}/api/status`;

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

async function triggerFix(type, target, fallbackCmd) {
  if (type === "elevenlabs") {
    document.getElementById("el-modal").showModal();
    return;
  }
  showAlert(`Triggering auth/fix for ${type}:${target}…`, 0);
  try {
    const res = await fetch(`${LOCAL_BRIDGE_BASE}/api/fix`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type, target }),
    });
    const d = await res.json();
    showAlert(d.message || "Fix triggered.", 8000);
    if (d.ok && d.action === "renewed") {
      const sRes = await fetch(`${LOCAL_BRIDGE_URL}?probe_youtube=1`);
      if (sRes.ok) await renderAll(await sRes.json());
    }
  } catch {
    showAlert(
      `Local bridge not running. Start it with: python3 scripts/serve_local.py — or run directly: ${fallbackCmd}`,
      10000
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

const LOCAL_AGY_USAGE_STORAGE = "usage_dashboard_agy_usage_v1";

function getAgyUsageOverrides() {
  try {
    return JSON.parse(localStorage.getItem(LOCAL_AGY_USAGE_STORAGE) || "{}");
  } catch {
    return {};
  }
}

function formatResetFromTs(tsMs) {
  if (!tsMs || tsMs <= Date.now()) return null;
  const diffMin = Math.ceil((tsMs - Date.now()) / 60000);
  const hrs = Math.floor(diffMin / 60);
  const mins = diffMin % 60;
  if (hrs >= 24) return `Resets in ${Math.floor(hrs / 24)}d ${hrs % 24}h`;
  return `Resets in ${hrs}h ${mins}m`;
}

function renderRingSvg(pct) {
  const r = 8.5;
  const c = 2 * Math.PI * r;
  const val = pct == null ? 0 : Math.max(0, Math.min(100, Number(pct)));
  const offset = c * (1 - val / 100);
  const stroke = pct == null ? "#cbd5e1" : val <= 15 ? "#e11d48" : val <= 40 ? "#d97706" : "#16a34a";
  return `<svg class="ring-svg" viewBox="0 0 22 22"><circle class="ring-bg" cx="11" cy="11" r="${r}"/><circle class="ring-fg" cx="11" cy="11" r="${r}" stroke="${stroke}" stroke-dasharray="${c.toFixed(1)}" stroke-dashoffset="${offset.toFixed(1)}"/></svg>`;
}

function renderAgyRow(label, pct, resetText) {
  const cls = pct == null ? "pct-muted" : pct <= 15 ? "pct-low" : pct <= 40 ? "pct-warn" : "pct-good";
  const pctStr = pct == null ? "— left" : `${pct}% left`;
  return `
    <div class="agy-row">
      <div class="agy-row-left">
        <span class="agy-row-label">${label}</span>
        ${resetText ? `<span class="agy-row-reset">${resetText}</span>` : ""}
      </div>
      <div class="agy-row-right">
        <span class="agy-pct ${cls}">${pctStr}</span>
        ${renderRingSvg(pct)}
      </div>
    </div>`;
}

function openAgyModal(accountName, email) {
  const ov = getAgyUsageOverrides()[accountName] || {};
  document.getElementById("agy-modal-title").textContent = `Antigravity Usage — ${accountName} (${email})`;
  document.getElementById("agy-acct-name").value = accountName;
  document.getElementById("agy-gem-w-pct").value = ov.gem_weekly_pct ?? "";
  document.getElementById("agy-gem-w-hrs").value = ov.gem_weekly_reset_ms ? Math.max(0, ((ov.gem_weekly_reset_ms - Date.now()) / 3600000)).toFixed(1) : "";
  document.getElementById("agy-gem-5-pct").value = ov.gem_5h_pct ?? "";
  document.getElementById("agy-gem-5-hrs").value = ov.gem_5h_reset_ms ? Math.max(0, ((ov.gem_5h_reset_ms - Date.now()) / 3600000)).toFixed(1) : "";
  document.getElementById("agy-cg-w-pct").value = ov.cg_weekly_pct ?? "";
  document.getElementById("agy-cg-5-pct").value = ov.cg_5h_pct ?? "";
  document.getElementById("agy-modal").showModal();
}
window.openAgyModal = openAgyModal;

function renderAgyCardsHtml(accounts) {
  const overrides = getAgyUsageOverrides();
  return accounts
    .map((a) => {
      const src = { ...(a.antigravity_usage || {}), ...(overrides[a.name] || {}) };
      const gemWReset = formatResetFromTs(src.gem_weekly_reset_ms) || src.gem_weekly_reset_text || "Weekly window";
      const gem5Reset = formatResetFromTs(src.gem_5h_reset_ms) || src.gem_5h_reset_text || (a.plan === "Free" ? "Weekly plan" : "5h rolling window");
      return `
      <div class="agy-card">
        <div class="agy-card-head">
          <div>
            <span class="acct-cell">${acctBadge(a.name)}<strong>${a.name}</strong></span>
            <div class="agy-row-reset">${a.email} · ${a.remaining_credits != null ? `${fmtNum(a.remaining_credits)} Flow cr` : "Not linked"}</div>
          </div>
          <div style="display:flex;align-items:center;gap:6px;">
            <span class="pill ${a.plan_badge}">${a.plan_label}</span>
            <button class="btn btn-sm btn-secondary" style="padding:3px 7px;" title="Update live Antigravity % left" onclick="openAgyModal('${a.name}','${a.email}')">✎</button>
          </div>
        </div>
        <div class="agy-sec-title">Gemini Models</div>
        ${renderAgyRow("Weekly limit", src.gem_weekly_pct ?? null, gemWReset)}
        ${renderAgyRow("5h limit", src.gem_5h_pct ?? null, gem5Reset)}
        <div class="agy-sec-title">Claude and GPT models</div>
        ${renderAgyRow("Weekly limit", src.cg_weekly_pct ?? null, null)}
        ${renderAgyRow("5h limit", src.cg_5h_pct ?? null, null)}
      </div>`;
    })
    .join("");
}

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

function getWorkspaceGeminiAccounts(data) {
  const g = data.google || {};
  const gem = g.gemini_api || {};
  const gfProfiles = (data.gflow || {}).profiles || [];
  const gfByName = Object.fromEntries(gfProfiles.map((p) => [String(p.profile || "").toLowerCase(), p]));
  const overrides = getGeminiPlanOverrides();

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
    };
  });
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

  // Overview KPIs: Gemini AI Credits -> Google Plan & Cloud -> Colab -> Flow -> Suno -> ElevenLabs -> YouTube
  const wsGemAccts = getWorkspaceGeminiAccounts(data);
  const totalGemCredits = wsGemAccts.reduce((s, a) => s + Number(a.remaining_credits || 0), 0);
  const totalGemQuota = wsGemAccts.reduce((s, a) => s + Number(a.monthly_credits || 0), 0);
  const linkedGemAccts = wsGemAccts.filter((a) => a.authenticated).length;
  const ultraCount = wsGemAccts.filter((a) => a.plan === "Ultra").length;
  const proCount = wsGemAccts.filter((a) => a.plan === "Pro").length;
  const freeCount = wsGemAccts.filter((a) => a.plan === "Free").length;

  const okTokensOv = (g.youtube_tokens || []).filter((t) => t.status === "ok").length;
  const totalTokensOv = (g.youtube_tokens || []).length;
  const elRunwayEps = Math.floor(Number(el.total_remaining_chars || 0) / 3500);

  renderKpiStrip("kpi-overview", [
    { label: "1. Brain (Gemini)", icon: ICONS.sparkle, theme: "theme-violet", value: `${fmtNum(totalGemCredits)} credits`, meta: `${ultraCount} Ultra (5h) · ${proCount} Pro (5h) · ${freeCount} Free (7d)` },
    { label: "2. Voice (ElevenLabs)", icon: ICONS.mic, theme: "theme-green", value: `${fmtNum(el.total_remaining_chars)} chars`, meta: `~${fmtNum(elRunwayEps)} episodes runway · Resets ${elAccounts[0]?.reset_ist || "—"}` },
    { label: "3. Visuals (Flow)", icon: ICONS.flow, theme: "theme-rose", value: `${fmtNum(gf.total_credits)} credits`, meta: `${okProfiles}/${gf.count || 0} profiles auth'd · Video & Image` },
    { label: "4. Compute (Colab)", icon: ICONS.cpu, theme: "theme-teal", value: `${colab.compute_units_balance ?? "—"} CU`, meta: `${colab.active_assignments || 0} GPUs (${colab.usage_rate_per_hr || 0}/hr · ~${colab.est_hours_remaining ?? "—"}h left)` },
    { label: "5. Publish (YouTube)", icon: ICONS.yt, theme: "theme-red", value: `${okTokensOv}/${totalTokensOv} tokens OK`, meta: `${availProjects}/${projects.length} API projects (${fmtNum(availProjects * 10000)} units/day)` },
    { label: "6. Music (Suno)", icon: ICONS.music, theme: "theme-amber", value: `${fmtNum((fm.suno_catalog || {}).metadata_cached)} tracks`, meta: `4-stem WAVs: ${(fm.studio_music_stems || {}).all_present ? "Ready" : "Missing"} · Drive ${fmtBytes(drive.free_bytes)} free` },
  ]);

  // Gemini Usage KPIs
  renderKpiStrip("kpi-gemini", [
    { label: "Total Gemini Credits Left", icon: ICONS.sparkle, value: fmtNum(totalGemCredits), meta: `of ${fmtNum(totalGemQuota)} monthly quota across ${wsGemAccts.length} accounts` },
    { label: "Workspace Plans", icon: ICONS.sparkle, value: `${ultraCount}U · ${proCount}P · ${freeCount}F`, meta: `Ultra (25K) · Pro (1K) · Free (100)` },
    { label: "Synced Google Accounts", icon: ICONS.cloud, value: `${linkedGemAccts} / ${wsGemAccts.length}`, meta: `${wsGemAccts.length - linkedGemAccts} need gflow/auth link` },
    { label: "Gemini API Health", icon: ICONS.cpu, value: String(gem.status || "unknown").toUpperCase(), meta: `Key ${gem.key_tail || "—"} · ${gem.latency_ms != null ? `${gem.latency_ms} ms` : `HTTP ${gem.http_status || "—"}`}` },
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
  const sunoAccts = fm.suno_accounts || [];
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
  const ovPill = document.getElementById("overview-gemini-pill");
  if (ovPill) {
    ovPill.textContent = `${fmtNum(totalRem)} credits left · ${wsAccts.filter((a) => a.plan === "Ultra").length} Ultra (₹6,500) · ${wsAccts.filter((a) => a.plan === "Pro").length} Pro · ${wsAccts.filter((a) => a.plan === "Free").length} Free`;
  }

  // Render 4-ring Antigravity Usage cards in BOTH Mission Control (Overview) and 1. Brain (Gemini)
  const agyCardsHtml = renderAgyCardsHtml(filteredAccts);
  const ovGrid = document.getElementById("overview-agy-grid");
  if (ovGrid) ovGrid.innerHTML = agyCardsHtml;
  const gemGrid = document.getElementById("gemini-agy-grid");
  if (gemGrid) gemGrid.innerHTML = agyCardsHtml;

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

  // Chart 2: Workspace Plan Breakdown (Ultra / Pro / Free)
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

  // Table: All Workspace Google Accounts — Gemini Credits (Ultra / Pro / Free)
  const acctTbody = document.querySelector("#gemini-accounts-table tbody");
  if (acctTbody) {
    acctTbody.innerHTML = filteredAccts
      .map((a) => {
        const pct = a.used_pct != null ? Math.min(100, a.used_pct) : 0;
        const barCls = pct >= 95 ? "bad" : pct >= 80 ? "warn" : "";
        const planSelect = `<select class="btn btn-sm btn-secondary" style="padding:2px 6px;" onchange="setGeminiPlanOverride('${a.name}', this.value)">
          <option value="Ultra" ${a.plan === "Ultra" ? "selected" : ""}>Ultra (₹6,500 · 25K)</option>
          <option value="Pro" ${a.plan === "Pro" ? "selected" : ""}>Pro (1K)</option>
          <option value="Free" ${a.plan === "Free" ? "selected" : ""}>Free (100)</option>
        </select>`;
        return `
        <tr>
          <td><span class="acct-cell">${acctBadge(a.name)}<strong>${a.name}</strong></span></td>
          <td>${a.email}</td>
          <td>${planSelect}</td>
          <td><strong>${a.remaining_credits != null ? fmtNum(a.remaining_credits) : "—"}</strong></td>
          <td>${fmtNum(a.monthly_credits)} / mo</td>
          <td><div><strong>${a.antigravity_reset}</strong></div><div style="margin-top:4px;">${renderAgyTimerCell(a.name, a.plan)}</div></td>
          <td style="min-width:120px;">
            ${a.used_pct != null ? `<div class="progress" style="margin:0 0 4px;"><div class="progress-bar ${barCls}" style="width:${pct}%"></div></div><span class="muted">${a.used_pct}% used</span>` : `<span class="muted">Not synced</span>`}
          </td>
          <td>
            <span class="pill ${pillClass(a.authenticated ? "ok" : a.status)}">${a.authenticated ? "synced" : a.status}</span>
            ${!a.authenticated ? `<button class="btn btn-fix" onclick="triggerFix('gflow','${a.name}','gflow auth login --browser chrome --profile ${a.name}')">⚡ Link</button>` : `<a href="https://one.google.com/ai" target="_blank" rel="noopener" style="margin-left:6px;">Plan ↗</a>`}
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
        <td><strong>${p.authenticated ? fmtNum(p.credits) : "—"}</strong></td>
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
  renderCharts(data, elAccounts);
  renderReadinessAlerts(data);
  renderGemini(data);
  renderGoogleAI(data);
  renderGflow(data);
  renderFlowMusic(data);
  renderElevenLabs(data, elAccounts);
  renderYouTube(data);
  applyTabVisibility();
}

async function loadInitial() {
  try {
    const res = await fetch("data/status.json", { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    await renderAll(await res.json());
  } catch (err) {
    showAlert(`Failed to load data/status.json: ${err.message}`, 0);
  }
}

document.querySelectorAll(".tab[data-tab]").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab[data-tab]").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    currentTab = btn.dataset.tab;
    applyTabVisibility();
  });
});

document.getElementById("search-input").addEventListener("input", (e) => {
  currentQuery = e.target.value.trim().toLowerCase();
  if (currentData) renderAll(currentData);
});

document.getElementById("btn-local-bridge").addEventListener("click", async () => {
  showAlert("Querying local bridge at http://127.0.0.1:8787/api/status …");
  try {
    const res = await fetch(`${LOCAL_BRIDGE_URL}?probe_youtube=1`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    await renderAll(await res.json());
    showAlert("Refreshed live status from local workstation bridge!");
  } catch {
    showAlert("Local bridge not running. Start it with: python3 scripts/serve_local.py");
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

document.getElementById("agy-modal-cancel").addEventListener("click", () => {
  document.getElementById("agy-modal").close();
});

document.getElementById("agy-modal-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = document.getElementById("agy-acct-name").value;
  if (!name) return;
  const numOrNull = (id) => {
    const v = document.getElementById(id).value.trim();
    return v === "" ? null : Number(v);
  };
  const map = getAgyUsageOverrides();
  const wHrs = numOrNull("agy-gem-w-hrs");
  const h5Hrs = numOrNull("agy-gem-5-hrs");
  map[name] = {
    gem_weekly_pct: numOrNull("agy-gem-w-pct"),
    gem_weekly_reset_ms: wHrs != null ? Date.now() + wHrs * 3600000 : null,
    gem_5h_pct: numOrNull("agy-gem-5-pct"),
    gem_5h_reset_ms: h5Hrs != null ? Date.now() + h5Hrs * 3600000 : null,
    cg_weekly_pct: numOrNull("agy-cg-w-pct"),
    cg_5h_pct: numOrNull("agy-cg-5-pct"),
  };
  localStorage.setItem(LOCAL_AGY_USAGE_STORAGE, JSON.stringify(map));
  document.getElementById("agy-modal").close();
  if (currentData) await renderAll(currentData);
  showAlert(`Updated live Antigravity usage for ${name}.`);
});

loadInitial();
// Auto-refresh dashboard data every hour
setInterval(loadInitial, 3600 * 1000);

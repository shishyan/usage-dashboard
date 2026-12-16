const LOCAL_EL_KEYS_STORAGE = "usage_dashboard_elevenlabs_keys_v1";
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

  // Overview KPIs: Google Account Plan & Cloud Credits FIRST -> Colab -> Flow -> Flow Music -> ElevenLabs -> YouTube
  renderKpiStrip("kpi-overview", [
    { label: "1. Google Plan & Cloud Pool", icon: ICONS.cloud, value: `${availProjects}/${projects.length} projects`, meta: `${fmtNum(availProjects * 10000)} YT units/day · Resets ${projects[0]?.next_reset_ist || "12:30 IST"}` },
    { label: "2. Colab GPU Credits", icon: ICONS.cpu, value: `${colab.compute_units_balance ?? "—"} CU`, meta: `${colab.active_assignments || 0} GPUs (${colab.usage_rate_per_hr || 0}/hr · ~${colab.est_hours_remaining ?? "—"}h left)` },
    { label: "3. Google Flow (gflow)", icon: ICONS.flow, value: `${fmtNum(gf.total_credits)} credits`, meta: `${okProfiles}/${gf.count || 0} profiles active` },
    { label: "4. Flow Music & Suno", icon: ICONS.music, value: `${fmtNum((fm.suno_catalog || {}).metadata_cached)} tracks`, meta: `4-stem WAVs: ${(fm.studio_music_stems || {}).all_present ? "Ready" : "Missing"}` },
    { label: "5. ElevenLabs (Primary: GKD)", icon: ICONS.mic, value: `${fmtNum(el.total_remaining_chars)} chars`, meta: `Resets ${elAccounts[0]?.reset_ist || "—"}` },
    { label: "6. YouTube Network", icon: ICONS.yt, value: `${fmtNum(totalSubs)} subs`, meta: `${fmtNum(totalViews)} total views` },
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

  // Flow Music & Suno KPIs
  const sunoAccts = fm.suno_accounts || [];
  renderKpiStrip("kpi-flow-music", [
    { label: "Suno Accounts", icon: ICONS.music, value: `${sunoAccts.length} tracked`, meta: sunoAccts.map((s) => s.handle).join(" · ") },
    { label: "Flow Music Pool", icon: ICONS.music, value: `${fmtNum(gf.total_credits)} credits`, meta: `${okProfiles} active Flow profiles` },
    { label: "Suno Catalog & Stems", icon: ICONS.music, value: `${fmtNum((fm.suno_catalog || {}).metadata_cached)} tracks`, meta: `4-stem WAVs: ${(fm.studio_music_stems || {}).all_present ? "All 4 ready" : "Incomplete"}` },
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

  upsertChart("chart-music-tab", {
    type: "bar",
    data: {
      labels: ["Suno Meta Tracks", "Flow Credits", "Studio WAV Stems"],
      datasets: [{ label: "Count", data: [(fm.suno_catalog || {}).metadata_cached || 0, (data.gflow || {}).total_credits || 0, 4], backgroundColor: [VIOLET, TEAL, GREEN] }],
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
    { title: "Gemini API Key", mild: "mild-teal", status: gem.status, rows: [["Key Tail", gem.key_tail || "—"], ["HTTP Status", gem.http_status || "—"]] },
  ]
    .map(
      (c) => `
      <div class="card ${c.mild}">
        <div class="card-top"><span class="card-title">${c.title}</span><span class="pill ${pillClass(c.status)}">${c.status}</span></div>
        ${c.rows.map(([k, v]) => `<div class="kv"><span>${k}</span><strong>${v}</strong></div>`).join("")}
      </div>`
    )
    .join("");

  const gemAccts = (g.gemini_accounts || {}).accounts || [];
  const gemSub = document.getElementById("gemini-weekly-sub");
  if (gemSub && g.gemini_accounts) {
    gemSub.textContent = `Total: ${g.gemini_accounts.total_weekly_used}/${g.gemini_accounts.total_weekly_limit} used (${g.gemini_accounts.total_weekly_remaining} remaining) · Resets ${g.gemini_accounts.next_reset_ist} · Auto-refresh 30s`;
  }
  const gemGrid = document.getElementById("gemini-weekly-grid");
  if (gemGrid) {
    gemGrid.innerHTML = gemAccts.length
      ? gemAccts
          .map(
            (a) => `
          <div class="card mild-teal">
            <div class="card-top">
              <span class="card-title">${a.account}</span>
              <span class="pill ${pillClass(a.status)}">${a.status}</span>
            </div>
            <div class="kv"><span>Tier</span><strong>${a.tier}</strong></div>
            <div class="kv"><span>Weekly Used / Limit</span><strong>${a.weekly_used} / ${a.weekly_limit} (${a.pct_used}%)</strong></div>
            <div class="kv"><span>Weekly Remaining</span><strong>${a.weekly_remaining}</strong></div>
            <div class="kv"><span>Next Reset</span><strong>${a.next_reset_ist}</strong></div>
            <div class="kv"><span>Note</span><strong>${a.note || "—"}</strong></div>
          </div>`
          )
          .join("")
      : `<div class="card"><p class="muted">No Gemini account weekly data found.</p></div>`;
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

  const cards = [
    ...sunoAccts.map((s, i) => ({
      title: `Suno ${s.handle}`,
      mild: i % 2 === 0 ? "mild-violet" : "mild-teal",
      status: s.status,
      rows: [["Google Account", s.email], ["Credits Left", s.credits_left != null ? fmtNum(s.credits_left) : "—"], ["Plan", s.plan || "—"], ["Status Note", s.note || "—"]],
    })),
    { title: "Google Flow Music & Audio", mild: "mild-green", status: pool.active_profiles > 0 ? "ok" : "warn", rows: [["Shared Flow Credits", fmtNum(pool.shared_credits)], ["Active Profiles", `${pool.active_profiles || 0} / ${pool.total_profiles || 0}`], ["gflow audio SFX", `${fmtNum(sfx.elevenlabs_remaining_chars)} EL chars`]] },
    { title: "Suno Catalog & 4-Stem WAVs", mild: "mild-teal", status: stems.all_present ? "ok" : "warn", rows: [["Suno Meta Cached", fmtNum(sunoCat.metadata_cached)], ["Suno Lyrics Cached", fmtNum(sunoCat.lyrics_cached)], ["4-Stem Studio WAVs", stems.all_present ? "All 4 ready" : "Missing stems"]] },
  ];

  const fmCardsEl = document.getElementById("flow-music-cards");
  if (fmCardsEl) fmCardsEl.innerHTML = cards
    .filter((c) => matchesQuery(`${c.title} ${JSON.stringify(c.rows)}`))
    .map(
      (c) => `
      <div class="card ${c.mild}">
        <div class="card-top"><span class="card-title">${c.title}</span><span class="pill ${pillClass(c.status)}">${c.status}</span></div>
        ${c.rows.map(([k, v]) => `<div class="kv"><span>${k}</span><strong>${v}</strong></div>`).join("")}
      </div>`
    )
    .join("");

  const gemAccts = (g.gemini_accounts || {}).accounts || [];
  const gemSub = document.getElementById("gemini-weekly-sub");
  if (gemSub && g.gemini_accounts) {
    gemSub.textContent = `Total: ${g.gemini_accounts.total_weekly_used}/${g.gemini_accounts.total_weekly_limit} used (${g.gemini_accounts.total_weekly_remaining} remaining) · Resets ${g.gemini_accounts.next_reset_ist} · Auto-refresh 30s`;
  }
  const gemGrid = document.getElementById("gemini-weekly-grid");
  if (gemGrid) {
    gemGrid.innerHTML = gemAccts.length
      ? gemAccts
          .map(
            (a) => `
          <div class="card mild-teal">
            <div class="card-top">
              <span class="card-title">${a.account}</span>
              <span class="pill ${pillClass(a.status)}">${a.status}</span>
            </div>
            <div class="kv"><span>Tier</span><strong>${a.tier}</strong></div>
            <div class="kv"><span>Weekly Used / Limit</span><strong>${a.weekly_used} / ${a.weekly_limit} (${a.pct_used}%)</strong></div>
            <div class="kv"><span>Weekly Remaining</span><strong>${a.weekly_remaining}</strong></div>
            <div class="kv"><span>Next Reset</span><strong>${a.next_reset_ist}</strong></div>
            <div class="kv"><span>Note</span><strong>${a.note || "—"}</strong></div>
          </div>`
          )
          .join("")
      : `<div class="card"><p class="muted">No Gemini account weekly data found.</p></div>`;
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

  renderAllKPIs(data, elAccounts);
  renderCharts(data, elAccounts);
  renderReadinessAlerts(data);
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

loadInitial();

// Near-real-time auto-refresh every 30s (tries Local Bridge first, then static status.json?t=...)
setInterval(async () => {
  try {
    const r = await fetch(`http://127.0.0.1:8787/api/status?t=${Date.now()}`, { cache: "no-store" });
    if (r.ok) {
      currentData = await r.json();
      await renderAll(currentData);
      return;
    }
  } catch (_) {}
  try {
    const r2 = await fetch(`data/status.json?t=${Date.now()}`, { cache: "no-store" });
    if (r2.ok) {
      currentData = await r2.json();
      await renderAll(currentData);
    }
  } catch (_) {}
}, 30000);

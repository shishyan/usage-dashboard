const LOCAL_EL_KEYS_STORAGE = "usage_dashboard_elevenlabs_keys_v1";
const LOCAL_BRIDGE_BASE = "http://127.0.0.1:8787";
const LOCAL_BRIDGE_URL = `${LOCAL_BRIDGE_BASE}/api/status`;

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
  if (["partial", "quota_exceeded", "exhausted", "warn", "cookie_not_configured", "not_linked", "not_linked_to_cli"].includes(s)) return "pill-warn";
  return "pill-bad";
};

function showAlert(msg, timeoutMs = 6000) {
  const el = document.getElementById("alert-banner");
  el.textContent = msg;
  el.classList.remove("hidden");
  if (timeoutMs > 0) setTimeout(() => el.classList.add("hidden"), timeoutMs);
}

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

function renderKPIs(data) {
  const g = data.google || {};
  const colab = g.google_colab || {};
  const gem = g.gemini_api || {};
  const projects = g.cloud_projects || [];
  const availProjects = projects.filter((p) => !p.is_exhausted).length;
  const gf = data.gflow || {};
  const okProfiles = (gf.profiles || []).filter((p) => p.authenticated).length;
  const fm = data.flow_music || {};
  const el = data.elevenlabs || {};
  const channels = g.youtube_channels || [];
  const totalSubs = channels.reduce((s, c) => s + Number(c.subscribers || 0), 0);
  const totalViews = channels.reduce((s, c) => s + Number(c.total_views || 0), 0);

  // Ordered: 1. Google AI & Colab -> 2. Cloud Quota -> 3. gflow -> 4. Flow Music -> 5. ElevenLabs -> 6. YouTube
  const kpis = [
    {
      label: "1. Google AI & Colab GPU",
      icon: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/><path d="M9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 14h3M1 9h3M1 14h3"/></svg>`,
      value: colab.compute_units_balance != null ? `${colab.compute_units_balance} CU` : "—",
      meta: `${colab.active_assignments || 0} GPUs (${colab.usage_rate_per_hr || 0}/hr) · Gemini ${gem.status || "—"}`,
    },
    {
      label: "Cloud Console Quota",
      icon: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 10h-1.26A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z"/></svg>`,
      value: `${availProjects} / ${projects.length} projects`,
      meta: `${fmtNum(availProjects * 10000)} YT API units/day ready`,
    },
    {
      label: "2. Google Flow (gflow)",
      icon: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2"/></svg>`,
      value: `${fmtNum(gf.total_credits)} credits`,
      meta: `${okProfiles} / ${gf.count || 0} profiles authenticated`,
    },
    {
      label: "3. Flow Music & Suno",
      icon: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>`,
      value: `${fmtNum((fm.suno_catalog || {}).metadata_cached)} tracks`,
      meta: `4-stem WAVs: ${(fm.studio_music_stems || {}).all_present ? "Ready" : "Missing"}`,
    },
    {
      label: "4. ElevenLabs (Primary: GKD)",
      icon: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/></svg>`,
      value: `${fmtNum(el.total_remaining_chars)} chars`,
      meta: `${fmtNum(el.total_used_chars)} / ${fmtNum(el.total_limit_chars)} used`,
    },
    {
      label: "5. YouTube Network",
      icon: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="5 3 19 12 5 21 5 3"/></svg>`,
      value: `${fmtNum(totalSubs)} subs`,
      meta: `${fmtNum(totalViews)} total views · ${channels.length} channels`,
    },
  ];

  document.getElementById("kpi-grid").innerHTML = kpis
    .map(
      (k) => `
      <div class="kpi-card">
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

function renderReadinessAlerts(data) {
  const alerts = [];
  const g = data.google || {};
  const colab = g.google_colab || {};
  const gf = data.gflow || {};
  const el = data.elevenlabs || {};

  if ((colab.compute_units_balance || 0) < 50) {
    alerts.push({ title: "Colab Compute Units Low", status: "warn", detail: `Only ${colab.compute_units_balance} CU left.` });
  } else {
    alerts.push({
      title: "Colab GPU Pool Healthy",
      status: "ok",
      detail: `${colab.compute_units_balance} CU (~${Math.floor((colab.compute_units_balance || 0) / (colab.usage_rate_per_hr || 6.2))}h at current rate).`,
    });
  }

  const badFlow = (gf.profiles || []).filter((p) => !p.authenticated);
  if (badFlow.length) {
    alerts.push({
      title: `${badFlow.length} gflow Profile(s) Need Auth`,
      status: "warn",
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
      detail: lowEl.map((a) => `${a.label}: ${fmtNum(a.remaining_chars)} chars left (resets ${a.reset_ist})`).join("; "),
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
      detail: `${badTokens.filter((t) => t.status === "quota_exceeded").length} quota_exceeded, ${badTokens.filter((t) => t.status === "error").length} expired/revoked.`,
      fixType: "youtube_token",
      fixTarget: firstErr.name,
      fixLabel: "Re-Auth Token",
      fallbackCmd: `python3 tools/quota_rotator.py --authorize`,
    });
  }

  const warnCount = alerts.filter((a) => a.status !== "ok").length;
  const pill = document.getElementById("readiness-pill");
  pill.className = `pill ${warnCount ? "pill-warn" : "pill-ok"}`;
  pill.textContent = warnCount ? `${warnCount} item(s) to watch` : "All systems go";

  document.getElementById("readiness-alerts").innerHTML = alerts
    .map(
      (a) => `
      <div class="card">
        <div class="card-top">
          <span class="card-title">${a.title}</span>
          <span class="pill ${pillClass(a.status)}">${a.status}</span>
        </div>
        <div class="kpi-meta">${a.detail}</div>
        ${
          a.fixType
            ? `<div><button class="btn btn-fix" onclick="triggerFix('${a.fixType}','${a.fixTarget}','${a.fallbackCmd}')">⚡ ${a.fixLabel}</button></div>`
            : ""
        }
      </div>`
    )
    .join("");
}

function renderCharts(data) {
  const elAccounts = (data.elevenlabs || {}).accounts || [];
  const gfProfiles = ((data.gflow || {}).profiles || []).filter((p) => p.authenticated);
  const channels = (data.google || {}).youtube_channels || [];
  const drive = (data.google || {}).google_drive || {};

  Chart.defaults.color = "#475569";
  Chart.defaults.borderColor = "#e2e8f0";

  const usedTB = Number(((drive.used_bytes || 0) / 1e12).toFixed(2));
  const freeTB = Number(((drive.free_bytes || 0) / 1e12).toFixed(2));
  upsertChart("chart-drive", {
    type: "doughnut",
    data: {
      labels: [`Drive Used (${usedTB} TB)`, `Drive Free (${freeTB} TB)`],
      datasets: [{ data: [usedTB, freeTB], backgroundColor: ["#f59e0b", "#22c55e"], borderWidth: 0 }],
    },
    options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: "bottom" } } },
  });

  upsertChart("chart-gflow", {
    type: "bar",
    data: {
      labels: gfProfiles.map((p) => p.profile),
      datasets: [
        { label: "Flow Credits", data: gfProfiles.map((p) => p.credits || 0), backgroundColor: ["#38bdf8", "#22c55e", "#818cf8"] },
      ],
    },
    options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } } },
  });

  upsertChart("chart-elevenlabs", {
    type: "doughnut",
    data: {
      labels: elAccounts.flatMap((a) => [`${a.label} Remaining`, `${a.label} Used`]),
      datasets: [
        {
          data: elAccounts.flatMap((a) => [a.remaining_chars || 0, a.used_chars || 0]),
          backgroundColor: ["#22c55e", "#1e293b", "#38bdf8", "#ef4444"],
          borderWidth: 0,
        },
      ],
    },
    options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: "bottom" } } },
  });

  upsertChart("chart-elevenlabs-bars", {
    type: "bar",
    data: {
      labels: elAccounts.map((a) => a.label),
      datasets: [
        { label: "Remaining Chars", data: elAccounts.map((a) => a.remaining_chars || 0), backgroundColor: "#22c55e" },
        { label: "Used Chars", data: elAccounts.map((a) => a.used_chars || 0), backgroundColor: "#38bdf8" },
      ],
    },
    options: {
      indexAxis: "y",
      responsive: true,
      maintainAspectRatio: false,
      scales: { x: { stacked: true }, y: { stacked: true } },
    },
  });

  upsertChart("chart-youtube", {
    type: "bar",
    data: {
      labels: channels.map((c) => c.handle),
      datasets: [
        { label: "Total Views", data: channels.map((c) => c.total_views || 0), backgroundColor: "#818cf8" },
        { label: "Subscribers", data: channels.map((c) => c.subscribers || 0), backgroundColor: "#38bdf8" },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      scales: { y: { type: "logarithmic" } },
      plugins: { legend: { position: "bottom" } },
    },
  });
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
          (s) => `
        <div class="card">
          <div class="card-top">
            <span class="card-title">GPU ${s.hardware} (${s.shape})</span>
            <span class="pill pill-ok">${s.variant}</span>
          </div>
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
        <td><strong>${a.name}</strong></td>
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
        <td>${fmtNum(p.daily_quota_units)} / day</td>
        <td><span class="pill ${pillClass(p.status)}">${p.status}</span></td>
        <td><a href="${p.console_url}" target="_blank" rel="noopener">Quotas ↗</a></td>
      </tr>`
    )
    .join("");

  const infra = [
    {
      title: "Google Drive (rclone gdrive:)",
      status: drive.status,
      rows: [
        ["Used / Total", `${fmtBytes(drive.used_bytes)} / ${fmtBytes(drive.total_bytes)}`],
        ["Free Space", `${fmtBytes(drive.free_bytes)}`],
        ["Trashed", fmtBytes(drive.trashed_bytes)],
      ],
    },
    {
      title: "Gemini API Key",
      status: gem.status,
      rows: [
        ["Key Tail", gem.key_tail || "—"],
        ["HTTP Status", gem.http_status || "—"],
      ],
    },
  ];

  document.getElementById("google-infra-cards").innerHTML = infra
    .map(
      (c) => `
      <div class="card">
        <div class="card-top">
          <span class="card-title">${c.title}</span>
          <span class="pill ${pillClass(c.status)}">${c.status}</span>
        </div>
        ${c.rows.map(([k, v]) => `<div class="kv"><span>${k}</span><strong>${v}</strong></div>`).join("")}
      </div>`
    )
    .join("");
}

function renderGflow(data) {
  const gf = data.gflow || {};
  const pill = document.getElementById("gflow-summary-pill");
  pill.className = `pill ${pillClass(gf.status)}`;
  pill.textContent = `${gf.total_credits || 0} total credits · ${gf.status || "unknown"}`;

  const rows = (gf.profiles || []).filter((p) =>
    matchesQuery(`${p.profile} ${p.email} ${p.status} ${p.error || ""}`)
  );
  document.querySelector("#gflow-table tbody").innerHTML = rows
    .map(
      (p) => `
      <tr>
        <td><strong>${p.profile}</strong> ${p.is_default ? '<span class="pill">default</span>' : ""}</td>
        <td>${p.email || "—"}</td>
        <td><span class="pill ${pillClass(p.authenticated ? "ok" : p.status)}">${p.authenticated ? "ok" : p.error_type || p.status}</span></td>
        <td><strong>${p.authenticated ? fmtNum(p.credits) : "—"}</strong></td>
        <td class="muted">
          ${
            p.authenticated
              ? p.sku
                ? `SKU: ${p.sku}`
                : "Ready"
              : `<button class="btn btn-fix" onclick="triggerFix('gflow','${p.profile}','gflow auth open --profile ${p.profile}')">⚡ Fix Auth</button> <span>${p.error || ""}</span>`
          }
        </td>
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
    ...sunoAccts.map((s) => ({
      title: `Suno ${s.handle}`,
      status: s.status,
      rows: [
        ["Google Account", s.email],
        ["Credits Left", s.credits_left != null ? fmtNum(s.credits_left) : "—"],
        ["Plan", s.plan || "—"],
        ["Status Note", s.note || "—"],
      ],
    })),
    {
      title: "Google Flow Music & Audio",
      status: pool.active_profiles > 0 ? "ok" : "warn",
      rows: [
        ["Shared Flow Credits", fmtNum(pool.shared_credits)],
        ["Active Profiles", `${pool.active_profiles || 0} / ${pool.total_profiles || 0}`],
        ["gflow audio SFX", `${fmtNum(sfx.elevenlabs_remaining_chars)} EL chars`],
      ],
    },
    {
      title: "Suno Catalog & 4-Stem WAVs",
      status: stems.all_present ? "ok" : "warn",
      rows: [
        ["Suno Meta Cached", fmtNum(sunoCat.metadata_cached)],
        ["Suno Lyrics Cached", fmtNum(sunoCat.lyrics_cached)],
        ["4-Stem Studio WAVs", stems.all_present ? "All 4 ready" : "Missing stems"],
      ],
    },
  ];

  document.getElementById("flow-music-cards").innerHTML = cards
    .filter((c) => matchesQuery(`${c.title} ${JSON.stringify(c.rows)}`))
    .map(
      (c) => `
      <div class="card">
        <div class="card-top">
          <span class="card-title">${c.title}</span>
          <span class="pill ${pillClass(c.status)}">${c.status}</span>
        </div>
        ${c.rows.map(([k, v]) => `<div class="kv"><span>${k}</span><strong>${v}</strong></div>`).join("")}
      </div>`
    )
    .join("");
}

function renderElevenLabs(data, browserOverrides = []) {
  const el = data.elevenlabs || {};
  const accounts = [...(el.accounts || [])];
  for (const ov of browserOverrides) {
    const idx = accounts.findIndex((a) => a.key_tail === ov.key_tail);
    if (idx >= 0) accounts[idx] = { ...accounts[idx], ...ov };
    else accounts.push(ov);
  }

  const filtered = accounts.filter((a) => matchesQuery(`${a.label} ${a.tier} ${a.key_tail}`));
  document.getElementById("elevenlabs-cards").innerHTML = filtered
    .map((a) => {
      const pct = Number(a.used_pct || 0);
      const barCls = pct >= 95 ? "bad" : pct >= 80 ? "warn" : "";
      return `
        <div class="card">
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
          ${actions
            .map(
              (x) => `
            <tr>
              <td>P${x.priority}</td>
              <td>${x.channel || "—"}</td>
              <td>${x.title_ta || x.id}</td>
              <td>${fmtNum(x.estimated_chars)}</td>
              <td><span class="pill pill-warn">${x.status}</span></td>
            </tr>`
            )
            .join("")}
        </tbody>
      </table>
    </div>`;
}

function renderYouTube(data) {
  const g = data.google || {};
  const channels = (g.youtube_channels || []).filter((c) =>
    matchesQuery(`${c.handle} ${c.title} ${c.account}`)
  );
  const totalSubs = channels.reduce((s, c) => s + Number(c.subscribers || 0), 0);
  const totalViews = channels.reduce((s, c) => s + Number(c.total_views || 0), 0);
  document.getElementById("yt-totals-pill").textContent = `${fmtNum(totalSubs)} subs · ${fmtNum(totalViews)} total views`;

  document.querySelector("#channels-table tbody").innerHTML = channels
    .map(
      (c) => `
      <tr>
        <td><strong>${c.title}</strong></td>
        <td><code>${c.handle}</code></td>
        <td>${c.account}</td>
        <td><strong>${fmtNum(c.subscribers)}</strong></td>
        <td><strong>${fmtNum(c.total_views)}</strong></td>
        <td>${fmtNum(c.video_count)}</td>
        <td><a href="${c.studio_url}" target="_blank" rel="noopener">Open Studio ↗</a></td>
      </tr>`
    )
    .join("");

  const tokens = (g.youtube_tokens || []).filter((t) =>
    matchesQuery(`${t.name} ${t.channel_title || ""} ${t.status}`)
  );
  document.querySelector("#tokens-table tbody").innerHTML = tokens
    .map(
      (t) => `
      <tr>
        <td><code>${t.name}</code></td>
        <td>${t.channel_title || "—"}</td>
        <td>${t.expiry ? t.expiry.slice(0, 10) : "—"}</td>
        <td>
          <span class="pill ${pillClass(t.status)}">${t.status}</span>
          ${
            t.status === "error"
              ? `<button class="btn btn-fix" onclick="triggerFix('youtube_token','${t.name}','python3 tools/quota_rotator.py --authorize')">⚡ Fix Auth</button>`
              : ""
          }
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
  renderKPIs(data);
  renderReadinessAlerts(data);
  renderCharts(data);
  renderGoogleAI(data);
  renderGflow(data);
  renderFlowMusic(data);
  renderElevenLabs(data, overrides);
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

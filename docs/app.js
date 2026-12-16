const LOCAL_EL_KEYS_STORAGE = "usage_dashboard_elevenlabs_keys_v1";
const LOCAL_BRIDGE_URL = "http://127.0.0.1:8787/api/status";

let currentData = null;
let currentFilter = "all";
let currentQuery = "";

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
  if (["ok", "available", "active", "idle", "configured"].includes(s)) return "pill-ok";
  if (["partial", "quota_exceeded", "exhausted", "warn"].includes(s)) return "pill-warn";
  return "pill-bad";
};

function showAlert(msg, timeoutMs = 6000) {
  const el = document.getElementById("alert-banner");
  el.textContent = msg;
  el.classList.remove("hidden");
  if (timeoutMs > 0) {
    setTimeout(() => el.classList.add("hidden"), timeoutMs);
  }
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
    return {
      label,
      key_tail: `...${apiKey.slice(-4)}`,
      status: "error",
      error: `HTTP ${res.status}`,
      browser_live: true,
    };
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

function renderKPIs(data) {
  const el = data.elevenlabs || {};
  const gf = data.gflow || {};
  const g = data.google || {};
  const projects = g.cloud_projects || [];
  const availProjects = projects.filter((p) => !p.is_exhausted).length;
  const drive = g.google_drive || {};
  const colab = g.google_colab || {};
  const okProfiles = (gf.profiles || []).filter((p) => p.authenticated).length;

  const kpis = [
    {
      label: "ElevenLabs Remaining",
      value: fmtNum(el.total_remaining_chars),
      meta: `${fmtNum(el.total_used_chars)} / ${fmtNum(el.total_limit_chars)} chars used`,
    },
    {
      label: "Google Flow (gflow)",
      value: `${fmtNum(gf.total_credits)} credits`,
      meta: `${okProfiles} / ${gf.count || 0} profiles authenticated`,
    },
    {
      label: "YouTube API Pool",
      value: `${availProjects} / ${projects.length} projects`,
      meta: `${fmtNum(availProjects * 10000)} daily quota units ready`,
    },
    {
      label: "Drive & Colab GPU",
      value: drive.status === "ok" ? `${fmtBytes(drive.free_bytes)} free` : "—",
      meta: `Colab: ${colab.active_sessions || 0} active session(s)`,
    },
  ];

  document.getElementById("kpi-grid").innerHTML = kpis
    .map(
      (k) => `
      <div class="kpi-card">
        <div class="kpi-label">${k.label}</div>
        <div class="kpi-value">${k.value}</div>
        <div class="kpi-meta">${k.meta}</div>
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
    <h3>Pending Queue (${pq.pending_thala_varalaru_count || 0} Temple Episodes Staged)</h3>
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
        <td><span class="pill ${pillClass(p.authenticated ? "ok" : "bad")}">${p.authenticated ? "ok" : p.error_type || "error"}</span></td>
        <td><strong>${p.authenticated ? fmtNum(p.credits) : "—"}</strong></td>
        <td class="muted">${p.error || (p.sku ? `SKU: ${p.sku}` : "Ready")}</td>
      </tr>`
    )
    .join("");
}

function renderFlowMusic(data) {
  const fm = data.flow_music || {};
  const pool = fm.google_flow_audio_pool || {};
  const sfx = fm.gflow_sound_fx || {};
  const suno = fm.suno_catalog || {};
  const stems = fm.studio_music_stems || {};

  const cards = [
    {
      title: "Google Flow Music & Audio",
      status: pool.active_profiles > 0 ? "ok" : "warn",
      rows: [
        ["Shared Flow Credits", fmtNum(pool.shared_credits)],
        ["Active Profiles", `${pool.active_profiles || 0} / ${pool.total_profiles || 0}`],
        ["Note", pool.note || "—"],
      ],
    },
    {
      title: "gflow audio (SFX & Narration)",
      status: (sfx.elevenlabs_remaining_chars || 0) > 0 ? "ok" : "bad",
      rows: [
        ["CLI", sfx.cli || "gflow audio generate"],
        ["Provider", sfx.provider || "ElevenLabs"],
        ["ElevenLabs Chars Left", fmtNum(sfx.elevenlabs_remaining_chars)],
      ],
    },
    {
      title: "Suno & 4-Stem Studio WAVs",
      status: stems.all_present ? "ok" : "warn",
      rows: [
        ["Suno Lyrics Cached", fmtNum(suno.lyrics_cached)],
        ["Suno Meta Cached", fmtNum(suno.metadata_cached)],
        ["4-Stem WAVs Ready", stems.all_present ? "All 4 present (Intro/Interlude/BG/Outro)" : "Missing stems"],
      ],
    },
  ];

  document.getElementById("flow-music-cards").innerHTML = cards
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

function renderGoogle(data) {
  const g = data.google || {};
  const drive = g.google_drive || {};
  const colab = g.google_colab || {};
  const gem = g.gemini_api || {};

  const infra = [
    {
      title: "Google Drive (rclone gdrive:)",
      status: drive.status,
      rows: [
        ["Used / Total", `${fmtBytes(drive.used_bytes)} / ${fmtBytes(drive.total_bytes)}`],
        ["Free Space", `${fmtBytes(drive.free_bytes)} (${100 - (drive.used_pct || 0)}% free)`],
        ["Trashed", fmtBytes(drive.trashed_bytes)],
      ],
    },
    {
      title: "Google Colab GPU Sessions",
      status: colab.status,
      rows: [
        ["Active Sessions", fmtNum(colab.active_sessions)],
        ["State", colab.status || "idle"],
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

  const projects = (g.cloud_projects || []).filter((p) => matchesQuery(`${p.project_id} ${p.status}`));
  document.querySelector("#projects-table tbody").innerHTML = projects
    .map(
      (p) => `
      <tr>
        <td><code>${p.project_id}</code></td>
        <td>${fmtNum(p.daily_quota_units)} / day</td>
        <td><span class="pill ${pillClass(p.status)}">${p.status}</span></td>
        <td>${p.exhausted_at || "—"}</td>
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
        <td>${t.subscribers != null ? `${fmtNum(t.subscribers)} subs · ${fmtNum(t.video_count)} vids` : "—"}</td>
        <td><span class="pill ${pillClass(t.status)}">${t.status}</span></td>
      </tr>`
    )
    .join("");
}

function applySectionFilter() {
  document.querySelectorAll("section.panel[data-section]").forEach((sec) => {
    const show = currentFilter === "all" || sec.dataset.section === currentFilter;
    sec.classList.toggle("hidden", !show);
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
  renderElevenLabs(data, overrides);
  renderGflow(data);
  renderFlowMusic(data);
  renderGoogle(data);
  applySectionFilter();
}

async function loadInitial() {
  try {
    const res = await fetch("data/status.json", { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    await renderAll(data);
  } catch (err) {
    showAlert(`Failed to load data/status.json: ${err.message}`, 0);
  }
}

document.querySelectorAll(".tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    currentFilter = btn.dataset.filter;
    applySectionFilter();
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
    const data = await res.json();
    await renderAll(data);
    showAlert("Refreshed live status from local workstation bridge!");
  } catch (err) {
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

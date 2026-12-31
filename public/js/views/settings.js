import { esc, fmt, stPill, showToast } from "../utils.js";
import { api } from "../api.js";

export async function renderSettingsView(container, state, { forceFullRefresh, reloadDataOnly }) {
  const D = state.D;
  const cfg = (D && D.config) || {};
  const isAdmin = !state.user || state.user.role === "admin";
  const caps = cfg.kidsRoomCapacities || {};
  const rooms = Object.keys(caps).sort();
  const unmappedTeams = ((D && D.teamsSummary) || []).filter(t => t.category === "Other");
  const categories = Object.keys(cfg.teamCategories || {});

  container.innerHTML = `
    <div class="grid-2">
      <div class="panel">
        <div class="panel-head">
          <div>
            <div class="ph-title">City Kids Room Capacities</div>
            <div class="ph-sub">Set real room limits so the City Kids Room Load grid accurately flags tight or over-ratio rooms</div>
          </div>
          ${stPill(cfg.capacitiesConfigured ? "go" : "wait", cfg.capacitiesConfigured ? "Configured" : "Using Defaults")}
        </div>
        <div id="cap-fields" style="display:flex;flex-direction:column;gap:10px;margin-bottom:14px">
          ${rooms.map(r => `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:12px">
              <label style="font-size:13.5px;font-weight:600">${esc(r)}</label>
              <input class="input" type="number" min="1" max="500" style="width:110px;text-align:right" data-cap-room="${esc(r)}" value="${caps[r] || 20}" ${isAdmin ? "" : "disabled"}/>
            </div>
          `).join("")}
        </div>
        ${isAdmin ? `<button class="btn-brand" id="btn-save-caps">Save Room Capacities</button>` : `<div class="l-sub">Admin role required to change settings.</div>`}
      </div>

      <div class="panel">
        <div class="panel-head">
          <div>
            <div class="ph-title">System &amp; Integration Health</div>
            <div class="ph-sub">Persistence, Planning Center read-only guard, and Render prayer webhook middleware</div>
          </div>
          ${stPill("go", "Read-Only PCO")}
        </div>
        <div class="vd-info-row"><span style="color:var(--muted)">Storage Backend</span><strong>${esc(state.storeBackend || "sqlite")}</strong></div>
        <div class="vd-info-row"><span style="color:var(--muted)">Last 52-Week Sync</span><strong>${D && D.fetchedAt ? esc(new Date(D.fetchedAt).toLocaleString()) : "—"}</strong></div>
        <div class="vd-info-row"><span style="color:var(--muted)">Prayer Webhook Endpoint</span><strong style="font-family:var(--mono);font-size:12px">POST /webhooks/pco/form-submission</strong></div>
        <div class="vd-info-row"><span style="color:var(--muted)">PCO Write Protection</span><strong style="color:var(--green)">assertPcoReadOnly() active (GET only)</strong></div>
        <div class="vd-info-row"><span style="color:var(--muted)">Signed-In Role</span><strong style="text-transform:capitalize">${esc((state.user && state.user.role) || "admin")}</strong></div>
        <div style="margin-top:14px;display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn-sm-primary" id="btn-force-sync">↻ Force Full PCO Resync</button>
          <a class="btn-sm" href="/debug" target="_blank">Diagnostics JSON ↗</a>
        </div>
      </div>
    </div>

    <div class="grid-2">
      <div class="panel">
        <div class="panel-head">
          <div>
            <div class="ph-title">Ministry settings</div>
            <div class="ph-sub">At-home Sundays, teams new volunteers can shadow, and healthy Life Group size</div>
          </div>
        </div>
        <div style="margin-bottom:12px">
          <div class="vd-stat-label">Shadow Teams (comma-separated)</div>
          <textarea class="input input-full" id="inp-shadow-teams" rows="3" ${isAdmin ? "" : "disabled"}>${esc((cfg.shadowTeams || []).join(", "))}</textarea>
        </div>
        <div style="margin-bottom:12px">
          <label class="vd-stat-label" for="inp-at-home" style="display:block">At-home Sundays (YYYY-MM-DD, comma-separated)</label>
          <input class="input input-full" id="inp-at-home" type="text" value="${esc((cfg.atHomeSundays || []).join(", "))}" ${isAdmin ? "" : "disabled"}/>
          <div class="l-sub">Shown as nobody in person and left out of averages.</div>
        </div>
        <div class="grid-2" style="margin-bottom:14px">
          <div><div class="vd-stat-label">Healthy LG Min</div><input class="input input-full" id="inp-lg-min" type="number" min="2" max="50" value="${cfg.lifeGroupHealthyMin || 5}" ${isAdmin ? "" : "disabled"}/></div>
          <div><div class="vd-stat-label">Healthy LG Max</div><input class="input input-full" id="inp-lg-max" type="number" min="5" max="100" value="${cfg.lifeGroupHealthyMax || 25}" ${isAdmin ? "" : "disabled"}/></div>
        </div>
        ${isAdmin ? `<button class="btn-brand" id="btn-save-general">Save Ministry Defaults</button>` : ""}
      </div>

      <div class="panel">
        <div class="panel-head">
          <div>
            <div class="ph-title">Uncategorized Serve Teams (${unmappedTeams.length})</div>
            <div class="ph-sub">Assign any newly created PCO teams out of "Other" without a code deploy</div>
          </div>
        </div>
        ${unmappedTeams.length ? unmappedTeams.map(t => `
          <div class="lrow">
            <div class="l-main"><div class="l-name">${esc(t.name)}</div><div class="l-sub">${t.members} volunteers</div></div>
            <select class="input" style="padding:5px 10px;font-size:12px" data-map-team="${esc(t.name)}" ${isAdmin ? "" : "disabled"}>
              <option value="">Assign category…</option>
              ${categories.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join("")}
            </select>
          </div>
        `).join("") : `<div class="l-sub" style="padding:16px 0;color:var(--green)">✓ Every active serve team is assigned to a category.</div>`}
      </div>
    </div>

    ${isAdmin ? `<div class="panel">
      <div class="panel-head">
        <div><div class="ph-title">Recent Audit Log</div><div class="ph-sub">Logins, follow-up actions, settings edits, and Ask Dashboard queries</div></div>
      </div>
      <div id="audit-log-box" class="l-sub">Loading audit log…</div>
    </div>` : ""}
  `;

  const syncBtn = container.querySelector("#btn-force-sync");
  if (syncBtn) syncBtn.onclick = () => forceFullRefresh();

  const saveCapsBtn = container.querySelector("#btn-save-caps");
  if (saveCapsBtn) {
    saveCapsBtn.onclick = async () => {
      const nextCaps = {};
      container.querySelectorAll("[data-cap-room]").forEach(inp => {
        nextCaps[inp.getAttribute("data-cap-room")] = Math.max(1, parseInt(inp.value, 10) || 20);
      });
      try {
        await api.saveSettings({ kidsRoomCapacities: nextCaps, capacitiesConfigured: true });
        showToast("Room capacities saved ✓");
        await reloadDataOnly();
      } catch (e) { showToast("Error: " + e.message); }
    };
  }

  const saveGenBtn = container.querySelector("#btn-save-general");
  if (saveGenBtn) {
    saveGenBtn.onclick = async () => {
      const shadowList = container.querySelector("#inp-shadow-teams").value.split(",").map(s => s.trim()).filter(Boolean);
      const lgMin = parseInt(container.querySelector("#inp-lg-min").value, 10) || 5;
      const lgMax = parseInt(container.querySelector("#inp-lg-max").value, 10) || 25;
      const atHome = container.querySelector("#inp-at-home").value.split(",").map(s => s.trim()).filter(Boolean);
      const bad = atHome.find(d => !/^\d{4}-\d{2}-\d{2}$/.test(d) || new Date(d + "T12:00:00").getDay() !== 0);
      if (bad) { showToast(`${bad} isn't a Sunday written as YYYY-MM-DD`); return; }
      try {
        await api.saveSettings({ atHomeSundays: atHome, shadowTeams: shadowList, lifeGroupHealthyMin: lgMin, lifeGroupHealthyMax: lgMax });
        showToast("Ministry defaults saved ✓");
        await reloadDataOnly();
      } catch (e) { showToast("Error: " + e.message); }
    };
  }

  container.querySelectorAll("[data-map-team]").forEach(sel => {
    sel.onchange = async () => {
      const teamName = sel.getAttribute("data-map-team");
      const cat = sel.value;
      if (!cat) return;
      const nextCats = JSON.parse(JSON.stringify(cfg.teamCategories || {}));
      if (!nextCats[cat]) nextCats[cat] = [];
      if (!nextCats[cat].includes(teamName)) nextCats[cat].push(teamName);
      try {
        await api.saveSettings({ teamCategories: nextCats });
        showToast(`Mapped ${teamName} → ${cat}`);
        await reloadDataOnly();
      } catch (e) { showToast("Error: " + e.message); }
    };
  });

  if (isAdmin && !state.isDemo) {
    try {
      const logRes = await api.getAuditLog();
      const box = container.querySelector("#audit-log-box");
      if (box) {
        const entries = logRes.entries || [];
        box.innerHTML = entries.length
          ? `<table><thead><tr><th>Time</th><th>Actor</th><th>Role</th><th>Action</th><th>Detail</th></tr></thead><tbody>${entries.slice(0, 25).map(e => `<tr><td style="font-size:12px;color:var(--muted)">${esc(new Date(e.ts).toLocaleString())}</td><td><strong>${esc(e.actor)}</strong></td><td>${stPill("quiet", e.role)}</td><td>${esc(e.action)}</td><td style="font-size:12px;color:var(--muted)">${esc(e.detail)}</td></tr>`).join("")}</tbody></table>`
          : "No audit events recorded yet.";
      }
    } catch (e) {}
  }
}

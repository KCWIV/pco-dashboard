import { CHART_COLOR, esc, fmt, pct, stPill, pcoGroupUrl, pcoLinkBtn } from "../utils.js";
import { statCard, barChart } from "../charts.js";
import { openLifeGroupDrawer } from "../drawers.js";

let selectedSeason = null;
let breakdownTab = "day"; // day | demo | continuity
let dayFilter = "all";
let demoFilter = "all";
let lgSearch = "";
let directoryExpanded = false;

export function renderLifeGroupsView(container, state, { refreshView, reloadLifeGroups }) {
  const LG = state.LG;
  if (state.lgLoading || !LG) {
    container.innerHTML = `<div class="panel" style="text-align:center;padding:56px 20px"><div class="spinner"></div><div class="l-sub" style="margin-top:12px">Loading Life Groups overview…</div></div>`;
    return;
  }
  if (LG.error) {
    container.innerHTML = `<div class="panel" style="color:var(--red)">Error loading Life Groups: ${esc(LG.error)}</div>`;
    return;
  }

  const seasons = LG.seasons || [];
  if (!selectedSeason || (selectedSeason !== "all" && !seasons.includes(selectedSeason))) {
    selectedSeason = seasons.includes(LG.currentSeason) ? LG.currentSeason : (seasons[seasons.length - 1] || "all");
  }
  const showAll = selectedSeason === "all";
  const allGroups = LG.groups || [];
  const groups = showAll ? allGroups : allGroups.filter(g => g.season === selectedSeason);
  const s = showAll ? (LG.stats || {}) : ((LG.seasonStats && LG.seasonStats[selectedSeason]) || LG.stats || {});
  const minH = (LG.healthyRange && LG.healthyRange.min) || 5;
  const maxH = (LG.healthyRange && LG.healthyRange.max) || 25;

  const uniqueCount = s.uniqueIndividuals || 0;
  const healthyPct = (s.total || groups.length) ? pct(s.healthyGroups || 0, s.total || groups.length) : 0;
  const latestTrans = (LG.seasonTransitions || []).slice(-1)[0] || null;
  const seasonPeopleSeries = seasons.map(sl => ((LG.seasonStats && LG.seasonStats[sl]) || {}).uniqueIndividuals || 0);

  // Right card: 1 tabbed breakdown (By Day | Demographics | Continuity)
  const dayOrder = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Unscheduled"];
  const dayCounts = {};
  const demoCounts = {};
  for (const g of groups) {
    const d = g.meetingDay || "Unscheduled";
    dayCounts[d] = (dayCounts[d] || 0) + 1;
    const dm = g.demographic || "Co-Ed / Open";
    demoCounts[dm] = (demoCounts[dm] || 0) + 1;
  }

  let rightBody = "";
  if (breakdownTab === "day") {
    const rows = dayOrder.filter(d => dayCounts[d]).map(d => ({ day: d, count: dayCounts[d] }));
    const maxD = Math.max(...rows.map(x => x.count), 1);
    rightBody = rows.map(x => `<div style="margin-bottom:10px;cursor:pointer" data-pick-day="${esc(x.day)}">
      <div style="display:flex;justify-content:space-between;font-size:13px;margin-bottom:4px">
        <span style="font-weight:${dayFilter === x.day ? "750" : "600"};color:${dayFilter === x.day ? "var(--brand)" : "var(--text)"}">${esc(x.day)}</span>
        <strong>${x.count}</strong>
      </div>
      <div class="track"><i style="width:${Math.round((x.count / maxD) * 100)}%;background:var(--data)"></i></div>
    </div>`).join("") || `<div class="l-sub">No scheduled days.</div>`;
  } else if (breakdownTab === "demo") {
    const entries = Object.entries(demoCounts).sort((a, b) => b[1] - a[1]);
    const maxDm = Math.max(...entries.map(x => x[1]), 1);
    rightBody = entries.map(([dm, cnt]) => `<div style="margin-bottom:10px;cursor:pointer" data-pick-demo="${esc(dm)}">
      <div style="display:flex;justify-content:space-between;font-size:13px;margin-bottom:4px">
        <span style="font-weight:${demoFilter === dm ? "750" : "600"}">${esc(dm)}</span>
        <strong>${cnt} <span class="l-sub">(${pct(cnt, groups.length)}%)</span></strong>
      </div>
      <div class="track"><i style="width:${Math.round((cnt / maxDm) * 100)}%;background:var(--data)"></i></div>
    </div>`).join("") || `<div class="l-sub">No demographic tags.</div>`;
  } else {
    rightBody = (LG.seasonTransitions || []).slice().reverse().map(t => `
      <div style="padding:11px 13px;background:var(--surface);border-radius:14px;margin-bottom:8px">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px">
          <strong style="font-size:13px">${esc(t.from)} → ${esc(t.to)}</strong>
          ${stPill(t.retentionRate >= 60 ? "go" : "find", t.retentionRate + "% continued")}
        </div>
        <div class="l-sub">${fmt(t.returning)} returned · +${fmt(t.new)} joined new</div>
      </div>
    `).join("") || `<div class="l-sub">Need 2+ seasons for continuity.</div>`;
  }

  // Collapsible Group Directory
  const filtered = groups.filter(g => {
    if (dayFilter !== "all" && g.meetingDay !== dayFilter) return false;
    if (demoFilter !== "all" && (g.demographic || "Co-Ed / Open") !== demoFilter) return false;
    if (lgSearch) {
      const q = lgSearch.toLowerCase();
      if (!(g.name || "").toLowerCase().includes(q) && !(g.leader || "").toLowerCase().includes(q)) return false;
    }
    return true;
  });

  const groupRows = filtered.slice(0, 80).map(g => {
    const sizeBadge = g.members < minH ? stPill("wait", "Small") : g.members <= maxH ? stPill("go", "Healthy") : stPill("danger", "Large");
    return `<div class="lrow click" data-lg-id="${esc(g.id)}">
      <div class="av sm" style="background:var(--brand-light);color:var(--brand)">${g.members}</div>
      <div class="l-main">
        <div class="l-name">${esc(g.displayName || g.name)}</div>
        <div class="l-sub">${esc(g.schedule || "No schedule")}${g.leader ? ` · Leader: <strong>${esc(g.leader)}</strong>` : ""}</div>
      </div>
      ${sizeBadge}
      ${pcoLinkBtn(g.pcoUrl || pcoGroupUrl(g.id), "PCO ↗")}
    </div>`;
  }).join("") || `<div class="l-sub" style="padding:16px 0;text-align:center">No groups match your filter.</div>`;

  container.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:14px">
      <div class="chips" id="lg-season-chips">
        ${seasons.map(sl => `<button class="chip${selectedSeason === sl ? " on" : ""}" data-season="${esc(sl)}">${esc(sl)}${sl === LG.currentSeason ? " ★" : ""}</button>`).join("")}
        <button class="chip${showAll ? " on" : ""}" data-season="all">All Seasons</button>
      </div>
    </div>

    <div class="metrics">
      ${statCard({ label: (showAll ? "All" : selectedSeason) + " Groups", value: fmt(s.total || groups.length), sub: `${healthyPct}% healthy (${minH}–${maxH} members) · Avg size ${fmt(s.avgSize || 0)}` })}
      ${statCard({ label: "People Connected", value: fmt(uniqueCount), sub: `${fmt(s.totalEnrolled || 0)} total enrollments (deduplicated)` })}
      ${statCard({
        label: "Season Continuity",
        value: latestTrans ? latestTrans.retentionRate + "%" : "—",
        sub: latestTrans ? `${fmt(latestTrans.returning)} returned · +${fmt(latestTrans.new)} joined new (${esc(latestTrans.to)})` : "Track returning members across seasons",
      })}
    </div>

    <div class="grid-main">
      <div class="panel">
        <div class="panel-head">
          <div>
            <div class="ph-title">Participation Across Seasons</div>
            <div class="ph-sub">Unique people connected each season (archived past seasons included)</div>
          </div>
        </div>
        ${barChart(seasons, [{ label: "Unique People", data: seasonPeopleSeries, color: CHART_COLOR }], 205)}
      </div>

      <div class="panel">
        <div class="panel-head">
          <div class="seg" id="lg-bd-tabs">
            <button class="${breakdownTab === "day" ? "on" : ""}" data-bt="day">By Day</button>
            <button class="${breakdownTab === "demo" ? "on" : ""}" data-bt="demo">Groups</button>
            <button class="${breakdownTab === "continuity" ? "on" : ""}" data-bt="continuity">Continuity</button>
          </div>
        </div>
        ${rightBody}
      </div>
    </div>

    <div class="panel">
      <div class="collapsible-head" id="btn-toggle-dir">
        <div>
          <div class="ph-title">Group Directory (${filtered.length} of ${groups.length})</div>
          <div class="ph-sub">${dayFilter !== "all" || demoFilter !== "all" ? `Filtered by ${[dayFilter !== "all" ? dayFilter : "", demoFilter !== "all" ? demoFilter : ""].filter(Boolean).join(" · ")} · ` : ""}Click to browse leaders, attendance history, and PCO links</div>
        </div>
        <span class="btn-ghost">${directoryExpanded ? "Hide ▴" : "Browse Groups ▾"}</span>
      </div>
      ${directoryExpanded ? `
        <div style="display:flex;gap:8px;align-items:center;margin:14px 0 10px;flex-wrap:wrap">
          <input class="input" id="lg-search-inp" type="search" placeholder="Search group or leader…" value="${esc(lgSearch)}" style="flex:1;min-width:200px"/>
          ${dayFilter !== "all" || demoFilter !== "all" || lgSearch ? `<button class="btn-ghost" id="btn-clear-lg">Clear filters</button>` : ""}
        </div>
        <div>${groupRows}</div>
      ` : ""}
    </div>
  `;

  container.querySelectorAll("#lg-season-chips button").forEach(b => { b.onclick = () => { selectedSeason = b.getAttribute("data-season"); refreshView(); }; });
  container.querySelectorAll("#lg-bd-tabs button").forEach(b => { b.onclick = () => { breakdownTab = b.getAttribute("data-bt"); refreshView(); }; });
  container.querySelectorAll("[data-pick-day]").forEach(el => {
    el.onclick = () => {
      const d = el.getAttribute("data-pick-day");
      dayFilter = dayFilter === d ? "all" : d;
      directoryExpanded = true;
      refreshView();
    };
  });
  container.querySelectorAll("[data-pick-demo]").forEach(el => {
    el.onclick = () => {
      const dm = el.getAttribute("data-pick-demo");
      demoFilter = demoFilter === dm ? "all" : dm;
      directoryExpanded = true;
      refreshView();
    };
  });
  const tDir = container.querySelector("#btn-toggle-dir");
  if (tDir) tDir.onclick = () => { directoryExpanded = !directoryExpanded; refreshView(); };
  const cBtn = container.querySelector("#btn-clear-lg");
  if (cBtn) cBtn.onclick = () => { dayFilter = "all"; demoFilter = "all"; lgSearch = ""; refreshView(); };
  const rBtn = container.querySelector("#btn-lg-refresh");
  if (rBtn) rBtn.onclick = () => reloadLifeGroups();

  container.querySelectorAll("[data-lg-id]").forEach(row => {
    row.onclick = () => {
      const grp = allGroups.find(g => g.id === row.getAttribute("data-lg-id"));
      if (grp) openLifeGroupDrawer(grp, state);
    };
  });

  const sInp = container.querySelector("#lg-search-inp");
  if (sInp) {
    sInp.oninput = () => {
      lgSearch = sInp.value;
      clearTimeout(window._lgST);
      window._lgST = setTimeout(() => {
        refreshView();
        const el = container.querySelector("#lg-search-inp");
        if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
      }, 180);
    };
  }
}

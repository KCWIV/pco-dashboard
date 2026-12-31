import {
  esc, fmt, avatarHTML, stPill, healthKind,
  rateColor, participationRate, CHART_COLOR, CHART_COLOR_2, pcoPersonUrl, pcoLinkBtn, showToast
} from "../utils.js";
import { statCard, barChart } from "../charts.js";
import { openVolunteerDrawer, openTeamDrawer } from "../drawers.js";
import { api } from "../api.js";

let subTab = "overview"; // overview | teams | directory
let careTab = "quiet";   // quiet | first_timers | burnout | multi
let selectedMultiWeekIdx = null;
let teamsSortCol = "health";
let teamsSortAsc = false;
let teamsCatFilter = "all";
let teamsSearch = "";
let dirSearch = "";

export function renderVolunteersView(container, state, { refreshView }) {
  const D = state.D;
  const sun = D.latestInPersonSunday;
  const cfg = D.config || {};
  const shadowTeams = cfg.shadowTeams || [];
  const recentLabels = D.recentWeeksLabels || [];
  const lastRecIdx = Math.max(0, recentLabels.length - 1);
  if (selectedMultiWeekIdx === null || selectedMultiWeekIdx > lastRecIdx) {
    const at = (D.recentWeeksISOs || []).indexOf(sun.iso);
    selectedMultiWeekIdx = at >= 0 ? at : lastRecIdx;
  }

  const quiet = D.disengagingVolunteers || [];
  const burnout = D.burnoutWatch || [];
  const ftNames = sun.firstTimerNames || [];
  const ftAssign = state.ftAssignments || {};

  const subNav = `<div class="seg" style="margin-bottom:14px" id="vol-subnav">
    <button class="${subTab === "overview" ? "on" : ""}" data-sub="overview">Overview</button>
    <button class="${subTab === "teams" ? "on" : ""}" data-sub="teams">Teams (${(D.teamsSummary || []).length})</button>
    <button class="${subTab === "directory" ? "on" : ""}" data-sub="directory">Directory (${(D.volunteerProfiles || []).length})</button>
  </div>`;

  let bodyHtml = "";

  if (subTab === "overview") {
    let careBody = "";
    if (careTab === "quiet") {
      careBody = quiet.slice(0, 25).map(v => `
        <div class="lrow click" data-vol-name="${esc(v.name)}">
          ${avatarHTML(v.name, "sm")}
          <div class="l-main">
            <div class="l-name">${esc(v.name)}</div>
            <div class="l-sub">${esc((v.teams || []).slice(0, 2).join(", "))} · Last served ${esc(v.lastServeLabel)} (${v.totalServes}× prior)${v.primaryLeader ? ` · Leader: <strong>${esc(v.primaryLeader)}</strong>` : ""}</div>
          </div>
          ${stPill("wait", v.daysAgo + "d ago")}
          ${pcoLinkBtn(pcoPersonUrl(v.pid))}
        </div>
      `).join("") || `<div class="l-sub" style="padding:16px 0">No regular volunteers have gone quiet (30–120 days) recently.</div>`;
    } else if (careTab === "first_timers") {
      careBody = ftNames.length ? `<div style="overflow-x:auto"><table>
        <thead><tr><th>Person</th><th>Service</th><th>Status</th><th>Shadow Team</th><th>Retention</th><th class="num">Profile</th></tr></thead>
        <tbody>${ftNames.map(f => {
          const ftKey = (f.pid || f.name) + "_" + sun.iso;
          const assigned = ftAssign[ftKey] || ftAssign[(f.pid || f.name) + "_" + sun.label] || "";
          const stKind = f.status === "C" ? "go" : f.status === "D" ? "danger" : "wait";
          const stText = f.status === "C" ? "Confirmed" : f.status === "D" ? "Declined" : "Pending";
          return `<tr>
            <td><div style="display:flex;align-items:center;gap:8px">${avatarHTML(f.name, "sm")}<strong>${esc(f.name)}</strong></div></td>
            <td>${esc(f.serviceTime || sun.label)}</td>
            <td>${stPill(stKind, stText)}</td>
            <td><select class="input" style="padding:5px 10px;font-size:12px" data-ft-key="${esc(ftKey)}">
              <option value="">Assign shadow team…</option>
              ${shadowTeams.map(t => `<option value="${esc(t)}"${assigned === t ? " selected" : ""}>${esc(t)}</option>`).join("")}
            </select></td>
            <td>${f.returnedCount > 0 ? stPill("go", `Returned ${f.returnedCount}×`) : stPill("quiet", "First week")}</td>
            <td class="num">${pcoLinkBtn(pcoPersonUrl(f.pid))}</td>
          </tr>`;
        }).join("")}</tbody>
      </table></div>` : `<div class="l-sub" style="padding:16px 0">No first-time volunteers on ${esc(sun.label)}.</div>`;
    } else if (careTab === "burnout") {
      careBody = burnout.map(b => `
        <div class="lrow click" data-vol-name="${esc(b.name)}">
          ${avatarHTML(b.name, "sm")}
          <div class="l-main">
            <div class="l-name">${esc(b.name)}</div>
            <div class="l-sub">${esc((b.teams || []).slice(0, 2).join(", "))} · Multi-service on ${esc((b.dates || []).join(", "))}</div>
          </div>
          ${stPill("danger", `${b.weeksMulti} of last 4 Sun`)}
          ${pcoLinkBtn(pcoPersonUrl(b.pid))}
        </div>
      `).join("") || `<div class="l-sub" style="padding:16px 0">No repeat multi-service volunteers in the last 4 weeks.</div>`;
    } else {
      const msList = (D.recentMultiServers && D.recentMultiServers[selectedMultiWeekIdx]) || [];
      const msWeekBtns = recentLabels.slice(-4).map((lbl, idx) => {
        const wi = recentLabels.length - Math.min(4, recentLabels.length) + idx;
        return `<button class="chip${wi === selectedMultiWeekIdx ? " on" : ""}" data-ms-wk="${wi}">${esc(lbl)}</button>`;
      }).join("");
      careBody = `<div class="chips" style="margin-bottom:12px">${msWeekBtns}</div>` +
        (msList.length ? `<div style="overflow-x:auto"><table>
          <thead><tr><th>Volunteer</th><th>Services</th><th>Teams</th><th class="num">Profile</th></tr></thead>
          <tbody>${msList.map(v => `<tr class="crow" data-vol-name="${esc(v.name)}">
            <td><div style="display:flex;align-items:center;gap:8px">${avatarHTML(v.name, "sm")}<strong>${esc(v.name)}</strong></div></td>
            <td><strong style="color:var(--brand)">${esc((v.serviceTimes || []).join(", "))}</strong></td>
            <td style="font-size:12.5px;color:var(--muted)">${esc((v.teams || []).join(" · "))}</td>
            <td class="num">${pcoLinkBtn(pcoPersonUrl(v.pid))}</td>
          </tr>`).join("")}</tbody>
        </table></div>` : `<div class="l-sub" style="padding:14px 0">No multi-service volunteers for week of ${esc(recentLabels[selectedMultiWeekIdx] || "")}.</div>`);
    }

    bodyHtml = `
      <div class="metrics">
        ${statCard({ label: "Volunteers confirmed", value: fmt(sun.volunteersConfirmed), sub: `Week of ${esc(sun.label)}, midweek included` })}
        ${statCard({ label: "Spots filled", value: sun.fillRate + "%", sub: `${sun.positionsConfirmed} confirmed · ${sun.positionsUnconfirmed} unanswered · ${sun.positionsDeclined} declined`, status: rateColor(sun.fillRate) })}
        ${statCard({ label: "Regulars gone quiet", value: fmt(quiet.length), sub: `Not served in 30 to 120 days · ${burnout.length} serving a lot`, status: quiet.length > 0 ? "var(--amber)" : "var(--green)" })}
      </div>

      <div class="panel">
        <div class="panel-head">
          <div>
            <div class="ph-title">Volunteers each week</div>
            <div class="ph-sub"><span style="color:${CHART_COLOR}">■</span> People &nbsp;<span style="color:${CHART_COLOR_2}">■</span> Spots they filled · ${D.grouping === "monthly_avg" ? "Average week each month" : "Sunday to Saturday, so midweek services count"}</div>
          </div>
        </div>
        ${barChart(D.labels, [
          { label: "People", data: D.uniqueVolunteers, color: CHART_COLOR },
          { label: "Spots filled", data: D.confirmed, color: CHART_COLOR_2 },
        ], 190)}
      </div>

      <div class="panel">
        <div class="panel-head">
          <div class="seg" id="vol-care-tabs">
            <button class="${careTab === "quiet" ? "on" : ""}" data-ct="quiet">Gone quiet (${quiet.length})</button>
            <button class="${careTab === "first_timers" ? "on" : ""}" data-ct="first_timers">First time (${ftNames.length})</button>
            <button class="${careTab === "burnout" ? "on" : ""}" data-ct="burnout">Serving a lot (${burnout.length})</button>
            <button class="${careTab === "multi" ? "on" : ""}" data-ct="multi">Two services</button>
          </div>
        </div>
        ${careBody}
      </div>
    `;
  } else if (subTab === "teams") {
    const allTeams = D.teamsSummary || [];
    const categories = ["all", ...new Set(allTeams.map(t => t.category))];
    const filtered = allTeams.filter(t => {
      if (teamsCatFilter !== "all" && t.category !== teamsCatFilter) return false;
      if (teamsSearch && !t.name.toLowerCase().includes(teamsSearch.toLowerCase()) && !t.category.toLowerCase().includes(teamsSearch.toLowerCase())) return false;
      return true;
    }).sort((a, b) => {
      if (teamsSortCol === "name") return teamsSortAsc ? a.name.localeCompare(b.name) : b.name.localeCompare(a.name);
      const k = { health: "health", members: "members", fillRate: "fillRate", seasonDelta: "seasonDelta" }[teamsSortCol] || "health";
      return teamsSortAsc ? (a[k] - b[k]) : (b[k] - a[k]);
    });

    const th = (label, col, align = "") => {
      const arrow = teamsSortCol === col ? (teamsSortAsc ? " ▲" : " ▼") : "";
      return `<th class="sortable${teamsSortCol === col ? " sorted" : ""}${align ? " " + align : ""}" data-sort="${col}">${esc(label)}${arrow}</th>`;
    };

    const rows = filtered.map(t => {
      const leadersStr = (t.leaders || []).map(l => l.name).slice(0, 2).join(", ") || "—";
      const deltaStr = t.seasonDelta > 0 ? `+${t.seasonDelta}` : t.seasonDelta < 0 ? `${t.seasonDelta}` : "—";
      const deltaColor = t.seasonDelta > 0 ? "var(--green)" : t.seasonDelta < 0 ? "var(--red)" : "var(--muted)";
      return `<tr class="crow" data-team-name="${esc(t.name)}">
        <td><strong>${esc(t.name)}</strong><div class="l-sub">${esc(t.category)}</div></td>
        <td style="font-size:12.5px;color:var(--muted)">${esc(leadersStr)}</td>
        <td class="num">${stPill(healthKind(t.health), `${t.health}/100`)}</td>
        <td class="num">${fmt(t.members)}</td>
        <td class="num">${stPill(t.fillRate >= 85 ? "go" : t.fillRate >= 70 ? "wait" : "danger", t.fillRate + "%")}</td>
        <td class="num" style="color:${deltaColor};font-weight:700">${deltaStr}</td>
        <td class="num" style="color:var(--brand);font-weight:650">→</td>
      </tr>`;
    }).join("") || `<tr><td colspan="7" class="l-sub" style="text-align:center;padding:20px">No teams match your filter.</td></tr>`;

    bodyHtml = `
      <div class="panel">
        <div class="panel-head">
          <div><div class="ph-title">Teams (${filtered.length})</div><div class="ph-sub">Click any team for roster, leaders, and weekly coverage</div></div>
          <input class="input" id="teams-search-inp" type="search" placeholder="Search teams…" value="${esc(teamsSearch)}" style="min-width:220px"/>
        </div>
        <div class="chips" style="margin-bottom:14px" id="teams-cat-chips">
          ${categories.map(c => `<button class="chip${teamsCatFilter === c ? " on" : ""}" data-cat="${esc(c)}">${c === "all" ? "All" : esc(c)}</button>`).join("")}
        </div>
        <div style="overflow-x:auto">
          <table>
            <thead><tr>
              ${th("Team", "name")}
              <th>Leaders</th>
              ${th("Health", "health", "num")}
              ${th("Members", "members", "num")}
              ${th("Fill Rate", "fillRate", "num")}
              ${th("QoQ", "seasonDelta", "num")}
              <th></th>
            </tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      </div>
    `;
  } else {
    const allVols = D.volunteerProfiles || [];
    const filtered = dirSearch
      ? allVols.filter(v => v.name.toLowerCase().includes(dirSearch.toLowerCase()) || (v.teams || []).some(t => t.toLowerCase().includes(dirSearch.toLowerCase())))
      : allVols;
    const rows = filtered.slice(0, 80).map(v => {
      const rate = participationRate(v);
      return `<div class="lrow click" data-vol-name="${esc(v.name)}">
        ${avatarHTML(v.name, "sm")}
        <div class="l-main">
          <div class="l-name">${esc(v.name)}</div>
          <div class="l-sub">${esc((v.teams || []).join(" · "))}${v.lastServeDate ? " · Last served " + esc(v.lastServeDate) : ""}</div>
        </div>
        <span style="font-size:12.5px;font-weight:700;font-variant-numeric:tabular-nums">${v.totalConfirmed}×</span>
        ${stPill(rate >= 80 ? "go" : rate >= 60 ? "wait" : "danger", rate + "%")}
        ${pcoLinkBtn(pcoPersonUrl(v.pid))}
      </div>`;
    }).join("") || `<div class="l-sub" style="padding:20px;text-align:center">No matches for "${esc(dirSearch)}"</div>`;

    bodyHtml = `
      <div class="panel">
        <div class="panel-head">
          <div><div class="ph-title">Volunteer Directory (${filtered.length})</div><div class="ph-sub">Click any name for 52-week serve history and PCO profile</div></div>
          <input class="input" id="dir-search-inp" type="search" placeholder="Search by name or team…" value="${esc(dirSearch)}" style="min-width:240px"/>
        </div>
        <div>${rows}</div>
      </div>
    `;
  }

  container.innerHTML = subNav + bodyHtml;

  container.querySelectorAll("#vol-subnav button").forEach(b => { b.onclick = () => { subTab = b.getAttribute("data-sub"); refreshView(); }; });
  container.querySelectorAll("#vol-care-tabs button").forEach(b => { b.onclick = () => { careTab = b.getAttribute("data-ct"); refreshView(); }; });
  container.querySelectorAll("[data-ms-wk]").forEach(b => { b.onclick = () => { selectedMultiWeekIdx = Number(b.getAttribute("data-ms-wk")); refreshView(); }; });
  container.querySelectorAll("select[data-ft-key]").forEach(sel => {
    sel.onchange = async () => {
      const key = sel.getAttribute("data-ft-key");
      const team = sel.value;
      state.ftAssignments[key] = team;
      if (!state.isDemo) { try { await api.saveFTAssignment(key, team); } catch (e) {} }
      showToast(team ? `Assigned to ${team}` : "Cleared shadow team");
      refreshView();
    };
  });
  container.querySelectorAll("[data-vol-name]").forEach(el => {
    el.onclick = () => {
      const vp = (D.volunteerProfiles || []).find(v => v.name === el.getAttribute("data-vol-name"));
      if (vp) openVolunteerDrawer(vp, state);
    };
  });
  container.querySelectorAll("[data-team-name]").forEach(el => {
    el.onclick = () => {
      const t = (D.teamsSummary || []).find(x => x.name === el.getAttribute("data-team-name"));
      if (t) openTeamDrawer(t, state);
    };
  });
  container.querySelectorAll("th[data-sort]").forEach(th => {
    th.onclick = () => {
      const col = th.getAttribute("data-sort");
      if (teamsSortCol === col) teamsSortAsc = !teamsSortAsc;
      else { teamsSortCol = col; teamsSortAsc = col === "name"; }
      refreshView();
    };
  });
  container.querySelectorAll("#teams-cat-chips button").forEach(b => { b.onclick = () => { teamsCatFilter = b.getAttribute("data-cat"); refreshView(); }; });

  const bindSearch = (id, setter) => {
    const inp = container.querySelector(id);
    if (!inp) return;
    inp.oninput = () => {
      setter(inp.value);
      clearTimeout(window._vsT);
      window._vsT = setTimeout(() => {
        refreshView();
        const el = container.querySelector(id);
        if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
      }, 180);
    };
  };
  bindSearch("#teams-search-inp", v => { teamsSearch = v; });
  bindSearch("#dir-search-inp", v => { dirSearch = v; });
}

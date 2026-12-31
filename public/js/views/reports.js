import { esc, fmt, downloadCSV, pcoPersonUrl } from "../utils.js";

export function renderReportsView(container, state) {
  const D = state.D;
  const sundays = (D && D.sundays ? D.sundays.slice().reverse() : []);
  const latestISO = (D && D.latestInPersonSunday && D.latestInPersonSunday.iso) || "";
  const curYear = new Date().getFullYear();

  container.innerHTML = `
    <div class="grid-2">
      <div class="panel">
        <div class="panel-head">
          <div>
            <div class="ph-title">Sunday Leadership Report</div>
            <div class="ph-sub">Print or save a PDF for any Sunday in the past year</div>
          </div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:14px">
          <select class="input" id="rep-sunday-select" style="flex:1;min-width:220px">
            ${sundays.map(s => `<option value="${esc(s.iso)}"${s.iso === latestISO ? " selected" : ""}>${esc(s.fullLabel)} — ${s.atHome ? "at home" : fmt(s.attendance) + " people"}</option>`).join("")}
          </select>
          <button class="btn-brand" id="btn-open-sunday-report">Open Report ↗</button>
        </div>
        <div class="chips">
          <a class="chip soft" href="/report?date=${esc(latestISO)}" target="_blank">Latest Sunday ↗</a>
          <a class="chip soft" href="/easter-report" target="_blank">Easter 2026 (Apr 5) ↗</a>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <div>
            <div class="ph-title">Ministry reports</div>
            <div class="ph-sub">Print or save as PDF</div>
          </div>
        </div>
        <div style="display:flex;flex-direction:column;gap:10px">
          <a class="lrow click" href="/city-kids-report?year=${curYear}" target="_blank" style="text-decoration:none">
            <div class="av sm" style="background:#d5f2ea">CK</div>
            <div class="l-main">
              <div class="l-name">City Kids ${curYear} YTD Report</div>
              <div class="l-sub">Highs, Easter, new families and new volunteers</div>
            </div>
            <span class="btn-pco">Open ↗</span>
          </a>
          <a class="lrow click" href="/new-profiles-report" target="_blank" style="text-decoration:none">
            <div class="av sm" style="background:#e6dafb">NP</div>
            <div class="l-main">
              <div class="l-name">New Church Center Profiles (This Week)</div>
              <div class="l-sub">Everyone added since Sunday and where they came from</div>
            </div>
            <span class="btn-pco">Open ↗</span>
          </a>
        </div>
      </div>
    </div>

    <div class="panel">
      <div class="panel-head">
        <div>
          <div class="ph-title">Spreadsheets</div>
          <div class="ph-sub">Download as CSV</div>
        </div>
      </div>
      <div class="chips">
        <button class="btn-sm" id="exp-att">Attendance &amp; Volunteers (52 wks)</button>
        <button class="btn-sm" id="exp-quiet">Going Quiet Volunteers (30+ days)</button>
        <button class="btn-sm" id="exp-lapsed">Lapsed City Kids Families</button>
        <button class="btn-sm" id="exp-teams">Serve Teams Health Summary</button>
        ${state.LG && state.LG.groups ? `<button class="btn-sm" id="exp-lg">Life Groups Directory</button>` : ""}
      </div>
    </div>
  `;

  const openBtn = container.querySelector("#btn-open-sunday-report");
  if (openBtn) {
    openBtn.onclick = () => {
      const iso = container.querySelector("#rep-sunday-select").value;
      window.open("/report?date=" + encodeURIComponent(iso), "_blank");
    };
  }

  container.querySelector("#exp-att").onclick = () => {
    downloadCSV("city-church-52wk-sundays.csv", [
      ["Sunday ISO", "Sunday", "Total In Building", "Adults", "City Kids (Room Counts)", "Decisions", "Confirmed Volunteers", "Notes"],
      ...(D.sundays || []).map(s => [s.iso, s.fullLabel, s.attendance, s.adults, s.kids, s.decisions, s.volunteersConfirmed, s.atHome ? "At-home service" : s.kidsComplete ? "" : "Kids room counts missing"]),
    ]);
  };
  container.querySelector("#exp-quiet").onclick = () => {
    downloadCSV("volunteers-going-quiet.csv", [
      ["Name", "Teams", "Team Leader", "Last Served", "Days Quiet", "Total Serves", "PCO Link"],
      ...(D.disengagingVolunteers || []).map(v => [v.name, (v.teams || []).join("; "), v.primaryLeader || "", v.lastServeDate || "", v.daysAgo, v.totalServes, pcoPersonUrl(v.pid) || ""]),
    ]);
  };
  container.querySelector("#exp-lapsed").onclick = () => {
    downloadCSV("city-kids-lapsed.csv", [
      ["Child Name", "Prior Visits", "Last Seen", "Weeks Absent", "PCO Link"],
      ...(D.lapsedKids || []).map(k => [k.name, k.priorVisits, k.lastSeenISO, k.weeksAbsent, pcoPersonUrl(k.pid) || ""]),
    ]);
  };
  container.querySelector("#exp-teams").onclick = () => {
    downloadCSV("serve-teams-health.csv", [
      ["Team", "Category", "Leaders", "Health Score", "Members", "Fill Rate %", "Confirmed", "Declined", "Unanswered"],
      ...(D.teamsSummary || []).map(t => [t.name, t.category, (t.leaders || []).map(l => l.name).join("; "), t.health, t.members, t.fillRate, t.confirmed, t.declined, t.unconfirmed]),
    ]);
  };
  const expLg = container.querySelector("#exp-lg");
  if (expLg && state.LG) {
    expLg.onclick = () => {
      downloadCSV("life-groups.csv", [
        ["Name", "Season", "Members", "Leader", "Schedule", "Demographic", "PCO Link"],
        ...(state.LG.groups || []).map(g => [g.displayName || g.name, g.season, g.members, g.leader || "", g.schedule || "", g.demographic || "", g.pcoUrl || ""]),
      ]);
    };
  }
}

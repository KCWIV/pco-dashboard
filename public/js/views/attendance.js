import {
  esc, fmt, pct, deltaHTML, stPill,
  sortServiceTimes, getServiceColor, CHART_COLOR, pcoPersonUrl, pcoLinkBtn
} from "../utils.js";
import { statCard, barChart } from "../charts.js";

let chartLens = "service"; // service | decisions | profiles
let showPeopleDb = false;

export function renderAttendanceView(container, state, { refreshView }) {
  const D = state.D;
  const P = state.P;
  const isMonthlyAvg = D.grouping === "monthly_avg";
  const periodLabel = isMonthlyAvg ? "Month (average Sunday)" : "Sunday";

  const sun = D.latestInPersonSunday;
  const byIso = new Map((D.sundays || []).map(s => [s.iso, s]));

  const nonZeroAtt = D.attendance.filter(v => v > 0);
  const avgTotal = nonZeroAtt.length ? Math.round(nonZeroAtt.reduce((s, v) => s + v, 0) / nonZeroAtt.length) : 0;
  const peakTotal = Math.max(...D.attendance, 0);
  const totalDecisions = (D.decisions || []).reduce((s, v) => s + v, 0);

  // ── 1 Hero Chart with 3 clean lenses ──────────────────────────────────────
  let heroTitle = "Attendance by service";
  let heroSub = "";
  let heroChart = "";

  if (chartLens === "service") {
    const abs = D.attendanceByService || {};
    const svcKeys = sortServiceTimes(Object.keys(abs).filter(k => k !== "Unknown"));
    const ds = svcKeys.length
      ? svcKeys.map(k => ({ label: k, data: abs[k], color: getServiceColor(k) }))
      : [{ label: "Everyone", data: D.attendance, color: CHART_COLOR }];
    heroSub = ds.map(d => `<span style="color:${d.color}">■</span> ${esc(d.label)}`).join(" &nbsp;") +
      (isMonthlyAvg ? " · Average Sunday each month" : " · Kids included");
    heroChart = barChart(D.labels, ds, 205, { stacked: true, showTotals: true, notes: D.atHome.map(h => h ? "At home" : "") });
  } else if (chartLens === "decisions") {
    heroTitle = "Decisions";
    heroSub = `${fmt(totalDecisions)} recorded across this range`;
    heroChart = barChart(D.labels, [{ label: "Decisions", data: D.decisions || [], color: CHART_COLOR }], 205);
  } else {
    heroTitle = "New profiles, last 12 months";
    if (P && P.growth) {
      heroSub = `${fmt(P.growth.totalInRange)} new profiles added · ${fmt(P.growth.newThisMonth)} this month`;
      heroChart = barChart(P.growth.months || [], [{ label: "New Profiles", data: P.growth.newPerMonth || [], color: CHART_COLOR }], 205);
    } else {
      heroSub = "Loading Planning Center People…";
      heroChart = `<div class="l-sub" style="padding:40px 0;text-align:center">Loading People growth data…</div>`;
    }
  }

  // Breakdown table
  const tableRows = D.labels.map((lbl, i) => {
    const s = isMonthlyAvg ? null : byIso.get(D.isos[i]);
    if (s && s.atHome) {
      return `<tr><td><strong>${esc(lbl)}</strong></td><td class="num">0</td><td colspan="6" class="l-sub">At-home service, nobody in person</td></tr>`;
    }
    const total = D.attendance[i] || 0;
    let p = i - 1;
    while (p >= 0 && !(D.attendance[p] > 0)) p--;
    const diff = p >= 0 && total > 0 ? total - D.attendance[p] : null;
    const kids = D.kidsAttendance[i] || 0;
    const kidsCell = kids > 0 ? fmt(kids) + (D.kidsMissing[i] ? "*" : "") : "—";
    const conf = D.confirmed[i] || 0;
    const fill = pct(conf, conf + (D.unconfirmed[i] || 0));
    const sunCount = (D.seriesSundayCounts && D.seriesSundayCounts[i]) || 1;
    return `<tr>
      <td><strong>${esc(lbl)}</strong>${isMonthlyAvg ? ` <span class="l-sub">(${sunCount} ${sunCount === 1 ? "Sunday" : "Sundays"})</span>` : ""}</td>
      <td class="num"><strong>${total > 0 ? fmt(total) : "—"}</strong></td>
      ${isMonthlyAvg ? "" : `<td class="num">${s && s.adults !== null ? fmt(s.adults) : "—"}</td>`}
      <td class="num">${kidsCell}</td>
      <td class="num">${diff !== null ? deltaHTML(diff) : "—"}</td>
      <td class="num">${fmt(D.uniqueVolunteers[i] || 0)}</td>
      <td class="num">${stPill(fill >= 85 ? "go" : fill >= 70 ? "wait" : "danger", fill + "%")}</td>
    </tr>`;
  }).reverse().join("");

  // Collapsible People Database drawer (keeps the page clean!)
  const g = (P && P.growth) || null;
  const inactiveList = (P && P.atRisk && P.atRisk.atRiskCongregants) || [];
  const peopleDetailsHtml = g ? `
    <div class="panel">
      <div class="collapsible-head" id="btn-toggle-people-db">
        <div>
          <div class="ph-title">People database and recently inactive</div>
          <div class="ph-sub">${fmt(g.totalActive)} active profiles · ${fmt(g.newThisMonth)} added this month · ${inactiveList.length} marked inactive (180d)</div>
        </div>
        <span class="btn-ghost">${showPeopleDb ? "Hide ▴" : "Show ▾"}</span>
      </div>
      ${showPeopleDb ? `
        <div style="margin-top:16px;max-height:280px;overflow-y:auto">
          ${inactiveList.slice(0, 25).map(p => `<div class="lrow">
            <div class="l-main"><div class="l-name">${esc(p.name)}</div><div class="l-sub">Inactivated ${esc(p.inactivatedDate)}${p.membership ? " · " + esc(p.membership) : ""}</div></div>
            ${stPill("quiet", p.daysInactive + "d ago")}
            ${pcoLinkBtn(pcoPersonUrl(p.id))}
          </div>`).join("") || '<div class="l-sub">No recent inactivations.</div>'}
        </div>
      ` : ""}
    </div>
  ` : "";

  container.innerHTML = `
    <div class="metrics">
      ${statCard({ label: `Sunday, ${esc(sun.label)}`, value: fmt(sun.attendance), sub: sun.adults !== null ? `${fmt(sun.adults)} adults and ${fmt(sun.kids)} kids` : "Kids included, room counts not all entered" })}
      ${statCard({ label: "Average Sunday", value: fmt(avgTotal), sub: `Highest ${isMonthlyAvg ? "month" : "Sunday"} was ${fmt(peakTotal)}. At-home Sundays left out.` })}
      ${statCard({ label: "Decisions", value: fmt(totalDecisions), sub: `Over ${D.labels.length} ${isMonthlyAvg ? "months" : "weeks"}` })}
    </div>

    <div class="panel">
      <div class="panel-head">
        <div>
          <div class="ph-title">${esc(heroTitle)}</div>
          <div class="ph-sub">${heroSub}</div>
        </div>
        <div class="seg" id="att-lens">
          <button class="${chartLens === "service" ? "on" : ""}" data-lens="service">By service</button>
          <button class="${chartLens === "decisions" ? "on" : ""}" data-lens="decisions">Decisions</button>
          <button class="${chartLens === "profiles" ? "on" : ""}" data-lens="profiles">New profiles</button>
        </div>
      </div>
      ${heroChart}
    </div>

    <div class="panel">
      <div class="panel-head">
        <div><div class="ph-title">${isMonthlyAvg ? "Month by month" : "Week by week"}</div><div class="ph-sub">Kids come from room headcounts. — means not entered, * means some rooms are missing. Volunteers cover the whole week.</div></div>
      </div>
      <div style="overflow-x:auto">
        <table>
          <thead><tr><th>${esc(periodLabel)}</th><th class="num">Total</th>${isMonthlyAvg ? "" : `<th class="num">Adults</th>`}<th class="num">Kids</th><th class="num">Change</th><th class="num">Volunteers</th><th class="num">Spots filled</th></tr></thead>
          <tbody>${tableRows}</tbody>
        </table>
      </div>
    </div>

    ${peopleDetailsHtml}
  `;

  container.querySelectorAll("#att-lens button").forEach(btn => {
    btn.onclick = () => { chartLens = btn.getAttribute("data-lens"); refreshView(); };
  });
  const toggleDb = container.querySelector("#btn-toggle-people-db");
  if (toggleDb) toggleDb.onclick = () => { showPeopleDb = !showPeopleDb; refreshView(); };
}

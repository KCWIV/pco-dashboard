const { sortServiceTimes, formatLocalISO, getTzOffsetForDate, parseLocalDate } = require("./dates");
const { pcoPaginate } = require("./pco");
const { expectedServicesForDate } = require("./config");
const { countsForSunday, previousInPerson, latestSundayIndex } = require("./counts");

// HTML escaping for all server-rendered printable reports (fixes XSS gaps)
function esc(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function fmt(n) {
  return Number(n || 0).toLocaleString("en-US");
}

function pct(n, tot) {
  return tot > 0 ? Math.round((n / tot) * 100) : 0;
}

function initials(name) {
  return (name || "?").split(/\s+/).map(w => w[0] || "").join("").slice(0, 2).toUpperCase();
}

function deltaHtml(curr, prev) {
  if (prev === null || prev === undefined) return '<span class="muted">—</span>';
  const diff = curr - prev;
  if (diff === 0) return '<span class="muted">No change</span>';
  const arrow = diff > 0 ? "▲" : "▼";
  const cls = diff > 0 ? "up" : "dn";
  return `<span class="${cls}">${arrow} ${fmt(Math.abs(diff))}</span>`;
}

// Print-ready stylesheet shared across ALL reports
const REPORT_CSS = `
*{margin:0;padding:0;box-sizing:border-box}
body{font-family:"Geist",system-ui,-apple-system,sans-serif;background:#ebebef;color:#15151a;-webkit-print-color-adjust:exact;print-color-adjust:exact;padding:24px 16px}
.page{max-width:880px;margin:0 auto;background:#fff;border-radius:24px;box-shadow:0 12px 40px rgba(70,80,130,.10);overflow:hidden}
.header{background:linear-gradient(110deg,#c4eaf3,#cdd3fa 40%,#dcc0f7 72%,#f9c6d9);color:#15151a;padding:28px 36px;display:flex;align-items:center;justify-content:space-between;gap:16px}
.header-left{display:flex;align-items:center;gap:14px}
.header-logo{width:42px;height:42px;border-radius:12px;object-fit:contain;background:rgba(255,255,255,.1);padding:4px}
.header h1{font-size:21px;font-weight:750;letter-spacing:-.025em}
.header-date{font-size:13px;color:#34343e;margin-top:2px}
.header-right{text-align:right;font-size:12px;color:#34343e;line-height:1.5}
.toolbar{padding:12px 36px;background:#f5f5f8;border-bottom:1px solid #ececf1;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.toolbar a,.toolbar button{font-family:inherit;font-size:12.5px;font-weight:650;padding:7px 14px;border-radius:999px;border:none;cursor:pointer;text-decoration:none}
.btn-print{background:#15151a;color:#fff}
.btn-back{background:#fff;color:#15151a;box-shadow:0 1px 3px rgba(20,24,50,.08)}
.banner{padding:12px 36px;background:#FFF4E5;border-bottom:1px solid #F6D8AE;font-size:12.5px;color:#8A5200}
.kpi-grid{display:grid;grid-template-columns:repeat(5,1fr);border-bottom:1px solid #ececf1}
.kpi-grid.four{grid-template-columns:repeat(4,1fr)}
.kpi{padding:18px 14px;border-right:1px solid #ececf1;text-align:center}
.kpi:last-child{border-right:none}
.kpi-label{font-size:10.5px;text-transform:uppercase;letter-spacing:.07em;color:#656571;margin-bottom:6px;font-weight:650}
.kpi-value{font-size:28px;font-weight:750;letter-spacing:-.03em;line-height:1.05;font-variant-numeric:tabular-nums}
.kpi-sub{font-size:12px;margin-top:6px;color:#656571}
.up{color:#1F9D6A;font-weight:650}.dn{color:#E25555;font-weight:650}.muted{color:#656571}
.section{padding:24px 36px;border-bottom:1px solid #ececf1}
.section:last-of-type{border-bottom:none}
.section-title{font-size:15px;font-weight:700;margin-bottom:14px;display:flex;align-items:center;gap:8px;letter-spacing:-.01em}
.dot{width:8px;height:8px;border-radius:50%;flex-shrink:0}
table{width:100%;border-collapse:collapse;font-size:13px}
th{text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:#656571;font-weight:650;padding:8px 10px;border-bottom:2px solid #ececf1}
td{padding:9px 10px;border-bottom:1px solid #F3F4F8;color:#15151a}
tr:last-child td{border-bottom:none}
.num{text-align:right;font-weight:600;font-variant-numeric:tabular-nums}
.pct{text-align:right;color:#656571;font-size:12px;font-variant-numeric:tabular-nums}
.total-row td{font-weight:700;border-top:2px solid #ececf1;border-bottom:none;background:#F9FAFD}
.person-row{display:flex;align-items:center;gap:10px;padding:8px 0;border-bottom:1px solid #F3F4F8}
.person-row:last-child{border-bottom:none}
.avatar{width:32px;height:32px;border-radius:999px;display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:700;flex-shrink:0}
.person-name{font-size:13.5px;font-weight:650}
.person-meta{font-size:12px;color:#656571}
.badge{display:inline-block;padding:3px 10px;border-radius:999px;font-size:11px;font-weight:650}
.badge-green{background:#E7F6EE;color:#1F9D6A}
.badge-amber{background:#FFF4E5;color:#C47A1A}
.badge-indigo{background:#EEF0FF;color:#5a4fc4}
.badge-blue{background:#EBF3FF;color:#2B6DE8}
.badge-gray{background:#F3F4F8;color:#656571}
.empty{color:#9AA0B2;font-size:13px;font-style:italic;padding:10px 0}
.footer{padding:18px 36px;text-align:center;font-size:11.5px;color:#9AA0B2;border-top:1px solid #ececf1;background:#FAFBFD}
@media print{body{background:#fff;padding:0}.page{box-shadow:none;border-radius:0}.toolbar{display:none}}
@media(max-width:640px){.kpi-grid,.kpi-grid.four{grid-template-columns:repeat(2,1fr)}.kpi:nth-child(2n){border-right:none}.header{flex-direction:column;align-items:flex-start}.section{padding:20px}}
`;

function wrapReportHtml({ title, heading, subtitle, headerClass = "", rightText, churchName, bodyHtml, toolbarExtra = "", tz = "America/Chicago" }) {
  const generated = new Date().toLocaleString("en-US", { timeZone: tz, month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<link href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600;700&display=swap" rel="stylesheet">
<style>${REPORT_CSS}</style></head><body><div class="page">
<div class="header ${esc(headerClass)}">
  <div class="header-left">
    <img src="/logo.png" class="header-logo" alt="Logo" onerror="this.style.display='none'">
    <div><h1>${esc(heading)}</h1><div class="header-date">${esc(subtitle)}</div></div>
  </div>
  <div class="header-right">${esc(churchName)}<br>${esc(rightText)}</div>
</div>
<div class="toolbar">
  <a href="/#reports" class="btn-back">← Back to Dashboard</a>
  <div style="display:flex;gap:8px;align-items:center">${toolbarExtra}<button class="btn-print" onclick="window.print()">Print / Save PDF</button></div>
</div>
${bodyHtml}
<div class="footer">Generated ${esc(generated)} CT &middot; ${esc(churchName)} &middot; <a href="/" style="color:#5a4fc4;text-decoration:none;font-weight:600">Open Dashboard</a></div>
</div></body></html>`;
}

// ── 1. Sunday Leadership Report (works for ANY Sunday in the 52-week cache, incl. Easter!) ──
function renderSundayReportHtml(canonical, cfg, { dateISO = null, titleOverride = null } = {}) {
  const tz = cfg.timezone || "America/Chicago";
  const N = canonical.isos.length;
  let idx = latestSundayIndex(canonical, cfg);
  let missingRequestedDate = false;
  if (dateISO) {
    const exact = canonical.isos.indexOf(dateISO);
    if (exact >= 0) {
      idx = exact;
    } else {
      // Find closest Sunday within 6 days (e.g. if user passed a Monday or Easter date)
      const targetMs = parseLocalDate(dateISO).getTime();
      let best = -1, bestDiff = Infinity;
      canonical.isos.forEach((iso, i) => {
        const diff = Math.abs(parseLocalDate(iso).getTime() - targetMs);
        if (diff < bestDiff) { bestDiff = diff; best = i; }
      });
      if (best >= 0 && bestDiff <= 4 * 86400000) idx = best;
      else missingRequestedDate = true;
    }
  }

  if (missingRequestedDate) {
    return wrapReportHtml({
      title: (titleOverride || "Sunday Report") + " — Unavailable",
      heading: titleOverride || "Sunday Leadership Report",
      subtitle: dateISO,
      rightText: "Date outside 52-week window",
      churchName: cfg.churchName,
      tz,
      bodyHtml: `<div class="section"><div class="empty">No cached data found for ${esc(dateISO)}. Reports cover any Sunday within the last 52 weeks (${esc(canonical.isos[0])} through ${esc(canonical.isos[N - 1])}).</div></div>`,
    });
  }

  const prevIdx = previousInPerson(canonical, idx);
  const sundayISO = canonical.isos[idx];
  const sundayLabel = canonical.fullLabels[idx] || canonical.labels[idx];
  const expectedSet = expectedServicesForDate(sundayISO, cfg);
  const counts = countsForSunday(canonical, idx, cfg);
  const prevCounts = prevIdx >= 0 ? countsForSunday(canonical, prevIdx, cfg) : null;
  const comp = {
    missingAdultServices: counts.atHome ? [] : expectedSet.filter(st => !((canonical.attendanceByService && canonical.attendanceByService[st] && canonical.attendanceByService[st][idx]) > 0)),
    missingKidsHeadcounts: counts.missingKids,
  };

  const attTotal = canonical.attendance[idx] || 0;
  const attPrev = prevIdx >= 0 ? (canonical.attendance[prevIdx] || 0) : null;
  const decisions = canonical.decisions[idx] || 0;
  const decPrev = prevIdx >= 0 ? (canonical.decisions[prevIdx] || 0) : null;
  const volConfirmed = canonical.uniqueVolunteers[idx] || 0;
  const volPrev = prevIdx >= 0 ? (canonical.uniqueVolunteers[prevIdx] || 0) : null;
  const newKidsFam = canonical.newKidsFamiliesCount[idx] || 0;
  const newKidsFamPrev = prevIdx >= 0 ? (canonical.newKidsFamiliesCount[prevIdx] || 0) : null;
  const ftNames = (canonical.firstTimerNames && canonical.firstTimerNames[idx]) || [];

  const attBySvc = canonical.attendanceByService || {};
  const attSvcKeys = sortServiceTimes(Object.keys(attBySvc).filter(k => (attBySvc[k][idx] || 0) > 0));
  const attSvcRows = attSvcKeys.map(svc => {
    const count = attBySvc[svc][idx] || 0;
    return `<tr><td>${esc(svc)}</td><td class="num">${fmt(count)}</td><td class="pct">${pct(count, attTotal)}%</td></tr>`;
  }).join("");

  // City Kids room breakdown (kids only, KUEST Team separated)
  const roomBreakdown = canonical.kidsRoomBreakdown || {};
  const roomSvcKeys = sortServiceTimes(
    Object.keys(roomBreakdown).filter(st =>
      Object.values(roomBreakdown[st] || {}).some(arr => (arr[idx] || 0) > 0)
    )
  );
  const allRooms = [...new Set(roomSvcKeys.flatMap(st => Object.keys(roomBreakdown[st] || {})))].sort();
  const kidsTotalRooms = roomSvcKeys.reduce((s, st) => s + allRooms.reduce((rs, r) => rs + (((roomBreakdown[st] || {})[r] || [])[idx] || 0), 0), 0);

  const roomHeaders = roomSvcKeys.map(st => `<th class="num">${esc(st)}</th>`).join("");
  const roomRows = allRooms.map(room => {
    const cells = roomSvcKeys.map(st => {
      const v = ((roomBreakdown[st] || {})[room] || [])[idx] || 0;
      return `<td class="num">${v > 0 ? fmt(v) : "—"}</td>`;
    }).join("");
    const rowTotal = roomSvcKeys.reduce((s, st) => s + (((roomBreakdown[st] || {})[room] || [])[idx] || 0), 0);
    return `<tr><td>${esc(room)}</td>${cells}<td class="num" style="font-weight:700">${fmt(rowTotal)}</td></tr>`;
  }).join("");
  const roomTotalCells = roomSvcKeys.map(st => {
    const c = allRooms.reduce((s, r) => s + (((roomBreakdown[st] || {})[r] || [])[idx] || 0), 0);
    return `<td class="num">${fmt(c)}</td>`;
  }).join("");

  // Volunteers by team & service (confirmed only)
  const volByTeam = (canonical.teamByServiceTimeCountByWeek || [])[idx] || {};
  const volSvcCols = sortServiceTimes(
    [...new Set(Object.values(volByTeam).flatMap(m => Object.keys(m || {})))]
  );
  const volTeamNames = Object.keys(volByTeam)
    .filter(tn => volSvcCols.some(st => (volByTeam[tn][st] || 0) > 0))
    .sort((a, b) => {
      const totA = volSvcCols.reduce((s, st) => s + (volByTeam[a][st] || 0), 0);
      const totB = volSvcCols.reduce((s, st) => s + (volByTeam[b][st] || 0), 0);
      return totB - totA;
    });
  const volHeaders = volSvcCols.map(st => `<th class="num">${esc(st)}</th>`).join("");
  const volRows = volTeamNames.map(tn => {
    const cells = volSvcCols.map(st => {
      const v = (volByTeam[tn] || {})[st] || 0;
      return `<td class="num">${v > 0 ? fmt(v) : "—"}</td>`;
    }).join("");
    const rowTot = volSvcCols.reduce((s, st) => s + ((volByTeam[tn] || {})[st] || 0), 0);
    return `<tr><td>${esc(tn)}</td>${cells}<td class="num" style="font-weight:700">${fmt(rowTot)}</td></tr>`;
  }).join("");
  const volTotalCells = volSvcCols.map(st => {
    const c = volTeamNames.reduce((s, tn) => s + ((volByTeam[tn] || {})[st] || 0), 0);
    return `<td class="num">${c > 0 ? fmt(c) : "—"}</td>`;
  }).join("");
  const volGrandTotal = volSvcCols.reduce((s, st) => s + volTeamNames.reduce((ss, tn) => ss + ((volByTeam[tn] || {})[st] || 0), 0), 0);

  const warnings = [];
  if (comp.missingAdultServices && comp.missingAdultServices.length) {
    warnings.push("Missing attendance headcounts: " + comp.missingAdultServices.join(", "));
  }
  if (comp.missingKidsHeadcounts && comp.missingKidsHeadcounts.length) {
    warnings.push("Missing City Kids room headcounts: " + comp.missingKidsHeadcounts.join(", "));
  }

  const bodyHtml = `
${counts.atHome ? `<div class="banner">At-home service. Nobody attended in person.</div>` : ""}
${warnings.length ? `<div class="banner">⚠ Data completeness note: ${esc(warnings.join(" · "))}</div>` : ""}
<div class="kpi-grid">
  <div class="kpi"><div class="kpi-label">In the Building</div><div class="kpi-value">${fmt(attTotal)}</div><div class="kpi-sub">${counts.adults !== null ? `${fmt(counts.adults)} adults + ${fmt(counts.kids)} kids · ` : ""}${deltaHtml(attTotal, attPrev)}</div></div>
  <div class="kpi"><div class="kpi-label">City Kids</div><div class="kpi-value">${counts.kids !== null ? fmt(counts.kids) : "—"}</div><div class="kpi-sub">${counts.kids === null ? "Room counts not entered" : counts.kidsComplete ? `Room counts · ${deltaHtml(counts.kids, prevCounts && prevCounts.kidsComplete ? prevCounts.kids : null)}` : "Some room counts missing"}</div></div>
  <div class="kpi"><div class="kpi-label">Decisions</div><div class="kpi-value">${fmt(decisions)}</div><div class="kpi-sub">${deltaHtml(decisions, decPrev)} vs prior week</div></div>
  <div class="kpi"><div class="kpi-label">Volunteers Confirmed</div><div class="kpi-value">${fmt(volConfirmed)}</div><div class="kpi-sub">This week · ${deltaHtml(volConfirmed, volPrev)}</div></div>
  <div class="kpi"><div class="kpi-label">New Kids Families</div><div class="kpi-value">${fmt(newKidsFam)}</div><div class="kpi-sub">${deltaHtml(newKidsFam, newKidsFamPrev)} vs prior week</div></div>
</div>

<div class="section">
  <div class="section-title"><div class="dot" style="background:#5a4fc4"></div>Attendance by Service</div>
  ${attSvcRows ? `<table>
    <thead><tr><th>Service</th><th class="num">Headcount</th><th class="pct">% of Total</th></tr></thead>
    <tbody>${attSvcRows}<tr class="total-row"><td>Total (kids included)</td><td class="num">${fmt(attTotal)}</td><td class="pct">100%</td></tr></tbody>
  </table>` : `<div class="empty">No headcounts entered for this Sunday.</div>`}
</div>

<div class="section">
  <div class="section-title"><div class="dot" style="background:#1F9D6A"></div>City Kids Room Breakdown (Kids Only)</div>
  ${allRooms.length > 0 ? `<table>
    <thead><tr><th>Room</th>${roomHeaders}<th class="num">Total</th></tr></thead>
    <tbody>${roomRows}<tr class="total-row"><td>Total Kids Headcount</td>${roomTotalCells}<td class="num">${fmt(kidsTotalRooms)}</td></tr></tbody>
  </table>` : `<div class="empty">No room headcounts entered for this Sunday.</div>`}
</div>

${volTeamNames.length > 0 ? `
<div class="section">
  <div class="section-title"><div class="dot" style="background:#4F8CFF"></div>Confirmed Volunteers by Team &amp; Service</div>
  <table>
    <thead><tr><th>Team</th>${volHeaders}<th class="num">Total</th></tr></thead>
    <tbody>${volRows}<tr class="total-row"><td>Total Slots</td>${volTotalCells}<td class="num">${fmt(volGrandTotal)}</td></tr></tbody>
  </table>
</div>` : ""}

${ftNames.length > 0 ? `
<div class="section">
  <div class="section-title"><div class="dot" style="background:#E89A3A"></div>First-Time Volunteers (${ftNames.length})</div>
  ${ftNames.map(f => {
    const badgeCls = f.status === "C" ? "badge-green" : f.status === "D" ? "badge-gray" : "badge-amber";
    const badgeTxt = f.status === "C" ? "Confirmed" : f.status === "D" ? "Declined" : "Pending";
    return `<div class="person-row"><div class="avatar" style="background:#EEF0FF;color:#5a4fc4">${esc(initials(f.name))}</div><div style="flex:1"><div class="person-name">${esc(f.name)}</div><div class="person-meta">${esc(f.serviceTime || "Next Step · First Serve")}</div></div><span class="badge ${badgeCls}">${badgeTxt}</span></div>`;
  }).join("")}
</div>` : ""}
`;

  // Dropdown in toolbar to jump to any Sunday!
  const sundayOptions = canonical.isos
    .map((iso, i) => ({ iso, label: canonical.fullLabels[i] || canonical.labels[i] }))
    .reverse()
    .map(s => `<option value="${esc(s.iso)}"${s.iso === sundayISO ? " selected" : ""}>${esc(s.label)}</option>`)
    .join("");
  const picker = `<select onchange="location.href='/report?date='+this.value" style="font-family:inherit;font-size:12.5px;padding:6px 12px;border-radius:999px;border:1px solid #D9DCE8;background:#fff">${sundayOptions}</select>`;

  return wrapReportHtml({
    title: (titleOverride || "Weekly Leadership Report") + " — " + sundayLabel,
    heading: titleOverride || "Weekly Leadership Report",
    subtitle: sundayLabel,
    rightText: sundayISO,
    churchName: cfg.churchName,
    toolbarExtra: picker,
    tz,
    bodyHtml,
  });
}

// ── 2. City Kids YTD Report (True Weekly Highs, True Easter, True Kids Families!) ──
function renderCityKidsReportHtml(canonical, newTeamData, cfg, year) {
  const targetYear = year || new Date().getFullYear();
  const tz = cfg.timezone || "America/Chicago";
  const N = canonical.isos.length;

  const yearIndices = [];
  for (let i = 0; i < N; i++) {
    if (canonical.isos[i].startsWith(targetYear + "-")) yearIndices.push(i);
  }

  // Per-Sunday kids totals (child rooms only, already excluding KUEST Team!)
  const roomBreakdown = canonical.kidsRoomBreakdown || {};
  const allSvcs = Object.keys(roomBreakdown);
  const kidRooms = [...new Set(allSvcs.flatMap(st => Object.keys(roomBreakdown[st] || {})))].sort();

  const weeklyRoomSums = {};
  for (const room of kidRooms) {
    weeklyRoomSums[room] = new Array(N).fill(0);
    for (let i = 0; i < N; i++) {
      for (const st of allSvcs) {
        weeklyRoomSums[room][i] += (((roomBreakdown[st] || {})[room]) || [])[i] || 0;
      }
    }
  }

  const weeklyKidsTotal = new Array(N).fill(0);
  for (let i = 0; i < N; i++) {
    const roomSum = kidRooms.reduce((s, r) => s + weeklyRoomSums[r][i], 0);
    weeklyKidsTotal[i] = roomSum;
  }

  // Sundays with missing room counts are left out, so gaps don't lower the average
  const activeYearSundays = yearIndices.filter(i => weeklyKidsTotal[i] > 0 && countsForSunday(canonical, i, cfg).kidsComplete);
  const avgKidsSunday = activeYearSundays.length
    ? Math.round(activeYearSundays.reduce((s, i) => s + weeklyKidsTotal[i], 0) / activeYearSundays.length)
    : 0;

  // Easter 2026 lookup directly in 52-week canonical weekly array (never disappears after 8 weeks!)
  const easterIdx = canonical.isos.indexOf("2026-04-05");
  const easterKids = easterIdx >= 0 ? weeklyKidsTotal[easterIdx] : null;

  // True weekly high across the 52-week window (not a monthly average!)
  const roomRows = kidRooms.map(room => {
    const nzYear = yearIndices.filter(i => weeklyRoomSums[room][i] > 0);
    const avgYTD = nzYear.length ? Math.round(nzYear.reduce((s, i) => s + weeklyRoomSums[room][i], 0) / nzYear.length) : 0;
    let peakVal = 0, peakLabel = "—";
    for (let i = 0; i < N; i++) {
      if (weeklyRoomSums[room][i] > peakVal) {
        peakVal = weeklyRoomSums[room][i];
        peakLabel = canonical.labels[i];
      }
    }
    const easterVal = easterIdx >= 0 ? weeklyRoomSums[room][easterIdx] : null;
    return `<tr>
      <td>${esc(room)}</td>
      <td class="num">${fmt(avgYTD)}</td>
      <td class="num">${easterVal !== null ? fmt(easterVal) : "—"}</td>
      <td class="num" style="color:#14532d">${fmt(peakVal)} <span class="muted" style="font-weight:400;font-size:11px">(${esc(peakLabel)})</span></td>
    </tr>`;
  }).join("");

  // New families WITH CHILDREN in targetYear
  const familiesYTD = [];
  for (const i of yearIndices) {
    for (const fam of canonical.newKidsFamiliesByWeek[i] || []) familiesYTD.push(fam);
  }
  familiesYTD.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));

  const familyRows = familiesYTD.slice(0, 120).map(f => {
    const kids = (f.members || []).filter(m => m.child).map(m => m.name).join(", ");
    const adults = (f.members || []).filter(m => !m.child).map(m => m.name).join(", ");
    const createdStr = f.createdISO || (f.createdAt ? f.createdAt.slice(0, 10) : "—");
    return `<tr><td>${esc(f.name)}</td><td>${esc(kids || "—")}</td><td>${esc(adults || "—")}</td><td class="muted">${esc(createdStr)}</td></tr>`;
  }).join("");

  const specialRows = (canonical.specialKidsServices || [])
    .filter(s => s.iso.startsWith(targetYear + "-"))
    .map(s => `<tr>
      <td>${esc(s.name)} <span class="muted">(${esc(s.iso)}, ${esc(s.time)})</span></td>
      <td>${Object.keys(s.rooms).sort().map(r => `${esc(r)}: ${fmt(s.rooms[r])}`).join(" · ")}</td>
      <td class="num">${fmt(s.total)}</td>
    </tr>`).join("");

  const newTeamMembers = (newTeamData && newTeamData.members) || [];
  const teamRows = newTeamMembers.map(m =>
    `<tr><td>${esc(m.name)}</td><td>${esc(m.teamName)}</td><td class="muted">${esc(m.firstDateISO)}</td></tr>`
  ).join("");

  const bodyHtml = `
<div class="kpi-grid four">
  <div class="kpi"><div class="kpi-label">Avg Kids / Sunday</div><div class="kpi-value" style="color:#14532d">${fmt(avgKidsSunday)}</div><div class="kpi-sub">${activeYearSundays.length} Sundays with full room counts</div></div>
  <div class="kpi"><div class="kpi-label">Easter 2026</div><div class="kpi-value" style="color:#14532d">${easterKids !== null ? fmt(easterKids) : "—"}</div><div class="kpi-sub">April 5, 2026</div></div>
  <div class="kpi"><div class="kpi-label">New Kids Families</div><div class="kpi-value" style="color:#14532d">${fmt(familiesYTD.length)}</div><div class="kpi-sub">Households with kids</div></div>
  <div class="kpi"><div class="kpi-label">New Team Members</div><div class="kpi-value" style="color:#14532d">${fmt(newTeamMembers.length)}</div><div class="kpi-sub">First served in ${targetYear}</div></div>
</div>

<div class="section">
  <div class="section-title"><div class="dot" style="background:#1F9D6A"></div>Room Breakdown — ${targetYear} Weekly Averages &amp; 52-Week Single-Sunday Highs</div>
  ${kidRooms.length ? `<table>
    <thead><tr><th>Room (Kids Only)</th><th class="num">${targetYear} Avg / Sun</th><th class="num">Easter 2026</th><th class="num">52-Week High</th></tr></thead>
    <tbody>${roomRows}</tbody>
  </table>` : `<div class="empty">No room breakdown data available.</div>`}
</div>

${specialRows ? `<div class="section">
  <div class="section-title"><div class="dot" style="background:#E89A3A"></div>Special Services in ${targetYear}</div>
  <table>
    <thead><tr><th>Service</th><th>Rooms</th><th class="num">Kids</th></tr></thead>
    <tbody>${specialRows}</tbody>
  </table>
  <div class="muted" style="font-size:11px;margin-top:6px">Headcounts taken from check-ins. Not included in Sunday averages.</div>
</div>` : ""}

<div class="section">
  <div class="section-title"><div class="dot" style="background:#4F8CFF"></div>New Families with Kids in ${targetYear} (${familiesYTD.length})</div>
  ${familiesYTD.length ? `<table>
    <thead><tr><th>Household</th><th>Kids</th><th>Adults</th><th>Created</th></tr></thead>
    <tbody>${familyRows}</tbody>
  </table>` : `<div class="empty">No new families with kids found in ${targetYear}.</div>`}
</div>

<div class="section">
  <div class="section-title"><div class="dot" style="background:#5a4fc4"></div>New City Kids Volunteers in ${targetYear} (${newTeamMembers.length})</div>
  ${newTeamMembers.length ? `<table>
    <thead><tr><th>Name</th><th>Team</th><th>First Served</th></tr></thead>
    <tbody>${teamRows}</tbody>
  </table>` : `<div class="empty">Team roster cache is warming or no new volunteers recorded yet.</div>`}
</div>
`;

  return wrapReportHtml({
    title: "City Kids Report — " + targetYear,
    heading: "City Kids Year-to-Date Report",
    subtitle: targetYear + " · Kids Only (KUEST Team excluded)",
    headerClass: "kids",
    rightText: targetYear + " YTD",
    churchName: cfg.churchName,
    tz,
    bodyHtml,
  });
}

// ── 3. New Profiles This Week Report (XSS-safe) ────────
async function renderNewProfilesReportHtml(cfg) {
  const tz = cfg.timezone || "America/Chicago";
  const now = new Date();
  const todayISO = formatLocalISO(now, tz);
  const [ty, tm, td] = todayISO.split("-").map(Number);
  const todayUTC = new Date(Date.UTC(ty, tm - 1, td));
  const weekStartUTC = new Date(todayUTC.getTime() - todayUTC.getUTCDay() * 86400000);
  const weekStartDate = weekStartUTC.toISOString().slice(0, 10);
  const tzOffset = getTzOffsetForDate(weekStartDate, tz);
  const sinceISO = weekStartDate + "T00:00:00" + tzOffset;
  const sinceMs = new Date(sinceISO).getTime();

  const fmtDay = d => d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: tz });
  const reportDate = fmtDay(new Date(sinceISO)) + " – " + fmtDay(now) + ", " + ty;

  const { data: peopleData } = await pcoPaginate(
    "/people/v2/people?where[created_at][gte]=" + encodeURIComponent(sinceISO) + "&order=-created_at&per_page=100&fields[Person]=first_name,last_name,created_at,child",
    { maxPages: 20 }
  );
  const newPeople = peopleData.map(p => ({
    id: p.id,
    name: (((p.attributes || {}).first_name || "") + " " + ((p.attributes || {}).last_name || "")).trim(),
    createdAt: (p.attributes || {}).created_at || "",
    child: !!(p.attributes || {}).child,
  }));

  const checkInPersonIds = new Set();
  await pcoPaginate(
    "/check-ins/v2/check_ins?where[created_at][gte]=" + encodeURIComponent(sinceISO) + "&per_page=100",
    {
      maxPages: 40,
      onPage: page => {
        for (const ci of page) {
          const pid = ci.relationships && ci.relationships.person && ci.relationships.person.data && ci.relationships.person.data.id;
          if (pid) checkInPersonIds.add(pid);
        }
      },
    }
  );

  const groupSignupPersonIds = new Set();
  const groupSignupNames = {};
  await pcoPaginate(
    "/groups/v2/memberships?include=group&order=-joined_at&per_page=100",
    {
      maxPages: 15,
      onPage: (page, included) => {
        const gMap = {};
        for (const inc of included) if (inc.type === "Group") gMap[inc.id] = (inc.attributes && inc.attributes.name) || "Group";
        for (const m of page) {
          const joinedAt = (m.attributes && m.attributes.joined_at) || "";
          if (!joinedAt || new Date(joinedAt).getTime() < sinceMs) continue;
          const pid = m.relationships && m.relationships.person && m.relationships.person.data && m.relationships.person.data.id;
          const gid = m.relationships && m.relationships.group && m.relationships.group.data && m.relationships.group.data.id;
          if (pid) { groupSignupPersonIds.add(pid); groupSignupNames[pid] = gMap[gid] || "Group"; }
        }
      },
      stopWhen: page => {
        if (!page.length) return true;
        const last = (page[page.length - 1].attributes && page[page.length - 1].attributes.joined_at) || "";
        return !last || new Date(last).getTime() < sinceMs;
      },
    }
  );

  const tagged = newPeople.map(p => {
    const timeStr = p.createdAt
      ? new Date(p.createdAt).toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: tz })
      : "—";
    let source = p.child ? "Child Profile" : "Direct / Connect Card";
    let badgeCls = "badge-gray";
    if (checkInPersonIds.has(p.id) && groupSignupPersonIds.has(p.id)) {
      source = "Check-In + Group Sign-Up";
      badgeCls = "badge-indigo";
    } else if (checkInPersonIds.has(p.id)) {
      source = p.child ? "City Kids Check-In" : "Family Check-In";
      badgeCls = "badge-blue";
    } else if (groupSignupPersonIds.has(p.id)) {
      source = "Group — " + (groupSignupNames[p.id] || "");
      badgeCls = "badge-green";
    }
    return { ...p, timeStr, source, badgeCls };
  });

  const rows = tagged.length
    ? tagged.map(p => `<tr>
        <td>
          <div style="display:flex;align-items:center;gap:10px">
            <div class="avatar" style="background:#EEF0FF;color:#5a4fc4">${esc(initials(p.name))}</div>
            <div>
              <div class="person-name"><a href="https://people.planningcenteronline.com/people/AC${esc(p.id)}" target="_blank" style="color:inherit;text-decoration:none">${esc(p.name || "Unknown")} ↗</a></div>
              ${p.child ? '<div class="person-meta">Child</div>' : ""}
            </div>
          </div>
        </td>
        <td class="muted">${esc(p.timeStr)}</td>
        <td><span class="badge ${p.badgeCls}">${esc(p.source)}</span></td>
      </tr>`).join("")
    : `<tr><td colspan="3" class="empty" style="text-align:center;padding:24px">No new profiles found this week</td></tr>`;

  const bodyHtml = `
<div class="kpi-grid four">
  <div class="kpi"><div class="kpi-label">New Profiles</div><div class="kpi-value">${fmt(tagged.length)}</div><div class="kpi-sub">Since Sunday</div></div>
  <div class="kpi"><div class="kpi-label">Check-Ins</div><div class="kpi-value">${fmt(tagged.filter(p => p.source.includes("Check-In")).length)}</div><div class="kpi-sub">Families &amp; kids</div></div>
  <div class="kpi"><div class="kpi-label">Group Sign-Ups</div><div class="kpi-value">${fmt(tagged.filter(p => p.source.startsWith("Group")).length)}</div><div class="kpi-sub">Joined a group</div></div>
  <div class="kpi"><div class="kpi-label">Direct / Cards</div><div class="kpi-value">${fmt(tagged.filter(p => p.badgeCls === "badge-gray").length)}</div><div class="kpi-sub">Connect Card or app</div></div>
</div>
<div class="section">
  <table>
    <thead><tr><th>Name</th><th>Created</th><th>Source</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>
</div>`;

  return wrapReportHtml({
    title: "New Profiles — Week of " + weekStartDate,
    heading: "New Church Center Profiles",
    subtitle: reportDate,
    rightText: tagged.length + " new profile" + (tagged.length === 1 ? "" : "s"),
    churchName: cfg.churchName,
    tz,
    bodyHtml,
  });
}

module.exports = {
  esc,
  renderSundayReportHtml,
  renderCityKidsReportHtml,
  renderNewProfilesReportHtml,
};

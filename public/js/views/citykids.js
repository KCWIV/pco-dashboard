import {
  esc, fmt, avatarHTML, stPill, sortServiceTimes, getServiceColor, CHART_COLOR,
  pcoPersonUrl, pcoCheckinsUrl, pcoLinkBtn, downloadCSV
} from "../utils.js";
import { statCard, barChart } from "../charts.js";

let selectedRoomService = null;
let detailTab = "trend"; // trend | new_families | lapsed | multi | room_tables
let selectedKidsWeekIdx = null;

function fmtSpecialDate(iso) {
  return new Date(iso + "T12:00:00").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
}

export function renderCityKidsView(container, state, { navigate, refreshView }) {
  const D = state.D;
  const sun = D.latestInPersonSunday;
  const cfg = D.config || {};
  const recentLabels = D.recentWeeksLabels || [];
  const lastRecIdx = Math.max(0, recentLabels.length - 1);
  if (selectedKidsWeekIdx === null || selectedKidsWeekIdx > lastRecIdx) {
    const at = (D.recentWeeksISOs || []).indexOf(sun.iso);
    selectedKidsWeekIdx = at >= 0 ? at : lastRecIdx;
  }

  const roomsBySvc = sun.kidsRoomsByService || {};
  const volRoomsBySvc = sun.kidsVolunteerRoomsByService || {};
  const svcTimes = sortServiceTimes(Object.keys(roomsBySvc));
  if (!selectedRoomService || !roomsBySvc[selectedRoomService]) {
    selectedRoomService = svcTimes.slice().sort((a, b) => {
      const sa = (roomsBySvc[a] || []).reduce((s, r) => s + r.count, 0);
      const sb = (roomsBySvc[b] || []).reduce((s, r) => s + r.count, 0);
      return sb - sa;
    })[0] || null;
  }

  const activeRooms = selectedRoomService ? (roomsBySvc[selectedRoomService] || []) : [];
  const activeVolRooms = selectedRoomService ? (volRoomsBySvc[selectedRoomService] || []) : [];

  const roomTilesHtml = activeRooms.map(r => {
    const cls = r.pct != null ? (r.pct >= 100 ? "over" : r.pct >= 85 ? "hot" : "") : "";
    const barColor = cls === "over" ? "var(--red)" : cls === "hot" ? "var(--orange)" : "var(--data)";
    const fillW = r.pct != null ? Math.min(100, r.pct) : 0;
    return `<div class="room-tile ${cls}">
      <div class="nm">${esc(r.name)}</div>
      <div class="ct">${fmt(r.count)}</div>
      <div class="cap">${r.capacity ? `of ${r.capacity} cap (${r.pct}%)` : "No cap set"}</div>
      <div class="track"><i style="width:${fillW}%;background:${barColor}"></i></div>
    </div>`;
  }).join("") || `<div class="l-sub">No room headcounts entered for ${esc(sun.label)}. ${pcoLinkBtn(pcoCheckinsUrl("609801"), "Enter in PCO ↗")}</div>`;

  // ── Single Tabbed Detail Card (replaces 7 stacked panels!) ────────────────
  const lapsed = D.lapsedKids || [];
  const nfList = (D.recentNewKidsFamilies && D.recentNewKidsFamilies[selectedKidsWeekIdx]) || [];
  const multiList = (D.recentMultiServiceKids && D.recentMultiServiceKids[selectedKidsWeekIdx]) || [];
  const wkPickerStart = Math.max(0, recentLabels.length - 4);
  const weekBtns = Array.from({ length: recentLabels.length - wkPickerStart }, (_, idx) => {
    const wi = recentLabels.length - 1 - idx;
    return `<button class="chip${wi === selectedKidsWeekIdx ? " on" : ""}" data-ck-wk="${wi}">${esc(recentLabels[wi])}</button>`;
  }).join("");

  let detailBody = "";
  if (detailTab === "trend") {
    const ckbs = D.kidsCountByService || {};
    const ckKeys = sortServiceTimes(Object.keys(ckbs).filter(k => k !== "Unknown"));
    const ds = ckKeys.length
      ? ckKeys.map(k => ({ label: k, data: ckbs[k], color: getServiceColor(k) }))
      : [{ label: "Kids", data: D.kidsAttendance || [], color: CHART_COLOR }];
    const partial = D.labels.map((_, i) => D.kidsMissing[i] && D.kidsAttendance[i] > 0);
    const leg = ds.map(d => `<span style="color:${d.color}">■</span> ${esc(d.label)}`).join(" &nbsp;");
    detailBody = `<div class="l-sub" style="margin-bottom:10px">${leg} · ${D.grouping === "monthly_avg" ? "Average of Sundays with full room counts" : "Room headcounts"}${partial.some(Boolean) ? " · * some rooms not entered" : ""}</div>` +
      barChart(D.labels.map((l, i) => l + (partial[i] ? "*" : "")), ds, 200, {
        stacked: true, showTotals: true,
        notes: D.labels.map((_, i) => D.atHome[i] ? "At home" : !(D.kidsAttendance[i] > 0) ? "No counts" : ""),
      });
  } else if (detailTab === "new_families") {
    detailBody = `<div class="chips" style="margin-bottom:12px">${weekBtns}</div>` +
      (nfList.map(fam => {
        const kids = (fam.members || []).filter(m => m.child).map(m => m.name).join(", ");
        const adults = (fam.members || []).filter(m => !m.child).map(m => m.name).join(", ");
        return `<div class="lrow">
          ${avatarHTML(fam.name, "sm")}
          <div class="l-main">
            <div class="l-name">${esc(fam.name)}</div>
            <div class="l-sub">Kids: ${esc(kids || "—")}${adults ? " · Parents: " + esc(adults) : ""}</div>
          </div>
          ${pcoLinkBtn(pcoPersonUrl(fam.primaryPersonId))}
        </div>`;
      }).join("") || `<div class="l-sub" style="padding:14px 0">No new families with kids for week of ${esc(recentLabels[selectedKidsWeekIdx] || "")}.</div>`);
  } else if (detailTab === "lapsed") {
    detailBody = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;gap:8px;flex-wrap:wrap">
        <div class="l-sub">Came at least twice in the 12 Sundays before, but none of the last 4</div>
        <button class="btn-sm" id="btn-export-lapsed">Export</button>
      </div>
      <div style="overflow-x:auto">
        <table>
          <thead><tr><th>Child</th><th class="num">Visits before</th><th>Last here</th><th class="num">Sundays missed</th><th class="num">Profile</th></tr></thead>
          <tbody>${lapsed.slice(0, 25).map(k => `<tr>
            <td><strong>${esc(k.name)}</strong></td>
            <td class="num">${k.priorVisits}×</td>
            <td>${esc(k.lastSeenLabel)}</td>
            <td class="num">${stPill("danger", k.weeksAbsent)}</td>
            <td class="num">${pcoLinkBtn(pcoPersonUrl(k.pid))}</td>
          </tr>`).join("") || `<tr><td colspan="5" class="l-sub" style="text-align:center;padding:16px">No regular kids are missing.</td></tr>`}</tbody>
        </table>
      </div>`;
  } else if (detailTab === "multi") {
    detailBody = `<div class="chips" style="margin-bottom:12px">${weekBtns}</div>` +
      (multiList.map(kid => `<div class="lrow">
        ${avatarHTML(kid.name, "sm")}
        <div class="l-main"><div class="l-name">${esc(kid.name)}</div><div class="l-sub">${esc((kid.services || []).join(" + "))}</div></div>
        ${stPill("wait", kid.serviceCount + "×")}
        ${pcoLinkBtn(pcoPersonUrl(kid.pid))}
      </div>`).join("") || `<div class="l-sub" style="padding:14px 0">No multi-service kids for week of ${esc(recentLabels[selectedKidsWeekIdx] || "")}.</div>`);
  } else {
    const rb = D.recentKidsRoomBreakdown || {};
    const rbSvcs = sortServiceTimes(Object.keys(rb));
    detailBody = rbSvcs.map(st => {
      const rooms = rb[st] || {};
      const names = Object.keys(rooms).sort();
      if (!names.some(r => (rooms[r] || []).some(v => v > 0))) return "";
      const headers = recentLabels.map(l => `<th class="num">${esc(l)}</th>`).join("");
      const rows = names.map(r => `<tr><td><strong>${esc(r)}</strong></td>${(rooms[r] || []).map(v => `<td class="num">${v || "—"}</td>`).join("")}</tr>`).join("");
      const totals = recentLabels.map((_, i) => `<td class="num"><strong>${fmt(names.reduce((s, r) => s + ((rooms[r] || [])[i] || 0), 0))}</strong></td>`).join("");
      return `<div style="margin-bottom:18px">
        <div style="font-weight:700;font-size:13.5px;margin-bottom:8px"><span style="color:${getServiceColor(st)}">●</span> ${esc(st)}</div>
        <div style="overflow-x:auto"><table>
          <thead><tr><th>Room (Kids Only)</th>${headers}</tr></thead>
          <tbody>${rows}<tr style="background:var(--surface)"><td><strong>Total</strong></td>${totals}</tr></tbody>
        </table></div>
      </div>`;
    }).join("") || `<div class="l-sub">No 8-week room tables available.</div>`;
    const specials = D.specialKidsServices || [];
    if (specials.length) {
      detailBody = specials.map(s => `<div style="margin-bottom:22px">
        <div style="font-weight:700;font-size:13.5px">${esc(s.name)} · ${esc(fmtSpecialDate(s.iso))}, ${esc(s.time)}</div>
        <div class="l-sub" style="margin-bottom:8px">Headcounts taken from check-ins. Not part of Sunday totals.</div>
        <div style="overflow-x:auto"><table>
          <thead><tr><th>Room (Kids Only)</th><th class="num">Headcount</th></tr></thead>
          <tbody>${Object.keys(s.rooms).sort().map(r => `<tr><td><strong>${esc(r)}</strong></td><td class="num">${fmt(s.rooms[r])}</td></tr>`).join("")}
          <tr style="background:var(--surface)"><td><strong>Total</strong></td><td class="num"><strong>${fmt(s.total)}</strong></td></tr></tbody>
        </table></div>
      </div>`).join("") + detailBody;
    }
  }

  const missingKids = (sun.completeness && sun.completeness.missingKidsHeadcounts) || [];

  container.innerHTML = `
    ${missingKids.length ? `<div class="completeness-banner warn">
      <div><strong>Room counts missing for ${esc(sun.label)}:</strong> ${esc(missingKids.join(", "))}</div>
      ${pcoLinkBtn(pcoCheckinsUrl("609801"), "Enter in PCO ↗")}
    </div>` : ""}

    <div class="metrics">
      ${statCard({ label: `Kids on ${esc(sun.label)}`, value: sun.kids === null ? "—" : fmt(sun.kids), sub: sun.kids === null ? "Room counts not entered" : !sun.kidsComplete ? "Some room counts are missing" : sun.rollingAvgKids !== null ? `Room headcounts. Recent average is ${fmt(sun.rollingAvgKids)}.` : "Room headcounts" })}
      ${statCard({ label: "New families", value: fmt((sun.newKidsFamilies || []).length), sub: "Households with children, this week" })}
      ${statCard({ label: "Regular kids missing", value: fmt(lapsed.length), sub: "None of the last 4 Sundays" })}
    </div>

    <div class="panel">
      <div class="panel-head">
        <div>
          <div class="ph-title">Rooms on ${esc(sun.label)}${selectedRoomService ? `, ${esc(selectedRoomService)}` : ""}</div>
          <div class="ph-sub">
            ${cfg.capacitiesConfigured ? "Against your room limits." : `Using default room limits. <a href="#settings" id="link-edit-caps"><strong>Set your own →</strong></a>`}
            ${activeVolRooms.length ? ` · Volunteers, not counted as kids: ${activeVolRooms.map(v => `${esc(v.name)} (${v.count})`).join(", ")}` : ""}
          </div>
        </div>
        <div class="chips" id="ck-svc-chips">
          ${svcTimes.map(t => `<button class="chip${t === selectedRoomService ? " on" : ""}" data-svc="${esc(t)}">${esc(t)}</button>`).join("")}
        </div>
      </div>
      <div class="rooms-grid">${roomTilesHtml}</div>
    </div>

    <div class="panel">
      <div class="panel-head">
        <div class="seg" id="ck-detail-tabs">
          <button class="${detailTab === "trend" ? "on" : ""}" data-dt="trend">Trend</button>
          <button class="${detailTab === "new_families" ? "on" : ""}" data-dt="new_families">New families (${(sun.newKidsFamilies || []).length})</button>
          <button class="${detailTab === "lapsed" ? "on" : ""}" data-dt="lapsed">Missing kids (${lapsed.length})</button>
          <button class="${detailTab === "multi" ? "on" : ""}" data-dt="multi">Two services</button>
          <button class="${detailTab === "room_tables" ? "on" : ""}" data-dt="room_tables">By room</button>
        </div>
      </div>
      ${detailBody}
    </div>
  `;

  const editCaps = container.querySelector("#link-edit-caps");
  if (editCaps) editCaps.onclick = e => { e.preventDefault(); navigate("settings"); };
  container.querySelectorAll("#ck-svc-chips button").forEach(b => { b.onclick = () => { selectedRoomService = b.getAttribute("data-svc"); refreshView(); }; });
  container.querySelectorAll("#ck-detail-tabs button").forEach(b => { b.onclick = () => { detailTab = b.getAttribute("data-dt"); refreshView(); }; });
  container.querySelectorAll("[data-ck-wk]").forEach(b => { b.onclick = () => { selectedKidsWeekIdx = Number(b.getAttribute("data-ck-wk")); refreshView(); }; });

  const expLapsed = container.querySelector("#btn-export-lapsed");
  if (expLapsed) {
    expLapsed.onclick = () => {
      downloadCSV("city-kids-lapsed.csv", [
        ["Name", "Prior Visits", "Last Seen", "Weeks Absent", "PCO Link"],
        ...lapsed.map(k => [k.name, k.priorVisits, k.lastSeenISO, k.weeksAbsent, pcoPersonUrl(k.pid) || ""]),
      ]);
    };
  }
}

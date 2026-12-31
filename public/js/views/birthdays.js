import { esc, fmt, avatarHTML, stPill, pcoPersonUrl, pcoLinkBtn } from "../utils.js";
import { statCard } from "../charts.js";

let audienceFilter = "core"; // core | adults | all | kids
let selectedMonth = new Date().getMonth(); // 0..11
let bdSearch = "";

const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_FULL = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function matchesAudience(p) {
  if (audienceFilter === "core") return !!p.isCoreCommunity;
  if (audienceFilter === "adults") return !p.child;
  if (audienceFilter === "kids") return !!p.child;
  return true;
}

export function renderBirthdaysView(container, state, { refreshView }) {
  const BD = state.BD;
  if (state.bdLoading || !BD) {
    container.innerHTML = `<div class="panel" style="text-align:center;padding:56px 20px"><div class="spinner"></div><div class="l-sub" style="margin-top:12px">Loading birthdays &amp; cross-referencing Volunteers + Life Groups…</div></div>`;
    return;
  }
  if (BD.error) {
    container.innerHTML = `<div class="panel" style="color:var(--red)">Error loading birthdays: ${esc(BD.error)}</div>`;
    return;
  }

  const thisWeek = (BD.thisWeek || []).filter(matchesAudience);
  const todayList = (BD.today || []).filter(matchesAudience);
  const allFiltered = (BD.allBirthdays || []).filter(matchesAudience);

  const monthCounts = new Array(12).fill(0);
  allFiltered.forEach(p => { monthCounts[p.month - 1]++; });
  const maxMo = Math.max(...monthCounts, 1);

  const monthPeople = allFiltered
    .filter(p => p.month === selectedMonth + 1)
    .filter(p => !bdSearch || p.name.toLowerCase().includes(bdSearch.toLowerCase()))
    .sort((a, b) => a.day - b.day || a.name.localeCompare(b.name));

  const renderPersonRow = (p, showDays = false) => {
    const badges = [
      p.isVolunteer ? stPill("go", p.teams && p.teams[0] ? p.teams[0] : "Volunteer") : "",
      p.inLifeGroup ? stPill("find", "Life Group") : "",
      p.child ? stPill("quiet", "Child") : "",
    ].filter(Boolean).join(" ");
    const dayTxt = showDays
      ? (p.daysUntil === 0 ? stPill("find", "Today!") : p.daysUntil === 1 ? stPill("blue", "Tomorrow") : stPill("quiet", `In ${p.daysUntil}d`))
      : `<span class="l-sub">${MONTHS_SHORT[p.month - 1]} ${p.day}</span>`;
    return `<div class="lrow">
      ${avatarHTML(p.name, "sm")}
      <div class="l-main">
        <div class="l-name">${esc(p.name)} ${badges}</div>
        <div class="l-sub">${MONTHS_FULL[p.month - 1]} ${p.day}${p.turningAge ? ` · Turning ${p.turningAge}` : ""}${p.lifeGroups && p.lifeGroups.length ? ` · LG: ${esc(p.lifeGroups[0])}` : ""}</div>
      </div>
      ${dayTxt}
      ${pcoLinkBtn(pcoPersonUrl(p.id), "PCO ↗")}
    </div>`;
  };

  container.innerHTML = `
    <div class="panel" style="padding:12px 18px;display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">
      <div class="chips" id="bd-aud-chips">
        <button class="chip${audienceFilter === "core" ? " on" : ""}" data-aud="core">Volunteers and Life Groups (${fmt(BD.coreTotal || 0)})</button>
        <button class="chip${audienceFilter === "adults" ? " on" : ""}" data-aud="adults">All adults</button>
        <button class="chip${audienceFilter === "all" ? " on" : ""}" data-aud="all">Everyone (${fmt(BD.total || 0)})</button>
        <button class="chip${audienceFilter === "kids" ? " on" : ""}" data-aud="kids">Kids</button>
      </div>
    </div>

    <div class="metrics">
      ${statCard({ label: "Today", value: fmt(todayList.length), sub: todayList.length ? todayList.slice(0, 3).map(p => p.name.split(" ")[0]).join(", ") : "No birthdays today" })}
      ${statCard({ label: "Next 7 days", value: fmt(thisWeek.length), sub: "For the group picked above" })}
      ${statCard({ label: MONTHS_FULL[selectedMonth], value: fmt(monthCounts[selectedMonth]), sub: "Birthdays in this month" })}
      ${statCard({ label: "Volunteers and Life Groups", value: fmt(BD.coreTotal || 0), sub: "People who serve or are in a group" })}
    </div>

    <div class="grid-2">
      <div class="panel">
        <div class="panel-head">
          <div><div class="ph-title">This week (${thisWeek.length})</div><div class="ph-sub">Open a profile in Planning Center to send a note</div></div>
        </div>
        <div style="max-height:420px;overflow-y:auto">
          ${thisWeek.map(p => renderPersonRow(p, true)).join("") || `<div class="l-sub" style="padding:20px 0;text-align:center">No birthdays in the next 7 days for this filter.</div>`}
        </div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <div><div class="ph-title">By month</div><div class="ph-sub">Pick a month to see everyone</div></div>
        </div>
        <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-bottom:16px" id="bd-month-grid">
          ${MONTHS_SHORT.map((m, mi) => `
            <button type="button" data-mo="${mi}" style="border:1.5px solid ${mi === selectedMonth ? "var(--brand)" : "transparent"};background:${mi === selectedMonth ? "var(--brand-light)" : "var(--surface)"};border-radius:14px;padding:10px 6px;cursor:pointer;text-align:center">
              <div style="font-size:11.5px;font-weight:700;color:${mi === selectedMonth ? "var(--brand)" : "var(--muted)"}">${m}</div>
              <div style="font-size:19px;font-weight:750;margin:2px 0;font-variant-numeric:tabular-nums">${monthCounts[mi]}</div>
              <div class="track" style="height:4px"><i style="width:${Math.round((monthCounts[mi] / maxMo) * 100)}%;background:var(--data)"></i></div>
            </button>
          `).join("")}
        </div>
        <input class="input input-full" id="bd-search-inp" type="search" placeholder="Search ${MONTHS_FULL[selectedMonth]} birthdays…" value="${esc(bdSearch)}" style="margin-bottom:10px"/>
        <div style="max-height:280px;overflow-y:auto">
          ${monthPeople.slice(0, 80).map(p => renderPersonRow(p, false)).join("") || `<div class="l-sub" style="text-align:center;padding:16px">No matches in ${MONTHS_FULL[selectedMonth]}.</div>`}
        </div>
      </div>
    </div>
  `;

  container.querySelectorAll("#bd-aud-chips button").forEach(b => { b.onclick = () => { audienceFilter = b.getAttribute("data-aud"); refreshView(); }; });
  container.querySelectorAll("#bd-month-grid button").forEach(b => { b.onclick = () => { selectedMonth = Number(b.getAttribute("data-mo")); refreshView(); }; });
  const inp = container.querySelector("#bd-search-inp");
  if (inp) {
    inp.oninput = () => {
      bdSearch = inp.value;
      clearTimeout(window._bdST);
      window._bdST = setTimeout(() => {
        refreshView();
        const el = container.querySelector("#bd-search-inp");
        if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
      }, 180);
    };
  }
}

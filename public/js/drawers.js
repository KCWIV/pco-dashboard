import {
  $, esc, fmt, avatarHTML, stPill, healthColor, healthKind, healthLabel,
  rateColor, participationRate, pcoPersonUrl, pcoGroupUrl, pcoLinkBtn
} from "./utils.js";
import { sparkline } from "./charts.js";
import { api } from "./api.js";

const lgDetailCache = {};

export function closeDrawer() {
  const ov = $("drawer-overlay");
  if (ov) ov.style.display = "none";
}

function openDrawerHtml(html) {
  const ov = $("drawer-overlay");
  const panel = $("drawer-panel");
  if (!ov || !panel) return;
  panel.innerHTML = html;
  ov.style.display = "flex";
}

// ── 1. Volunteer Profile Slide-Out Drawer ────────────────────────────────────
export function openVolunteerDrawer(vol, state) {
  if (!vol) return;
  const D = state.D;
  const N = (vol.confirmedByWeek || []).length;
  const weeksServed = (vol.confirmedByWeek || []).filter(c => c > 0).length;
  const weeksSched = (vol.scheduledByWeek || []).filter(s => s > 0).length;
  const rate = participationRate(vol);
  const pcoUrl = pcoPersonUrl(vol.pid);

  const renderDots = count => {
    const start = Math.max(0, N - count);
    const labels = (D && D.sundays ? D.sundays.map(s => s.label) : []);
    return Array.from({ length: N - start }, (_, idx) => {
      const wi = start + idx;
      const c = (vol.confirmedByWeek || [])[wi] || 0;
      const s = (vol.scheduledByWeek || [])[wi] || 0;
      const d = (vol.declinedByWeek || [])[wi] || 0;
      const lbl = labels[wi] || `Wk ${wi + 1}`;
      let bg = "var(--border)", title = `${lbl}: Not scheduled`;
      if (c > 0) { bg = "var(--green)"; title = `${lbl}: Confirmed (${c})`; }
      else if (d > 0) { bg = "var(--amber)"; title = `${lbl}: Declined`; }
      else if (s > 0) { bg = "var(--red)"; title = `${lbl}: Unconfirmed / missed`; }
      return `<div class="vd-dot" style="background:${bg}" title="${esc(title)}"></div>`;
    }).join("");
  };

  openDrawerHtml(`
    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;margin-bottom:18px">
      <div style="display:flex;align-items:center;gap:12px">
        ${avatarHTML(vol.name, "lg")}
        <div>
          <div style="font-size:20px;font-weight:750;letter-spacing:-.02em">${esc(vol.name)}</div>
          <div style="font-size:12.5px;color:var(--muted);margin-top:2px">${esc((vol.teams || []).join(" · ") || "Volunteer")}</div>
          ${vol.primaryLeader ? `<div style="font-size:12px;color:var(--brand);margin-top:2px">Team Leader: ${esc(vol.primaryLeader)}</div>` : ""}
        </div>
      </div>
      <div style="display:flex;gap:8px;align-items:center">
        ${pcoLinkBtn(pcoUrl, "Open in PCO ↗")}
        <button class="btn-ghost" id="drawer-close-btn">✕</button>
      </div>
    </div>

    <div class="vd-stat-row">
      <div class="vd-stat"><div class="vd-stat-label">Weeks Served</div><div class="vd-stat-value" style="color:var(--brand)">${fmt(weeksServed)}</div></div>
      <div class="vd-stat"><div class="vd-stat-label">Reliability</div><div class="vd-stat-value" style="color:${rateColor(rate)}">${rate}%</div></div>
      <div class="vd-stat"><div class="vd-stat-label">Weeks Scheduled</div><div class="vd-stat-value">${fmt(weeksSched)}</div></div>
    </div>

    <div class="seg" style="margin-bottom:16px">
      <button class="on" id="vd-btn-act">Serve History (52 wks)</button>
      <button id="vd-btn-prof">PCO Profile</button>
    </div>

    <div id="vd-pane-act">
      <div class="vd-stat-label" style="margin-bottom:8px">Last 26 Sundays</div>
      <div class="vd-dot-grid">${renderDots(26)}</div>
      <div style="display:flex;gap:14px;font-size:11.5px;color:var(--muted);flex-wrap:wrap;margin-bottom:18px">
        <span><b style="color:var(--green)">●</b> Confirmed</span>
        <span><b style="color:var(--amber)">●</b> Declined</span>
        <span><b style="color:var(--red)">●</b> Unconfirmed</span>
        <span><b style="color:var(--muted2)">●</b> Not scheduled</span>
      </div>
      <div class="vd-stat-label" style="margin-bottom:6px">Positions</div>
      <div class="chips">${(vol.positions || []).map(p => `<span class="st quiet">${esc(p)}</span>`).join("") || '<span class="l-sub">No positions listed</span>'}</div>
    </div>

    <div id="vd-pane-prof" style="display:none">
      <div id="vd-prof-body" style="color:var(--muted);font-size:13px;padding:18px 0">Loading from Planning Center…</div>
    </div>
  `);

  $("drawer-close-btn").onclick = closeDrawer;
  $("vd-btn-act").onclick = () => {
    $("vd-btn-act").classList.add("on");
    $("vd-btn-prof").classList.remove("on");
    $("vd-pane-act").style.display = "block";
    $("vd-pane-prof").style.display = "none";
  };
  let profLoaded = false;
  $("vd-btn-prof").onclick = async () => {
    $("vd-btn-prof").classList.add("on");
    $("vd-btn-act").classList.remove("on");
    $("vd-pane-act").style.display = "none";
    $("vd-pane-prof").style.display = "block";
    if (profLoaded) return;
    profLoaded = true;
    if (!vol.pid || !/^\d+$/.test(String(vol.pid)) || state.isDemo) {
      $("vd-prof-body").innerHTML = `<div class="l-sub">Live PCO profile lookup requires a connected PCO person ID.</div>`;
      return;
    }
    try {
      const p = await api.getVolPerson(vol.pid);
      const rows = [];
      if (p.birthdate) rows.push(["Birthday", p.birthdate]);
      if (p.anniversary) rows.push(["Member / Anniversary", p.anniversary]);
      if (p.createdAt) rows.push(["In PCO Since", p.createdAt.slice(0, 10)]);
      if (p.membership) rows.push(["Membership", p.membership]);
      if (p.maritalStatus) rows.push(["Marital Status", p.maritalStatus]);
      for (const f of p.fieldData || []) rows.push([f.name, f.value]);
      $("vd-prof-body").innerHTML = rows.length
        ? rows.map(([k, v]) => `<div class="vd-info-row"><span style="color:var(--muted)">${esc(k)}</span><strong>${esc(v)}</strong></div>`).join("")
        : `<div class="l-sub">No additional profile fields on file in Planning Center.</div>`;
    } catch (e) {
      $("vd-prof-body").innerHTML = `<div style="color:var(--red)">Could not load profile: ${esc(e.message)}</div>`;
    }
  };
}

// ── 2. Team Detail Slide-Out Drawer ──────────────────────────────────────────
export function openTeamDrawer(team, state) {
  if (!team) return;
  const D = state.D;
  const hc = healthColor(team.health);
  const leadersStr = (team.leaders || []).map(l => l.name).join(", ") || "No team leader assigned in PCO";
  const roster = (team.roster || []).slice().sort((a, b) => (a.isInactive === b.isInactive ? b.teamConfirmed - a.teamConfirmed : a.isInactive ? 1 : -1));

  const rosterRows = roster.map(m => {
    const badges = [
      m.isNew ? stPill("go", "New") : "",
      m.isInactive ? stPill("wait", "Inactive") : "",
      m.isMultiTeam ? stPill("blue", "Multi-team") : "",
    ].filter(Boolean).join(" ");
    const pcoUrl = pcoPersonUrl(m.pid);
    return `<div class="lrow click" data-open-vol="${esc(m.name)}">
      ${avatarHTML(m.name, "sm")}
      <div class="l-main">
        <div class="l-name">${esc(m.name)} ${badges}</div>
        <div class="l-sub">${m.teamConfirmed}/${m.teamScheduled} confirmed · Last: ${esc(m.lastTeamServeISO || "—")}${m.otherTeams && m.otherTeams.length ? " · Also: " + esc(m.otherTeams.slice(0, 2).join(", ")) : ""}</div>
      </div>
      <span class="st ${m.teamRate >= 80 ? "go" : m.teamRate >= 60 ? "wait" : "danger"}">${m.teamRate}%</span>
      ${pcoLinkBtn(pcoUrl)}
    </div>`;
  }).join("") || `<div class="l-sub" style="padding:12px 0">No roster activity in selected window.</div>`;

  openDrawerHtml(`
    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;margin-bottom:18px">
      <div>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
          <div style="font-size:20px;font-weight:750;letter-spacing:-.02em">${esc(team.name)}</div>
          ${stPill(healthKind(team.health), `${team.health}/100 · ${healthLabel(team.health)}`)}
        </div>
        <div style="font-size:12.5px;color:var(--muted);margin-top:4px">${esc(team.category)} · Leaders: <strong>${esc(leadersStr)}</strong></div>
      </div>
      <button class="btn-ghost" id="drawer-close-btn">✕</button>
    </div>

    <div class="vd-stat-row">
      <div class="vd-stat"><div class="vd-stat-label">Fill Rate</div><div class="vd-stat-value" style="color:${rateColor(team.fillRate)}">${team.fillRate}%</div></div>
      <div class="vd-stat"><div class="vd-stat-label">Confirmed</div><div class="vd-stat-value" style="color:var(--green)">${fmt(team.confirmed)}</div></div>
      <div class="vd-stat"><div class="vd-stat-label">Declined</div><div class="vd-stat-value" style="color:var(--amber)">${fmt(team.declined)}</div></div>
      <div class="vd-stat"><div class="vd-stat-label">Unanswered</div><div class="vd-stat-value" style="color:var(--red)">${fmt(team.unconfirmed)}</div></div>
    </div>

    <div class="grid-2" style="margin-bottom:18px">
      <div class="vd-stat"><div class="vd-stat-label">Fill Rate Trend</div>${sparkline(team.fillRateByWeek, hc)}</div>
      <div class="vd-stat"><div class="vd-stat-label">Active Volunteers / Wk</div>${sparkline(team.uniqueMembersByWeek, "var(--brand)")}</div>
    </div>

    <div class="vd-stat-label" style="margin-bottom:8px">Team Roster (${roster.length})</div>
    <div id="team-drawer-roster">${rosterRows}</div>
  `);

  $("drawer-close-btn").onclick = closeDrawer;
  $("team-drawer-roster").querySelectorAll("[data-open-vol]").forEach(row => {
    row.onclick = () => {
      const name = row.getAttribute("data-open-vol");
      const vp = (D.volunteerProfiles || []).find(v => v.name === name);
      if (vp) openVolunteerDrawer(vp, state);
    };
  });
}

// ── 3. Life Group Detail Slide-Out Drawer ────────────────────────────────────
export async function openLifeGroupDrawer(group, state) {
  if (!group) return;
  openDrawerHtml(`
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:18px">
      <div style="font-size:19px;font-weight:750">${esc(group.displayName || group.name)}</div>
      <button class="btn-ghost" id="drawer-close-btn">✕</button>
    </div>
    <div style="text-align:center;padding:48px 0"><div class="spinner"></div><div class="l-sub" style="margin-top:10px">Loading group roster &amp; attendance…</div></div>
  `);
  $("drawer-close-btn").onclick = closeDrawer;

  try {
    const data = lgDetailCache[group.id] || await api.getLifeGroupDetail(group.id);
    lgDetailCache[group.id] = data;
    const leaders = data.leaders || [];
    const members = data.members || [];
    const attendance = data.attendance || [];

    let attHtml = "";
    if (attendance.length) {
      const attDates = attendance.slice().reverse();
      const maxAtt = Math.max(...attDates.map(a => a.attended + a.absent), 1);
      const totAtt = attDates.reduce((s, a) => s + a.attended, 0);
      const totPos = attDates.reduce((s, a) => s + a.attended + a.absent, 0);
      const avgPct = totPos ? Math.round((totAtt / totPos) * 100) : 0;
      attHtml = `<div style="background:var(--surface);border-radius:16px;padding:14px;margin-bottom:16px">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
          <div class="vd-stat-label" style="margin:0">Attendance (Last ${attDates.length} Meetings)</div>
          <strong style="color:${rateColor(avgPct)};font-size:13px">${avgPct}% avg</strong>
        </div>
        <div style="display:flex;align-items:flex-end;gap:4px;height:60px">
          ${attDates.map(a => {
            const hA = Math.round((a.attended / maxAtt) * 56);
            const hX = Math.round((a.absent / maxAtt) * 56);
            return `<div style="flex:1;display:flex;flex-direction:column;gap:1px" title="${esc(a.date)}: ${a.attended} present, ${a.absent} absent">
              ${hX ? `<div style="height:${hX}px;background:var(--red);opacity:.25;border-radius:3px 3px 0 0"></div>` : ""}
              <div style="height:${Math.max(2, hA)}px;background:var(--green);border-radius:3px"></div>
            </div>`;
          }).join("")}
        </div>
      </div>`;
    }

    openDrawerHtml(`
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;margin-bottom:16px">
        <div>
          <div style="font-size:19px;font-weight:750">${esc(group.displayName || group.name)}</div>
          <div class="l-sub">${esc(group.season || "")} · ${fmt(data.totalMembers)} members · ${esc(group.schedule || "No schedule")}</div>
        </div>
        <button class="btn-ghost" id="drawer-close-btn">✕</button>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:16px">
        ${pcoLinkBtn(data.pcoUrl || pcoGroupUrl(group.id), "Open in PCO Groups ↗")}
        ${group.churchCenterUrl ? pcoLinkBtn(group.churchCenterUrl, "Church Center Page ↗") : ""}
      </div>
      ${attHtml}
      <div class="vd-stat-label" style="margin-bottom:6px">Leaders (${leaders.length})</div>
      <div style="margin-bottom:16px">
        ${leaders.map(l => `<div class="lrow">${avatarHTML(l.firstName + " " + l.lastName, "sm")}<div class="l-main"><div class="l-name">${esc(l.firstName + " " + l.lastName)}</div><div class="l-sub">Leader${l.joinedAt ? " · Joined " + l.joinedAt : ""}</div></div>${pcoLinkBtn(pcoPersonUrl(l.id))}</div>`).join("") || '<div class="l-sub">No leaders assigned</div>'}
      </div>
      <div class="vd-stat-label" style="margin-bottom:6px">Members (${members.length})</div>
      <div>
        ${members.map(m => `<div class="lrow">${avatarHTML(m.firstName + " " + m.lastName, "sm")}<div class="l-main"><div class="l-name">${esc(m.firstName + " " + m.lastName)}</div><div class="l-sub">${m.joinedAt ? "Joined " + m.joinedAt : ""}</div></div>${pcoLinkBtn(pcoPersonUrl(m.id))}</div>`).join("") || '<div class="l-sub">No members</div>'}
      </div>
    `);
    $("drawer-close-btn").onclick = closeDrawer;
  } catch (e) {
    openDrawerHtml(`<div style="color:var(--red);padding:16px">Failed to load group: ${esc(e.message)}</div><button class="btn-ghost" id="drawer-close-btn">Close</button>`);
    $("drawer-close-btn").onclick = closeDrawer;
  }
}

// ── 4. Life Group Person Profile Drawer (Fixed seasonKey chronological sort!) ──
export function openLgPersonDrawer(personId, personName, state) {
  const history = ((state.LG && state.LG.personGroupHistory && state.LG.personGroupHistory[personId]) || [])
    .slice()
    .sort((a, b) => (b.seasonKey || 0) - (a.seasonKey || 0));

  const vp = (state.D && state.D.volunteerProfiles || []).find(v => (personId && v.pid === String(personId)) || v.name === personName);

  openDrawerHtml(`
    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;margin-bottom:18px">
      <div style="display:flex;gap:12px;align-items:center">
        ${avatarHTML(personName, "lg")}
        <div>
          <div style="font-size:20px;font-weight:750">${esc(personName)}</div>
          <div class="l-sub">Life Group History &amp; Involvement</div>
        </div>
      </div>
      <div style="display:flex;gap:8px;align-items:center">
        ${pcoLinkBtn(pcoPersonUrl(personId), "Open in PCO ↗")}
        <button class="btn-ghost" id="drawer-close-btn">✕</button>
      </div>
    </div>

    <div class="vd-stat-label" style="margin-bottom:8px">Life Groups (${history.length})</div>
    <div style="margin-bottom:18px">
      ${history.map(h => `<div class="lrow">
        <div class="l-main">
          <div class="l-name">${esc(h.groupName)}</div>
          <div class="l-sub">${esc(h.season)}${h.leader ? " · Leader: " + esc(h.leader) : ""}</div>
        </div>
        ${pcoLinkBtn(pcoGroupUrl(h.groupId), "Group ↗")}
      </div>`).join("") || '<div class="l-sub">No Life Group history found.</div>'}
    </div>

    ${vp ? `
      <div class="vd-stat-label" style="margin-bottom:8px">Also Serves as Volunteer</div>
      <div class="vd-stat-row">
        <div class="vd-stat"><div class="vd-stat-label">Confirmed</div><div class="vd-stat-value">${fmt(vp.totalConfirmed)}</div></div>
        <div class="vd-stat"><div class="vd-stat-label">Reliability</div><div class="vd-stat-value">${participationRate(vp)}%</div></div>
        <div class="vd-stat"><div class="vd-stat-label">Teams</div><div class="vd-stat-value">${vp.teams.length}</div></div>
      </div>
      <button class="btn-purple" id="btn-jump-vol">Open Full Volunteer Profile →</button>
    ` : ""}
  `);

  $("drawer-close-btn").onclick = closeDrawer;
  const jumpBtn = $("btn-jump-vol");
  if (jumpBtn && vp) jumpBtn.onclick = () => openVolunteerDrawer(vp, state);
}

// ── 5. Global Command Search Modal (Cmd+K — searches EVERYTHING!) ───────────
export function openGlobalSearch(state, navigate) {
  const ov = $("search-overlay");
  const inp = $("global-search-input");
  const box = $("global-search-results");
  if (!ov || !inp || !box) return;
  ov.style.display = "flex";
  inp.value = "";
  inp.focus();

  const renderResults = q => {
    const term = (q || "").trim().toLowerCase();
    if (!term) {
      box.innerHTML = `<div class="l-sub" style="padding:16px 4px">Find a person, team or Life Group, or ask something like “How was Easter?”</div>`;
      return;
    }
    const items = [];
    // Volunteers
    for (const v of (state.D && state.D.volunteerProfiles) || []) {
      if (v.name.toLowerCase().includes(term) || (v.teams || []).some(t => t.toLowerCase().includes(term))) {
        items.push({ kind: "Volunteer", title: v.name, sub: (v.teams || []).join(" · "), badge: "find", onClick: () => { closeGlobalSearch(); openVolunteerDrawer(v, state); } });
        if (items.length >= 6) break;
      }
    }
    // Teams
    for (const t of (state.D && state.D.teamsSummary) || []) {
      if (t.name.toLowerCase().includes(term) || (t.category || "").toLowerCase().includes(term)) {
        items.push({ kind: "Team", title: t.name, sub: `${t.category} · ${t.health}/100 health`, badge: healthKind(t.health), onClick: () => { closeGlobalSearch(); openTeamDrawer(t, state); } });
      }
    }
    // Kids Rooms
    const rooms = (state.D && state.D.latestInPersonSunday && state.D.latestInPersonSunday.kidsRoomsByService) || {};
    const seenRooms = new Set();
    for (const [svc, list] of Object.entries(rooms)) {
      for (const r of list) {
        if (r.name.toLowerCase().includes(term) && !seenRooms.has(r.name)) {
          seenRooms.add(r.name);
          items.push({ kind: "City Kids Room", title: r.name, sub: `${r.count} kids at ${svc}`, badge: "wait", onClick: () => { closeGlobalSearch(); navigate("citykids"); } });
        }
      }
    }
    // Life Groups
    for (const g of (state.LG && state.LG.groups) || []) {
      if ((g.name || "").toLowerCase().includes(term) || (g.leader || "").toLowerCase().includes(term)) {
        items.push({ kind: "Life Group", title: g.displayName || g.name, sub: `${g.season} · ${g.members} members${g.leader ? " · " + g.leader : ""}`, badge: "go", onClick: () => { closeGlobalSearch(); openLifeGroupDrawer(g, state); } });
        if (items.length >= 16) break;
      }
    }
    // Birthdays
    for (const b of (state.BD && state.BD.allBirthdays) || []) {
      if (b.name.toLowerCase().includes(term)) {
        items.push({ kind: "Birthday", title: b.name, sub: `Birthday: ${b.birthdate.slice(5)}${b.isCoreCommunity ? " · Core Community" : ""}`, badge: "blue", onClick: () => { closeGlobalSearch(); navigate("birthdays"); } });
        if (items.length >= 22) break;
      }
    }

    // Every search can also be asked as a question; it goes first when it reads like one
    const ask = { kind: "Ask", title: q.trim(), sub: "Get an answer from the dashboard", badge: "quiet", onClick: () => { closeGlobalSearch(); state.askQuestion = q.trim(); navigate("assistant"); } };
    if (/\?$|^(how|who|what|which|when|where|is|are|any|did|do|does)\s/.test(term)) items.unshift(ask);
    else items.push(ask);
    box.innerHTML = items.map((it, idx) => `
      <div class="lrow click" data-sr="${idx}">
        <div class="l-main">
          <div class="l-name">${esc(it.title)}</div>
          <div class="l-sub">${esc(it.sub)}</div>
        </div>
        ${stPill(it.badge, it.kind)}
      </div>
    `).join("");
    box.querySelectorAll("[data-sr]").forEach(el => {
      el.onclick = () => items[Number(el.getAttribute("data-sr"))].onClick();
    });
  };

  renderResults("");
  inp.oninput = () => renderResults(inp.value);
  inp.onkeydown = e => {
    const first = box.querySelector("[data-sr]");
    if (e.key === "Enter" && first) first.click();
  };
}

export function closeGlobalSearch() {
  const ov = $("search-overlay");
  if (ov) ov.style.display = "none";
}

import { esc, fmt, avatarHTML, sortServiceTimes, pcoCheckinsUrl, pcoLinkBtn, showToast } from "../utils.js";
import { sundayBars } from "../charts.js";
import { openVolunteerDrawer } from "../drawers.js";
import { api } from "../api.js";

const LAPSED_OPEN_CAP = 15;

// Follow-ups for Home and the Follow-ups page.
// New families and first-time volunteers stay listed for four in-person Sundays, so nobody drops off after a week.
export function buildCareQueue(state) {
  const D = state.D;
  if (!D) return [];
  const ftAssign = state.ftAssignments || {};
  const actions = state.followUpActions || {};
  const items = [];

  const atHome = new Set((D.sundays || []).filter(s => s.atHome).map(s => s.iso));
  const isos = D.recentWeeksISOs || [];
  const labels = D.recentWeeksLabels || [];
  const weeks = [];
  for (let i = isos.length - 1, inPerson = 0; i >= 0 && inPerson < 4; i--) {
    weeks.push(i);
    if (!atHome.has(isos[i])) inPerson++;
  }

  // 1. Confirmed first-time volunteers
  const seenFirst = new Set();
  for (const wi of weeks) {
    for (const f of (D.recentFirstTimers && D.recentFirstTimers[wi]) || []) {
      const id = f.pid || f.name;
      if (f.status !== "C" || seenFirst.has(id)) continue;
      seenFirst.add(id);
      const ftKey = id + "_" + isos[wi];
      const assigned = ftAssign[ftKey] || ftAssign[id + "_" + labels[wi]] || "";
      const itemKey = "ft:" + ftKey;
      items.push({
        key: itemKey,
        category: "first_timers",
        categoryLabel: "First time serving",
        name: f.name,
        pid: f.pid,
        why: assigned ? `Shadowing ${assigned}` : "Needs a team to shadow",
        leader: "Next Step Team",
        when: f.serviceTime ? `${labels[wi]}, ${f.serviceTime}` : labels[wi],
        badgeKind: assigned ? "go" : "wait",
        actionState: actions[itemKey] || (assigned ? { status: "done", actor: "Team assigned" } : null),
        meta: { ftKey, assigned },
      });
    }
  }

  // 2. New families with kids
  const seenFam = new Set();
  for (const wi of weeks) {
    for (const fam of (D.recentNewKidsFamilies && D.recentNewKidsFamilies[wi]) || []) {
      const id = fam.id || fam.name;
      if (seenFam.has(id)) continue;
      seenFam.add(id);
      const itemKey = "kid_fam:" + id + "_" + isos[wi];
      const kids = (fam.members || []).filter(m => m.child).map(m => m.name).join(", ");
      items.push({
        key: itemKey,
        category: "new_families",
        categoryLabel: "New family",
        name: fam.name,
        pid: fam.primaryPersonId,
        why: kids ? `Kids: ${kids}` : `${fam.memberCount} family members`,
        leader: "City Kids",
        when: `Week of ${labels[wi]}`,
        badgeKind: "go",
        actionState: actions[itemKey] || null,
      });
    }
  }

  // 3. Regular volunteers who stopped serving (3+ serves, quiet 30–120 days)
  for (const v of D.disengagingVolunteers || []) {
    const itemKey = "quiet_vol:" + (v.pid || v.name);
    items.push({
      key: itemKey,
      category: "going_quiet",
      categoryLabel: "Volunteer gone quiet",
      name: v.name,
      pid: v.pid,
      why: `Served ${v.totalServes} times, not since ${v.lastServeLabel}`,
      leader: v.primaryLeader || (v.teams && v.teams[0]) || "Ministry lead",
      when: (v.teams || []).slice(0, 2).join(", "),
      badgeKind: "wait",
      actionState: actions[itemKey] || null,
    });
  }

  // 4. Regular kids who stopped coming. Fifteen open at a time; finishing one brings up the next.
  let openLapsed = 0;
  for (const k of D.lapsedKids || []) {
    const itemKey = "lapsed_kid:" + (k.pid || k.name);
    const actionState = actions[itemKey] || null;
    if (!actionState && ++openLapsed > LAPSED_OPEN_CAP) continue;
    items.push({
      key: itemKey,
      category: "lapsed_kids",
      categoryLabel: "Child missing",
      name: k.name,
      pid: k.pid,
      why: `Missed ${k.weeksAbsent} Sundays, last here ${k.lastSeenLabel}`,
      leader: "City Kids",
      when: `Came ${k.priorVisits} times before that`,
      badgeKind: "danger",
      actionState,
    });
  }

  // 5. Birthdays this week for people who serve or are in a Life Group
  for (const b of ((state.BD && state.BD.thisWeek) || []).filter(x => x.isCoreCommunity)) {
    const itemKey = "bday:" + b.id + "_" + b.month + "-" + b.day;
    items.push({
      key: itemKey,
      category: "birthdays",
      categoryLabel: "Birthday",
      name: b.name,
      pid: b.id,
      why: b.daysUntil === 0 ? "Birthday today" : b.daysUntil === 1 ? "Birthday tomorrow" : `Birthday in ${b.daysUntil} days`,
      leader: "Staff",
      when: b.teams[0] || b.lifeGroups[0] || "",
      badgeKind: "blue",
      actionState: actions[itemKey] || null,
    });
  }

  return items;
}

export async function setFollowUp(state, key, status) {
  const before = state.followUpActions[key];
  if (status === "open") delete state.followUpActions[key];
  else state.followUpActions[key] = { status, updatedAt: Date.now() };
  if (!state.isDemo) {
    try {
      await api.saveFollowUp({ key, status, snoozeDays: 30 });
    } catch (e) {
      if (before) state.followUpActions[key] = before;
      else delete state.followUpActions[key];
      showToast("That didn't save. Try again.");
      return;
    }
  }
  showToast(status === "open" ? "Reopened" : status === "snoozed" ? "Snoozed for 30 days" : "Marked done");
}

// One from each kind first, so three rows cover three different needs
function pickThree(open) {
  const picked = [];
  for (const cat of ["new_families", "first_timers", "going_quiet", "lapsed_kids"]) {
    const hit = open.find(i => i.category === cat);
    if (hit && picked.length < 3) picked.push(hit);
  }
  for (const i of open) if (picked.length < 3 && !picked.includes(i)) picked.push(i);
  return picked;
}

function specialServicesInWeek(D, iso) {
  const start = new Date(iso + "T12:00:00").getTime();
  return (D.specialKidsServices || []).filter(s => {
    const days = Math.round((new Date(s.iso + "T12:00:00").getTime() - start) / 86400000);
    return days >= 0 && days < 7;
  });
}

const listRow = (title, sub, value) =>
  `<div class="k-row"><div>${esc(title)}<span>${sub}</span></div><b>${value}</b></div>`;

function restRows(D, sun, state) {
  const rows = [];
  const newFams = (sun.newKidsFamilies || []).length;
  const famText = `${fmt(newFams)} new ${newFams === 1 ? "family" : "families"}`;
  rows.push(sun.kids === null
    ? listRow("City Kids", `Room counts not entered · ${pcoLinkBtn(pcoCheckinsUrl("609801"), "Add in PCO ↗")}`, "—")
    : listRow("City Kids", sun.kidsComplete ? famText : `No room counts for ${esc(sun.completeness.missingKidsHeadcounts.join(", "))}`, fmt(sun.kids)));
  rows.push(listRow("Volunteers confirmed", `Whole week · ${fmt(sun.positionsUnconfirmed)} spots never answered`, fmt(sun.volunteersConfirmed)));
  rows.push(listRow("Decisions", sun.prevDecisions === null ? "" : `${fmt(sun.prevDecisions)} the Sunday before`, fmt(sun.decisions)));
  for (const s of specialServicesInWeek(D, sun.iso)) {
    const d = new Date(s.iso + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" });
    rows.push(listRow(`${s.name}, ${d}`, "Kids, from check-ins", fmt(s.total)));
  }
  const pr = state.prayerCount;
  if (pr && pr.count > 0 && sun.iso === D.latestInPersonSunday.iso) rows.push(listRow("Prayer cards", "This week", fmt(pr.count)));
  return rows.join("");
}

function heroHTML(D, sun) {
  if (sun.atHome) {
    const last = (D.sundays || []).find(s => s.iso === sun.prevISO);
    return `<div class="card pearl">
      <div class="lead">In the building</div>
      <div class="big">Nobody</div>
      <div class="lead">${esc(sun.label)} was an at-home service.${last ? ` The last Sunday in person was ${esc(last.label)}, with ${fmt(last.attendance)} people.` : ""}</div>
      ${last ? `<div class="svcs"><button class="btn-brand" data-go-sunday="${esc(last.iso)}">See ${esc(last.label)}</button></div>` : ""}
    </div>`;
  }
  const missing = (sun.completeness && sun.completeness.missingAdultServices) || [];
  const diff = sun.rollingAvgAttendance === null ? null : sun.attendance - sun.rollingAvgAttendance;
  const compare = missing.length
    ? `No headcount yet for ${esc(missing.join(", "))}`
    : diff === null ? ""
      : diff === 0 ? "Same as the last four Sundays averaged"
        : `${fmt(Math.abs(diff))} ${diff > 0 ? "more" : "fewer"} than the last four Sundays averaged`;
  const svc = sun.attendanceByService || {};
  return `<div class="card pearl">
    <div class="lead">In the building, kids included</div>
    <div class="big">${sun.attendance > 0 ? fmt(sun.attendance) : "—"}</div>
    <div class="lead">${compare}${missing.length ? ` ${pcoLinkBtn(pcoCheckinsUrl("607918"), "Add in PCO ↗")}` : ""}</div>
    <div class="svcs">${sortServiceTimes(Object.keys(svc)).map(t => `<div class="svc"><b>${fmt(svc[t])}</b><span>${esc(t)}</span></div>`).join("")}</div>
  </div>`;
}

export function renderPulseView(container, state, { navigate, refreshView, selectSunday }) {
  const D = state.D;
  const sun = D.selectedSunday || D.latestSunday;

  const open = buildCareQueue(state).filter(it => !it.actionState);
  const three = pickThree(open);
  const words = ["", "Start with this one", "Start with these two", "Start with these three"];
  const people = three.map(it => `<div class="f-row">
      ${avatarHTML(it.name)}
      <div class="f-main" data-care-key="${esc(it.key)}"><b>${esc(it.name)}</b><span>${esc(it.categoryLabel)} · ${esc(it.why)}</span></div>
      <button class="btn-brand" data-done="${esc(it.key)}">Done</button>
    </div>`).join("");

  const end = (D.sundays || []).findIndex(s => s.iso === sun.iso);
  const eight = (D.sundays || []).slice(Math.max(0, end - 7), end + 1);

  // An at-home Sunday has nothing else to count, so show the Sunday before it
  const last = D.latestInPersonSunday;
  const rest = !sun.atHome ? sun : last && last.iso === sun.prevISO ? last : null;
  const pending = D.pendingSunday && sun.iso === D.latestSunday.iso
    ? (D.sundays || []).find(s => s.iso === D.pendingSunday) : null;

  container.innerHTML = `
    ${pending ? `<div class="completeness-banner warn"><div>${esc(pending.label)} has no headcounts yet, so this is ${esc(sun.label)}.</div>${pcoLinkBtn(pcoCheckinsUrl("607918"), "Add in PCO ↗")}</div>` : ""}
    <div class="home-grid">
      ${heroHTML(D, sun)}
      <div class="card">
        <h2>People to follow up with</h2>
        <div class="s">${words[three.length] || "Everyone has been followed up with"}</div>
        ${people}
        <button class="link-btn" id="btn-open-inbox">${open.length > three.length ? `See all ${fmt(open.length)} →` : "Open follow-ups →"}</button>
      </div>
      <div class="card">
        <h2>Last eight Sundays</h2>
        <div class="s">Everyone in the building, kids included</div>
        ${sundayBars(eight.map(s => ({ label: s.label, value: s.attendance, note: s.atHome ? "At home" : "" })))}
      </div>
      <div class="card">
        <div class="card-top"><h2>The rest of ${sun.atHome && rest ? esc(rest.label) : "Sunday"}</h2>${rest ? `<a class="s" href="/report?date=${esc(rest.iso)}" target="_blank">Print report ↗</a>` : ""}</div>
        ${rest ? restRows(D, rest, state) : `<div class="s">Nobody was in person, so there is nothing else to count.</div>`}
      </div>
    </div>
  `;

  container.querySelector("#btn-open-inbox").onclick = () => navigate("inbox");
  const go = container.querySelector("[data-go-sunday]");
  if (go) go.onclick = () => selectSunday(go.getAttribute("data-go-sunday"));
  container.querySelectorAll("[data-done]").forEach(btn => {
    btn.onclick = async () => {
      btn.disabled = true;
      await setFollowUp(state, btn.getAttribute("data-done"), "done");
      refreshView();
    };
  });
  container.querySelectorAll("[data-care-key]").forEach(row => {
    row.onclick = () => {
      const it = three.find(x => x.key === row.getAttribute("data-care-key"));
      const vp = (D.volunteerProfiles || []).find(v => (it.pid && v.pid === it.pid) || v.name === it.name);
      if (vp) openVolunteerDrawer(vp, state);
      else navigate("inbox");
    };
  });
}

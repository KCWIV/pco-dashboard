import { esc, fmt, avatarHTML, stPill, pcoPersonUrl, pcoLinkBtn, showToast } from "../utils.js";
import { buildCareQueue, setFollowUp } from "./pulse.js";
import { openVolunteerDrawer, openLgPersonDrawer } from "../drawers.js";
import { api } from "../api.js";

let activeFilter = "all_open";

export function renderInboxView(container, state, { refreshView }) {
  const allItems = buildCareQueue(state);
  const openItems = allItems.filter(it => !it.actionState);
  const doneItems = allItems.filter(it => !!it.actionState);
  const shadowTeams = (state.D && state.D.config && state.D.config.shadowTeams) || [];

  const counts = {
    all_open: openItems.length,
    first_timers: openItems.filter(i => i.category === "first_timers").length,
    new_families: openItems.filter(i => i.category === "new_families").length,
    going_quiet: openItems.filter(i => i.category === "going_quiet").length,
    lapsed_kids: openItems.filter(i => i.category === "lapsed_kids").length,
    birthdays: openItems.filter(i => i.category === "birthdays").length,
    completed: doneItems.length,
  };

  const tabs = [
    ["all_open", "Everyone"],
    ["first_timers", "First time serving"],
    ["new_families", "New families"],
    ["going_quiet", "Volunteers gone quiet"],
    ["lapsed_kids", "Missing kids"],
    ["birthdays", "Birthdays"],
    ["completed", "Done"],
  ];

  const visible = activeFilter === "completed"
    ? doneItems
    : activeFilter === "all_open"
      ? openItems
      : openItems.filter(i => i.category === activeFilter);

  const rowsHtml = visible.map(it => {
    const isDone = !!it.actionState;
    const pcoUrl = pcoPersonUrl(it.pid);
    const ftSelect = it.category === "first_timers" && it.meta
      ? `<select class="input" style="padding:5px 10px;font-size:12px" data-ft-select="${esc(it.meta.ftKey)}" onclick="event.stopPropagation()">
          <option value="">Assign shadow team…</option>
          ${shadowTeams.map(t => `<option value="${esc(t)}"${it.meta.assigned === t ? " selected" : ""}>${esc(t)}</option>`).join("")}
        </select>`
      : "";

    const actionBtns = isDone
      ? `<span class="st go">${it.actionState.status === "snoozed" ? "Snoozed" : "Done"}</span>
         <button class="btn-ghost" data-act-key="${esc(it.key)}" data-act-status="open">Reopen</button>`
      : `<button class="btn-brand" style="padding:6px 13px;font-size:12px" data-act-key="${esc(it.key)}" data-act-status="done">Done</button>
         <button class="btn-ghost" data-act-key="${esc(it.key)}" data-act-status="snoozed">Snooze</button>`;

    return `<div class="lrow" style="flex-wrap:wrap">
      <div style="display:flex;align-items:center;gap:11px;flex:1;min-width:240px;cursor:pointer" data-person-name="${esc(it.name)}" data-person-id="${esc(it.pid || "")}" data-person-cat="${esc(it.category)}">
        ${avatarHTML(it.name, "sm")}
        <div class="l-main">
          <div class="l-name">${esc(it.name)} ${stPill(it.badgeKind, it.categoryLabel)}</div>
          <div class="l-sub">${[it.why, it.when, it.leader].filter(Boolean).map(esc).join(" · ")}</div>
        </div>
      </div>
      <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
        ${ftSelect}
        ${pcoLinkBtn(pcoUrl, "PCO ↗")}
        ${actionBtns}
      </div>
    </div>`;
  }).join("") || `<div class="l-sub" style="padding:28px 0;text-align:center">${activeFilter === "completed" ? "Nothing done or snoozed yet." : "Nobody here right now."}</div>`;

  container.innerHTML = `
    <div class="panel">
      <div class="panel-head">
        <div>
          <div class="ph-title">People to follow up with</div>
          <div class="ph-sub">New families and first-time volunteers stay here for four Sundays. Snooze hides someone for 30 days.</div>
        </div>
        <span class="st ${openItems.length ? "wait" : "go"}">${fmt(openItems.length)} open</span>
      </div>

      <div class="chips" style="margin-bottom:16px" id="inbox-tabs">
        ${tabs.map(([k, label]) => `<button class="chip${activeFilter === k ? " on" : ""}" data-filter="${k}">${esc(label)} <span style="opacity:.75">(${counts[k]})</span></button>`).join("")}
      </div>

      <div id="inbox-list">${rowsHtml}</div>
    </div>
  `;

  container.querySelectorAll("#inbox-tabs button").forEach(btn => {
    btn.onclick = () => { activeFilter = btn.getAttribute("data-filter"); refreshView(); };
  });

  container.querySelectorAll("[data-act-key]").forEach(btn => {
    btn.onclick = async e => {
      e.stopPropagation();
      const key = btn.getAttribute("data-act-key");
      const status = btn.getAttribute("data-act-status");
      await setFollowUp(state, key, status);
      refreshView();
    };
  });

  container.querySelectorAll("[data-ft-select]").forEach(sel => {
    sel.onchange = async () => {
      const key = sel.getAttribute("data-ft-select");
      const team = sel.value;
      state.ftAssignments[key] = team;
      if (!state.isDemo) {
        try { await api.saveFTAssignment(key, team); } catch (err) {}
      }
      showToast(team ? `Shadow team set to ${team}` : "Cleared shadow team");
      refreshView();
    };
  });

  container.querySelectorAll("[data-person-name]").forEach(el => {
    el.onclick = () => {
      const name = el.getAttribute("data-person-name");
      const pid = el.getAttribute("data-person-id");
      const cat = el.getAttribute("data-person-cat");
      if (cat === "lg_dnr" && pid) {
        openLgPersonDrawer(pid, name, state);
        return;
      }
      const vp = (state.D && state.D.volunteerProfiles || []).find(v => (pid && v.pid === pid) || v.name === name);
      if (vp) openVolunteerDrawer(vp, state);
    };
  });
}

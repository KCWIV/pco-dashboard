import {
  $, esc, initials, timeAgo, downloadCSV, showToast
} from "./utils.js";
import { api, buildDemoData } from "./api.js";
import { closeDrawer, openGlobalSearch, closeGlobalSearch } from "./drawers.js";
import { renderPulseView, buildCareQueue } from "./views/pulse.js";
import { renderInboxView } from "./views/inbox.js";
import { renderAttendanceView } from "./views/attendance.js";
import { renderCityKidsView } from "./views/citykids.js";
import { renderVolunteersView } from "./views/volunteers.js";
import { renderLifeGroupsView } from "./views/lifegroups.js";
import { renderBirthdaysView } from "./views/birthdays.js";
import { renderReportsView } from "./views/reports.js";
import { renderAssistantView } from "./views/assistant.js";
import { renderSettingsView } from "./views/settings.js";

const VALID_TABS = new Set(["pulse", "inbox", "attendance", "citykids", "volunteers", "lifegroups", "birthdays", "reports", "assistant", "settings"]);
const TAB_TITLES = {
  pulse: "Home",
  inbox: "Follow-ups",
  attendance: "Attendance",
  citykids: "City Kids",
  volunteers: "Volunteers",
  lifegroups: "Life Groups",
  birthdays: "Follow-ups",
  reports: "Reports and exports",
  assistant: "Ask a question",
  settings: "Settings",
};

const state = {
  D: null,
  LG: null,
  P: null,
  BD: null,
  prayerCount: null,
  ftAssignments: {},
  followUpActions: {},
  user: null,
  storeBackend: "sqlite",
  isDemo: false,
  activeTab: (() => {
    const h = (location.hash || "").replace(/^#/, "");
    if (h === "overview") return "pulse";
    if (h === "teams") return "volunteers";
    return VALID_TABS.has(h) ? h : "pulse";
  })(),
  trendWeeks: 8,         // 4 | 8 | 12 | 26 | 52
  trendMode: "weekly",   // weekly | monthly_avg
  selectedSundayISO: null,
  lgLoading: false,
  bdLoading: false,
};

let progressSource = null;
function startProgress() {
  if (progressSource) progressSource.close();
  progressSource = new EventSource("/progress");
  progressSource.onmessage = e => {
    try {
      const m = JSON.parse(e.data);
      $("progress-step").textContent = m.step || "";
      $("progress-bar-fill").style.width = (m.pct || 0) + "%";
      $("progress-pct").textContent = (m.pct || 0) + "%";
    } catch (err) {}
  };
}
function stopProgress() {
  if (progressSource) { progressSource.close(); progressSource = null; }
}

function setLoading(on) {
  $("loading").style.display = on ? "block" : "none";
  if (on) {
    $("progress-bar-fill").style.width = "0%";
    $("progress-pct").textContent = "0%";
    $("progress-step").textContent = "Connecting…";
  }
}

function showError(msg) {
  const el = $("error-banner");
  el.textContent = "Error: " + msg;
  el.style.display = "block";
}

function closeMobileSidebar() {
  $("sidebar").classList.remove("open");
  $("sidebar-backdrop").classList.remove("open");
}

// ── Topbar context controls (only show what actually controls the active tab!) ──
function renderTopbarControls() {
  const box = $("topbar-context-controls");
  const exportBtn = $("btn-export");
  if (!box) return;
  if (!state.D) { box.innerHTML = ""; return; }

  const showExport = ["attendance", "citykids", "volunteers", "lifegroups", "birthdays"].includes(state.activeTab);
  if (exportBtn) exportBtn.style.display = showExport ? "inline-flex" : "none";

  if (state.activeTab === "pulse") {
    const sundays = state.D.sundays || [];
    const curISO = (state.D.selectedSunday && state.D.selectedSunday.iso) || (state.D.latestSunday && state.D.latestSunday.iso);
    const curIdx = sundays.findIndex(s => s.iso === curISO);
    const options = sundays.slice().reverse().map(s =>
      `<option value="${esc(s.iso)}"${s.iso === curISO ? " selected" : ""}>${esc(s.label)}</option>`
    ).join("");
    box.innerHTML = `
      <div class="sunday-nav">
        <button type="button" id="btn-prev-sun" title="Previous Sunday" ${curIdx <= 0 ? "disabled" : ""}>‹</button>
        <select id="sel-sunday" aria-label="Sunday">${options}</select>
        <button type="button" id="btn-next-sun" title="Next Sunday" ${curIdx < 0 || curIdx >= sundays.length - 1 ? "disabled" : ""}>›</button>
      </div>
    `;
    const sel = $("sel-sunday");
    if (sel) sel.onchange = () => selectSunday(sel.value);
    const prev = $("btn-prev-sun");
    if (prev && curIdx > 0) prev.onclick = () => selectSunday(sundays[curIdx - 1].iso);
    const next = $("btn-next-sun");
    if (next && curIdx >= 0 && curIdx < sundays.length - 1) next.onclick = () => selectSunday(sundays[curIdx + 1].iso);
    return;
  }

  if (["attendance", "citykids", "volunteers"].includes(state.activeTab)) {
    const ranges = [
      { w: 4, mode: "weekly", label: "4 wk" },
      { w: 8, mode: "weekly", label: "8 wk" },
      { w: 12, mode: "weekly", label: "12 wk" },
      { w: 26, mode: "monthly_avg", label: "6 mo" },
      { w: 52, mode: "monthly_avg", label: "1 yr" },
    ];
    box.innerHTML = `<div class="seg" role="group" aria-label="Trend range">
      ${ranges.map(r => `<button data-rw="${r.w}" data-rm="${r.mode}" class="${state.trendWeeks === r.w ? "on" : ""}">${r.label}</button>`).join("")}
    </div>`;
    box.querySelectorAll("button").forEach(btn => {
      btn.onclick = () => setTrendRange(Number(btn.getAttribute("data-rw")), btn.getAttribute("data-rm"));
    });
    return;
  }

  box.innerHTML = "";
}

function updateChrome() {
  const D = state.D;
  const shown = D && (D.selectedSunday || D.latestSunday);
  $("page-title").textContent = state.activeTab === "pulse" && shown
    ? new Date(shown.iso + "T12:00:00").toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" })
    : TAB_TITLES[state.activeTab] || "Dashboard";
  $("demo-badge").style.display = state.isDemo ? "inline-block" : "none";
  $("btn-refresh").style.display = state.isDemo ? "none" : "inline-flex";

  const navTab = state.activeTab === "birthdays" ? "inbox" : state.activeTab;
  document.querySelectorAll(".nav-item").forEach(el => {
    el.classList.toggle("active", el.getAttribute("data-tab") === navTab);
  });

  if (state.user) {
    $("me-name").textContent = state.user.name || "City Church";
    $("me-role").textContent = state.user.role || "Staff";
    $("me-avatar").textContent = initials(state.user.name || "CC");
  }

  if (D) {
    $("btn-refresh").textContent = `Synced ${timeAgo(D.fetchedAt)}`;

    const openCareCount = buildCareQueue(state).filter(it => !it.actionState).length;
    const inboxBadge = $("nc-inbox");
    if (inboxBadge) {
      inboxBadge.style.display = openCareCount > 0 ? "inline-block" : "none";
      inboxBadge.textContent = String(openCareCount);
    }
  }

  renderTopbarControls();
}

// Follow-ups holds two pages, People and Birthdays, under one switch
function followUpsBody(el) {
  if (!el.querySelector("#fu-body")) {
    el.innerHTML = `<div class="seg" id="fu-switch" style="margin-bottom:14px">
      <button data-fu="inbox">People</button><button data-fu="birthdays">Birthdays</button>
    </div><div id="fu-body"></div>`;
    el.querySelectorAll("[data-fu]").forEach(b => { b.onclick = () => navigate(b.getAttribute("data-fu")); });
  }
  el.querySelectorAll("[data-fu]").forEach(b => b.classList.toggle("on", b.getAttribute("data-fu") === state.activeTab));
  return el.querySelector("#fu-body");
}

function renderActiveView() {
  const el = $("content");
  if (!el || !state.D) return;
  updateChrome();

  const helpers = {
    navigate,
    selectSunday,
    refreshView: renderActiveView,
    reloadLifeGroups: () => loadLifeGroups(true),
    forceFullRefresh: () => refreshAllData(true),
    reloadDataOnly: () => loadMainData(false),
  };

  switch (state.activeTab) {
    case "pulse": renderPulseView(el, state, helpers); break;
    case "inbox": renderInboxView(followUpsBody(el), state, helpers); break;
    case "attendance": renderAttendanceView(el, state, helpers); break;
    case "citykids": renderCityKidsView(el, state, helpers); break;
    case "volunteers": renderVolunteersView(el, state, helpers); break;
    case "lifegroups": renderLifeGroupsView(el, state, helpers); break;
    case "birthdays": renderBirthdaysView(followUpsBody(el), state, helpers); break;
    case "reports": renderReportsView(el, state, helpers); break;
    case "assistant": renderAssistantView(el, state, helpers); break;
    case "settings": renderSettingsView(el, state, helpers); break;
    default: renderPulseView(el, state, helpers);
  }
}

function navigate(tab) {
  if (!VALID_TABS.has(tab)) return;
  state.activeTab = tab;
  closeMobileSidebar();
  try { if (location.hash.replace(/^#/, "") !== tab) history.replaceState(null, "", "#" + tab); } catch (e) {}
  if (tab === "lifegroups" && !state.isDemo && !state.LG) loadLifeGroups(false);
  if (tab === "birthdays" && !state.isDemo && !state.BD) loadBirthdays(false);
  if (tab === "attendance" && !state.isDemo && !state.P) loadPeople(false);
  renderActiveView();
}

async function selectSunday(iso) {
  state.selectedSundayISO = iso;
  if (state.isDemo) {
    const s = state.D.sundays.find(x => x.iso === iso);
    if (s) showToast("Viewing " + s.fullLabel);
    renderActiveView();
    return;
  }
  await loadMainData(false);
}

async function setTrendRange(weeks, mode) {
  state.trendWeeks = weeks;
  state.trendMode = mode;
  if (state.isDemo) { renderActiveView(); return; }
  await loadMainData(false);
}

async function loadMainData(forceRefresh = false) {
  if (forceRefresh) { setLoading(true); startProgress(); }
  try {
    state.D = await api.getData({
      weeks: state.trendWeeks,
      mode: state.trendMode,
      sunday: state.selectedSundayISO,
      refresh: forceRefresh,
    });
    $("error-banner").style.display = "none";
    renderActiveView();
  } catch (e) {
    showError(e.message);
  } finally {
    if (forceRefresh) { setLoading(false); stopProgress(); }
  }
}

async function loadLifeGroups(force = false) {
  if (state.lgLoading) return;
  state.lgLoading = true;
  if (state.activeTab === "lifegroups") renderActiveView();
  try { state.LG = await api.getLifeGroups(force); }
  catch (e) { state.LG = { error: e.message }; }
  finally { state.lgLoading = false; }
  updateChrome();
  if (["lifegroups", "inbox", "pulse"].includes(state.activeTab)) renderActiveView();
}

async function loadPeople(force = false) {
  try {
    state.P = await api.getPeople(force);
    if (["attendance", "lifegroups"].includes(state.activeTab)) renderActiveView();
  } catch (e) {}
}

async function loadBirthdays(force = false) {
  if (state.bdLoading) return;
  state.bdLoading = true;
  if (state.activeTab === "birthdays") renderActiveView();
  try { state.BD = await api.getBirthdays(force); }
  catch (e) { state.BD = { error: e.message }; }
  finally { state.bdLoading = false; }
  updateChrome();
  if (["birthdays", "inbox", "pulse"].includes(state.activeTab)) renderActiveView();
}

async function loadSecondaryData() {
  if (state.isDemo) return;
  const [ft, fu, pr] = await Promise.allSettled([
    api.getFTAssignments(),
    api.getFollowUps(),
    api.getPrayerCount(),
  ]);
  if (ft.status === "fulfilled") state.ftAssignments = ft.value || {};
  if (fu.status === "fulfilled") state.followUpActions = fu.value || {};
  if (pr.status === "fulfilled") state.prayerCount = pr.value;
  renderActiveView();

  // Warm People, Life Groups, and Birthdays quietly in background so Connection Rate & Care Inbox stay live
  Promise.allSettled([loadPeople(false), loadLifeGroups(false)]).then(() => loadBirthdays(false));
}

async function refreshAllData(force = true) {
  if (state.isDemo) return;
  await loadMainData(force);
  showToast("Synced with Planning Center");
  if (state.activeTab === "lifegroups") await loadLifeGroups(true);
  if (state.activeTab === "birthdays") await loadBirthdays(true);
  if (state.activeTab === "attendance") await loadPeople(true);
}

const periodNote = (D, i) => D.atHome[i] ? "At-home service" : D.kidsMissing[i] ? "Kids room counts missing" : "";

// Context-aware Export CSV (exports the data of the tab you're actually viewing!)
function handleContextExport() {
  const D = state.D;
  if (!D) return;
  if (state.activeTab === "lifegroups" && state.LG && state.LG.groups) {
    downloadCSV("life-groups.csv", [
      ["Name", "Season", "Members", "Leader", "Schedule", "Demographic"],
      ...state.LG.groups.map(g => [g.displayName || g.name, g.season, g.members, g.leader || "", g.schedule || "", g.demographic || ""]),
    ]);
    return;
  }
  if (state.activeTab === "birthdays" && state.BD && state.BD.allBirthdays) {
    downloadCSV("birthdays.csv", [
      ["Name", "Birthdate", "Core Community", "Volunteer", "Life Group"],
      ...state.BD.allBirthdays.map(b => [b.name, b.birthdate, b.isCoreCommunity ? "Yes" : "No", b.isVolunteer ? "Yes" : "No", b.inLifeGroup ? "Yes" : "No"]),
    ]);
    return;
  }
  if (state.activeTab === "volunteers") {
    downloadCSV("serve-teams-health.csv", [
      ["Team", "Category", "Leaders", "Health", "Members", "Fill Rate %"],
      ...(D.teamsSummary || []).map(t => [t.name, t.category, (t.leaders || []).map(l => l.name).join("; "), t.health, t.members, t.fillRate]),
    ]);
    return;
  }
  if (state.activeTab === "citykids") {
    downloadCSV("city-kids-weekly.csv", [
      ["Period", "Kids (Room Counts)", "New Kids Families", "Notes"],
      ...D.labels.map((l, i) => [l, D.kidsAttendance[i], D.newKidsFamiliesCount[i], periodNote(D, i)]),
    ]);
    return;
  }
  downloadCSV(`city-church-${state.trendWeeks}wk.csv`, [
    ["Period", "Total In Building", "City Kids (Room Counts)", "Decisions", "Confirmed Volunteers", "Fill Rate %", "Notes"],
    ...D.labels.map((l, i) => [
      l, D.attendance[i], D.kidsAttendance[i],
      D.decisions[i], D.uniqueVolunteers[i],
      Math.round(((D.confirmed[i] || 0) / Math.max(1, (D.confirmed[i] || 0) + (D.unconfirmed[i] || 0))) * 100),
      periodNote(D, i),
    ]),
  ]);
}

// ── Event Wiring ─────────────────────────────────────────────────────────────
document.querySelectorAll("[data-tab]").forEach(btn => {
  btn.onclick = () => navigate(btn.getAttribute("data-tab"));
});
$("btn-open-search").onclick = () => openGlobalSearch(state, navigate);
$("btn-close-search").onclick = closeGlobalSearch;
$("search-overlay").onclick = e => { if (e.target === $("search-overlay")) closeGlobalSearch(); };
$("drawer-overlay").onclick = e => { if (e.target === $("drawer-overlay")) closeDrawer(); };
$("btn-export").onclick = handleContextExport;
$("btn-refresh").onclick = () => refreshAllData(true);
$("menu-toggle").onclick = () => {
  $("sidebar").classList.toggle("open");
  $("sidebar-backdrop").classList.toggle("open");
};
$("sidebar-backdrop").onclick = closeMobileSidebar;

$("btn-load-demo").onclick = () => {
  state.D = buildDemoData();
  state.isDemo = true;
  state.prayerCount = { count: 9, totalConnectCards: 24 };
  $("modal-overlay").style.display = "none";
  renderActiveView();
};

$("btn-connect-pco").onclick = async () => {
  const appId = $("input-app-id").value.trim();
  const secret = $("input-secret").value.trim();
  if (!appId || !secret) return;
  $("modal-error").style.display = "none";
  setLoading(true);
  startProgress();
  try {
    await api.connectPCO(appId, secret);
    $("modal-overlay").style.display = "none";
    state.isDemo = false;
    await loadMainData(false);
    await loadSecondaryData();
  } catch (e) {
    $("modal-error").textContent = "⚠ " + e.message;
    $("modal-error").style.display = "block";
  } finally {
    setLoading(false);
    stopProgress();
  }
};

document.addEventListener("keydown", e => {
  if ((e.metaKey || e.ctrlKey) && String(e.key).toLowerCase() === "k") {
    e.preventDefault();
    openGlobalSearch(state, navigate);
  }
  if (e.key === "Escape") {
    closeGlobalSearch();
    closeDrawer();
    closeMobileSidebar();
  }
});

window.addEventListener("hashchange", () => {
  const h = (location.hash || "").replace(/^#/, "");
  if (VALID_TABS.has(h) && h !== state.activeTab) navigate(h);
});

// ── Boot ─────────────────────────────────────────────────────────────────────
(async function boot() {
  try {
    const status = await api.getStatus();
    state.user = status.user || null;
    state.storeBackend = status.storeBackend || "sqlite";
    if (status.authenticated) {
      if (!status.cacheWarm) { setLoading(true); startProgress(); }
      try {
        await loadMainData(false);
        await loadSecondaryData();
      } finally {
        setLoading(false);
        stopProgress();
      }
    } else {
      $("modal-overlay").style.display = "flex";
    }
  } catch (e) {
    $("modal-overlay").style.display = "flex";
  }
})();

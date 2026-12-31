const {
  CONCURRENCY,
  CANONICAL_WEEKS,
  PRAYER_FORMS,
  PRAYER_FORM_IDS,
  normalizeTeamName,
  getTeamCategory,
  expectedServicesForDate,
} = require("./config");
const {
  parseLocalDate,
  formatLocalISO,
  formatLocalMonth,
  getLocalHourMinute,
  formatServiceTimeLabel,
  buildWeeklyBuckets,
  bucketIndexFor,
  sortServiceTimes,
  daysUntilBirthday,
  turningAgeForBirthday,
  daysAgoLocalISO,
  diffCalendarDays,
} = require("./dates");
const { countsForSunday, hasInPersonCounts, previousInPerson, latestSundayIndex } = require("./counts");
const { pcoFetch, pcoPaginate, pLimit, resetApiCallCount, getApiCallCount } = require("./pco");

// ── Shared helpers ───────────────────────────────────────────────────────────

function deduplicateHeadcounts(hcList) {
  const byKey = {};
  for (const hc of hcList) {
    const rels = hc.relationships || {};
    const etId = rels.event_time && rels.event_time.data && rels.event_time.data.id;
    const atId = rels.attendance_type && rels.attendance_type.data && rels.attendance_type.data.id;
    const key = (etId || "noET") + "_" + (atId || hc.id);
    const created = new Date((hc.attributes || {}).created_at || 0).getTime();
    if (!byKey[key] || created > byKey[key].created) {
      byKey[key] = { hc, created };
    }
  }
  return Object.values(byKey).map(v => v.hc);
}

// Turn individual check-ins into a per-room headcount (each child counted once)
function roomHeadcountFromCheckins(checkIns, included, roomMap = {}) {
  const locationNames = {};
  for (const inc of included || []) {
    if (inc.type === "Location") locationNames[inc.id] = (inc.attributes && inc.attributes.name) || "";
  }
  const seen = new Set();
  const rooms = {};
  let total = 0;
  for (const ci of checkIns || []) {
    const rels = ci.relationships || {};
    const childKey = (rels.person && rels.person.data && rels.person.data.id) || "checkin_" + ci.id;
    if (seen.has(childKey)) continue;
    seen.add(childKey);
    const loc = rels.locations && rels.locations.data && rels.locations.data[0];
    const locName = (loc && locationNames[loc.id]) || "No room";
    const room = roomMap[locName] || locName;
    rooms[room] = (rooms[room] || 0) + 1;
    total++;
  }
  return { rooms, total };
}

// Compute team health score (0-100) using the leadership-documented weights:
// 40% coverage (fill rate), 25% trend, 20% member engagement, 15% new members
function computeTeamHealth({ coverage, uniqueByWeek, memberDetails }) {
  const coverageScore = Math.min(100, Math.max(0, coverage || 0));
  const series = uniqueByWeek || [];
  const half = Math.floor(series.length / 2);
  const earlyHalf = series.slice(0, half);
  const recentHalf = series.slice(half);
  const earlyAvg = earlyHalf.length ? earlyHalf.reduce((s, v) => s + v, 0) / earlyHalf.length : 0;
  const recentAvg = recentHalf.length ? recentHalf.reduce((s, v) => s + v, 0) / recentHalf.length : 0;
  const trendScore = earlyAvg > 0 ? Math.min(100, Math.round((recentAvg / earlyAvg) * 70 + 30)) : 50;

  const details = memberDetails || [];
  const engSum = details.reduce((s, m) => s + (m.teamRate || 0), 0);
  const engScore = details.length ? Math.round(engSum / details.length) : 0;

  const newCount = details.filter(m => m.isNew).length;
  const newScore = details.length ? Math.min(100, Math.round((newCount / details.length) * 200 + 20)) : 20;

  return Math.max(0, Math.min(100, Math.round(coverageScore * 0.4 + trendScore * 0.25 + engScore * 0.2 + newScore * 0.15)));
}

// ── Life Groups season & demographic detection ───────────────────────────────
const SEASON_NAMES = ["Winter", "Spring", "Summer", "Fall"];
const MONTH_NAMES = [
  "january", "february", "march", "april", "may", "june",
  "july", "august", "september", "october", "november", "december",
];
const MONTH_TOKEN =
  "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const monthRangeRe = new RegExp("\\b" + MONTH_TOKEN + "\\.?\\s*[\\-–]+\\s*" + MONTH_TOKEN + "\\b", "i");

function monthIndexFromToken(tok) {
  return MONTH_NAMES.findIndex(m => m.startsWith(tok.toLowerCase().slice(0, 3))) + 1;
}

function seasonOf(year, startMonth) {
  if (startMonth >= 11) return { sy: year + 1, si: 0 };
  if (startMonth === 1) return { sy: year, si: 0 };
  return { sy: year, si: Math.floor((startMonth - 2) / 3) + 1 };
}

function detectLifeGroupSeason(group) {
  const text = (group.name || "") + " | " + (group.schedule || "");
  const created = group.createdAt ? group.createdAt.split("-").map(Number) : null;
  const cy = created ? created[0] : null;
  const cm = created ? created[1] : null;
  const cd = created ? created[2] : null;

  let startMonth = null;
  const rm = text.match(monthRangeRe);
  if (rm) startMonth = monthIndexFromToken(rm[1]);
  if (!startMonth) {
    for (let i = 0; i < 12; i++) {
      if (new RegExp("\\b" + MONTH_NAMES[i] + "\\b", "i").test(text)) {
        startMonth = i + 1;
        break;
      }
    }
  }

  let startYear = cy;
  if (!startMonth) {
    if (!cm) return null;
    if (cm >= 11) {
      startMonth = 1;
      startYear = cy + 1;
    } else if (cd <= 10) {
      startMonth = cm;
    } else {
      startMonth = cm + 1;
    }
  } else if (cm && startMonth < cm - 3) {
    startYear = cy + 1;
  }
  if (!startYear) return null;

  const { sy, si } = seasonOf(startYear, startMonth);
  const startLabel = MONTH_NAMES[startMonth - 1].charAt(0).toUpperCase() + MONTH_NAMES[startMonth - 1].slice(1, 3);
  const startYearMonth = startYear + "-" + String(startMonth).padStart(2, "0");
  return {
    year: sy,
    startYear,
    startMonth,
    startYearMonth,
    startLabel,
    label: SEASON_NAMES[si] + " " + sy,
    key: sy * 4 + si,
  };
}

function detectLifeGroupDemographic(name, tags = []) {
  const tagStr = (tags || []).join(" ").toLowerCase();
  const n = (name || "").toLowerCase();
  const combined = tagStr + " " + n;
  if (/\bwomen\b|women's|ladies|momco|moms\b|mom's|city chicks/.test(combined)) return "Women";
  if (/\bmen\b|\bmen's\b|\(men\)|\bguys?\b|brotherhood/.test(combined)) return "Men";
  if (/married|couples|marriage/.test(combined)) return "Couples";
  if (/young adult|\bya\b|college|20s|twenties/.test(combined)) return "Young Adults";
  if (/co-ed|coed/.test(combined)) return "Co-Ed";
  return "Co-Ed / Open";
}

function detectLifeGroupDay(schedule) {
  const s = schedule || "";
  const full = s.match(/Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday/i);
  if (full) return full[0].charAt(0).toUpperCase() + full[0].slice(1).toLowerCase();
  const abbrMap = { sun: "Sunday", mon: "Monday", tue: "Tuesday", tues: "Tuesday", wed: "Wednesday", thu: "Thursday", thur: "Thursday", thurs: "Thursday", fri: "Friday", sat: "Saturday" };
  const abbr = s.match(/\b(sun|mon|tues?|wed|thurs?|fri|sat)\.?\b/i);
  if (abbr) return abbrMap[abbr[1].toLowerCase()] || "Unscheduled";
  return "Unscheduled";
}

// ── 1. Canonical 52-Week Sync (Fetch Once, Slice Many) ──────────────────────
async function buildCanonicalData(cfg, broadcast = () => {}) {
  resetApiCallCount();
  const buildStart = Date.now();
  const tz = cfg.timezone || "America/Chicago";
  const weeks = CANONICAL_WEEKS;
  const { buckets, labels, isos } = buildWeeklyBuckets(weeks, new Date(), tz);
  const N = buckets.length;
  const sinceISO = daysAgoLocalISO(weeks * 7 + 7, new Date(), tz);
  const sinceDate = parseLocalDate(sinceISO);
  const todayISO = formatLocalISO(new Date(), tz);

  const attendance = new Array(N).fill(0);
  const attendanceByService = {};
  const scheduled = new Array(N).fill(0);
  const confirmed = new Array(N).fill(0);
  const declined = new Array(N).fill(0);
  const blocked = new Array(N).fill(0);
  const unconfirmed = new Array(N).fill(0);
  const firstTimers = new Array(N).fill(0);
  const firstTimerNames = Array.from({ length: N }, () => []);

  // weeklyPeople[wi][personKey] = { pid, name, teams:Set, confirmedTeams:Set, positions:Set, serviceTimes:Set, activeServiceTimes:Set, appearances, confirmedAppearances, schedules[] }
  const weeklyPeople = Array.from({ length: N }, () => ({}));

  // ── 1a. Service types ────────────────────────────────────────────────────
  broadcast({ step: "Fetching service types…", pct: 3 });
  const stRes = await pcoFetch("/services/v2/service_types?per_page=25");
  const serviceTypes = (stRes.body && stRes.body.data) || [];
  broadcast({ step: "Found " + serviceTypes.length + " service types", pct: 6 });

  // ── 1b. Teams (flat concurrency — leaders fetched later only for active teams!) ──
  const teamNameMap = {};   // teamId -> normalized team name
  const teamIdByName = {};  // normalized team name -> teamId
  const teamLeadersByName = {}; // normalized team name -> [{ id, name }]
  const teamServiceTypeByName = {};
  const teamMetaList = []; // { stId, teamId, name }

  broadcast({ step: "Fetching teams…", pct: 9 });
  await pLimit(
    serviceTypes.slice(0, 12).map(st => async () => {
      const { data: teamList } = await pcoPaginate("/services/v2/service_types/" + st.id + "/teams?per_page=100", { maxPages: 5 });
      for (const t of teamList) {
        const name = normalizeTeamName((t.attributes || {}).name || "Unassigned Team", cfg);
        teamNameMap[t.id] = name;
        if (!teamIdByName[name]) teamIdByName[name] = t.id;
        if (!teamServiceTypeByName[name]) teamServiceTypeByName[name] = st.id;
        teamMetaList.push({ stId: st.id, teamId: t.id, name });
      }
    }),
    4
  );

  // ── 1c. Plans (past 52 weeks across all service types) ───────────────────
  broadcast({ step: "Fetching 52 weeks of plans…", pct: 16 });
  const planResults = await pLimit(
    serviceTypes.slice(0, 12).map(st => async () => {
      const { data: plans } = await pcoPaginate(
        "/services/v2/service_types/" + st.id + "/plans?after=" + sinceISO + "&per_page=100&order=-sort_date",
        { maxItems: 220, maxPages: 4 }
      );
      return { st, plans };
    }),
    CONCURRENCY
  );

  const allPlanPairs = [];
  for (const res of planResults) {
    if (!res) continue;
    for (const plan of res.plans) {
      const rawSort = (plan.attributes || {}).sort_date || (plan.attributes || {}).created_at;
      const planDate = parseLocalDate(rawSort);
      const wi = bucketIndexFor(planDate, buckets);
      if (wi === -1) continue;
      allPlanPairs.push({ st: res.st, plan, wi, planDate });
    }
  }

  broadcast({ step: "Found " + allPlanPairs.length + " Sunday plans — fetching schedules…", pct: 22 });

  // ── 1d. Plan times (exclude rehearsals & evening 6PM+) ───────────────────
  const planTimeMap = {};
  await pLimit(
    allPlanPairs.map(({ st, plan }) => async () => {
      const ptRes = await pcoFetch("/services/v2/service_types/" + st.id + "/plans/" + plan.id + "/plan_times?per_page=100");
      if (ptRes.status !== 200) return;
      for (const pt of (ptRes.body && ptRes.body.data) || []) {
        if (!pt.id || planTimeMap[pt.id]) continue;
        const pta = pt.attributes || {};
        if (pta.time_type === "rehearsal" || pta.time_type === "other") continue;
        if (pta.starts_at) {
          const { hour } = getLocalHourMinute(pta.starts_at, tz);
          if (hour >= 18 || hour < 5) continue;
        }
        const tName = pta.name || (pta.starts_at ? formatServiceTimeLabel(pta.starts_at, tz) : "");
        if (tName) planTimeMap[pt.id] = tName;
      }
    }),
    CONCURRENCY
  );

  // ── 1e. Team members per plan ────────────────────────────────────────────
  let donePlans = 0;
  await pLimit(
    allPlanPairs.map(({ st, plan, wi, planDate }) => async () => {
      const { data: members, included } = await pcoPaginate(
        "/services/v2/service_types/" + st.id + "/plans/" + plan.id + "/team_members?per_page=100&include=times",
        { maxPages: 10 }
      );
      for (const inc of included) {
        if ((inc.type === "PlanTime" || inc.type === "plan_time") && inc.id && !planTimeMap[inc.id]) {
          const pta = inc.attributes || {};
          if (pta.time_type === "rehearsal" || pta.time_type === "other") continue;
          if (pta.starts_at) {
            const { hour } = getLocalHourMinute(pta.starts_at, tz);
            if (hour >= 18 || hour < 5) continue;
          }
          const tName = pta.name || (pta.starts_at ? formatServiceTimeLabel(pta.starts_at, tz) : "");
          if (tName) planTimeMap[inc.id] = tName;
        }
      }

      const stName = (st.attributes && st.attributes.name) || "";
      const planDateISO = formatLocalISO(planDate, tz);
      const planDateStr = planDate.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: tz });

      for (const m of members) {
        const ma = m.attributes || {};
        const s = (ma.status || "U").toUpperCase();
        const pid = (m.relationships && m.relationships.person && m.relationships.person.data && m.relationships.person.data.id) || null;
        const name = (ma.name || ma.full_name || "Unknown").trim();

        const teamRelId = m.relationships && m.relationships.team && m.relationships.team.data && m.relationships.team.data.id;
        const rawTeam = (teamRelId && teamNameMap[teamRelId]) || ma.team_name || "Unassigned Team";
        const team = normalizeTeamName(rawTeam, cfg);
        const pos = (ma.team_position_name || ma.position_name || "").trim();

        let individualTimes = [];
        const stRel = m.relationships && m.relationships.service_times && m.relationships.service_times.data;
        if (Array.isArray(stRel) && stRel.length > 0) {
          individualTimes = stRel.map(t => planTimeMap[t.id] || "").filter(Boolean);
        }
        if (individualTimes.length === 0) {
          const timesRel = m.relationships && m.relationships.times && m.relationships.times.data;
          if (Array.isArray(timesRel) && timesRel.length > 0) {
            individualTimes = timesRel.map(t => planTimeMap[t.id] || "").filter(Boolean);
          }
        }
        if (individualTimes.length === 0) {
          const attrTime = ma.service_time_name || ma.time_preference_name || "";
          if (attrTime) individualTimes = [attrTime];
        }
        const svcTime = individualTimes.join(", ");

        scheduled[wi]++;
        if (s === "C") confirmed[wi]++;
        else if (s === "D") declined[wi]++;
        else if (s === "B") blocked[wi]++;
        else unconfirmed[wi]++;

        if (team === "Next Step Team" && pos === "First Serve Volunteer") {
          if (s === "C") firstTimers[wi]++;
          firstTimerNames[wi].push({
            name,
            pid: pid || null,
            status: s,
            serviceTime: svcTime || "",
            dateISO: planDateISO,
            sundayISO: isos[wi],
          });
        }

        const pKey = pid || name;
        if (!weeklyPeople[wi][pKey]) {
          weeklyPeople[wi][pKey] = {
            pid,
            name,
            teams: new Set(),
            confirmedTeams: new Set(),
            positions: new Set(),
            serviceTimes: new Set(),
            activeServiceTimes: new Set(),
            appearances: 0,
            confirmedAppearances: 0,
            schedules: [],
          };
        }
        const p = weeklyPeople[wi][pKey];
        p.appearances++;
        p.teams.add(team);
        if (s === "C") {
          p.confirmedAppearances++;
          p.confirmedTeams.add(team);
        }
        p.positions.add(team + "|" + pos);
        for (const t of individualTimes) {
          p.serviceTimes.add(t);
          if (s !== "D" && s !== "B") p.activeServiceTimes.add(t);
        }
        p.schedules.push({
          date: planDateStr,
          dateISO: planDateISO,
          serviceType: stName,
          team,
          position: pos,
          serviceTime: svcTime,
          status: s,
        });
      }

      donePlans++;
      if (donePlans % 10 === 0 || donePlans === allPlanPairs.length) {
        broadcast({
          step: "Volunteer schedules: " + donePlans + "/" + allPlanPairs.length + " plans",
          pct: Math.round(22 + (donePlans / Math.max(1, allPlanPairs.length)) * 42),
        });
      }
    }),
    CONCURRENCY
  );

  // ── 1e2. Fetch team leaders ONLY for teams that actually appeared on plans (flat concurrency) ──
  const activeTeamNames = new Set();
  for (let wi = 0; wi < N; wi++) {
    for (const p of Object.values(weeklyPeople[wi])) {
      for (const tn of p.teams) activeTeamNames.add(tn);
    }
  }
  const activeTeamMeta = teamMetaList.filter(tm => activeTeamNames.has(tm.name));
  broadcast({ step: "Fetching leaders for " + activeTeamMeta.length + " active teams…", pct: 65 });
  await pLimit(
    activeTeamMeta.map(tm => async () => {
      const res = await pcoFetch("/services/v2/service_types/" + tm.stId + "/teams/" + tm.teamId + "/team_leaders?include=person&per_page=25");
      if (res.status !== 200) return;
      const personMap = {};
      for (const inc of (res.body && res.body.included) || []) {
        if (inc.type === "Person") {
          const pa = inc.attributes || {};
          personMap[inc.id] = ((pa.first_name || "") + " " + (pa.last_name || "")).trim() || pa.full_name || "";
        }
      }
      const leaders = [];
      for (const tl of (res.body && res.body.data) || []) {
        const pid = tl.relationships && tl.relationships.person && tl.relationships.person.data && tl.relationships.person.data.id;
        const lName = (pid && personMap[pid]) || (tl.attributes && tl.attributes.name) || "";
        if (lName) leaders.push({ id: pid || null, name: lName });
      }
      if (leaders.length) {
        if (!teamLeadersByName[tm.name]) teamLeadersByName[tm.name] = [];
        for (const l of leaders) {
          if (!teamLeadersByName[tm.name].some(x => x.name === l.name)) teamLeadersByName[tm.name].push(l);
        }
      }
    }),
    4
  );

  // ── 1f. Volunteer aggregates (confirmed-only unique counts, multi-service, profiles) ──
  const uniqueVolunteers = weeklyPeople.map(wm =>
    Object.values(wm).filter(p => p.confirmedAppearances > 0).length
  );
  const uniqueScheduledVolunteers = weeklyPeople.map(wm => Object.keys(wm).length);

  // Multi-service volunteers per Sunday (only non-declined/non-blocked slots at 2+ distinct times)
  const weeklyMultiServers = weeklyPeople.map(weekMap => {
    const result = [];
    for (const [pKey, data] of Object.entries(weekMap)) {
      if (data.activeServiceTimes.size >= 2) {
        const activeSchedules = data.schedules.filter(s => s.status !== "D" && s.status !== "B");
        result.push({
          pid: data.pid || (/^\d+$/.test(pKey) ? pKey : null),
          name: data.name,
          appearances: activeSchedules.length,
          confirmedAppearances: data.confirmedAppearances,
          teamCount: data.teams.size,
          positionCount: data.positions.size,
          serviceTimeCount: data.activeServiceTimes.size,
          teams: Array.from(data.teams),
          serviceTimes: sortServiceTimes(Array.from(data.activeServiceTimes)),
          schedules: data.schedules,
        });
      }
    }
    return result.sort((a, b) => b.serviceTimeCount - a.serviceTimeCount || b.appearances - a.appearances);
  });

  // Burnout Watch: volunteers serving 2+ services on 2+ Sundays in the last 4 weeks
  const burnoutCounts = {};
  const recent4Start = Math.max(0, N - 4);
  for (let wi = recent4Start; wi < N; wi++) {
    for (const ms of weeklyMultiServers[wi]) {
      const k = ms.pid || ms.name;
      if (!burnoutCounts[k]) {
        burnoutCounts[k] = { pid: ms.pid, name: ms.name, weeksMulti: 0, teams: new Set(), dates: [] };
      }
      burnoutCounts[k].weeksMulti++;
      ms.teams.forEach(t => burnoutCounts[k].teams.add(t));
      burnoutCounts[k].dates.push(labels[wi]);
    }
  }
  const burnoutWatch = Object.values(burnoutCounts)
    .filter(b => b.weeksMulti >= 2)
    .map(b => ({ pid: b.pid, name: b.name, weeksMulti: b.weeksMulti, teams: Array.from(b.teams), dates: b.dates }))
    .sort((a, b) => b.weeksMulti - a.weeksMulti || a.name.localeCompare(b.name));

  // Cross-week volunteer profiles (full 52-week history)
  const volunteerProfileMap = {};
  for (let wi = 0; wi < N; wi++) {
    for (const [pKey, data] of Object.entries(weeklyPeople[wi])) {
      if (!volunteerProfileMap[pKey]) {
        volunteerProfileMap[pKey] = {
          name: data.name,
          pid: data.pid || (/^\d+$/.test(pKey) ? pKey : null),
          confirmedByWeek: new Array(N).fill(0),
          scheduledByWeek: new Array(N).fill(0),
          declinedByWeek: new Array(N).fill(0),
          unconfirmedByWeek: new Array(N).fill(0),
          teams: new Set(),
          positions: new Set(),
          lastServeDateISO: null,
          firstServeDateISO: null,
        };
      }
      const profile = volunteerProfileMap[pKey];
      for (const s of data.schedules) {
        profile.scheduledByWeek[wi]++;
        if (s.status === "C") {
          profile.confirmedByWeek[wi]++;
          if (s.dateISO) {
            if (!profile.lastServeDateISO || s.dateISO > profile.lastServeDateISO) profile.lastServeDateISO = s.dateISO;
            if (!profile.firstServeDateISO || s.dateISO < profile.firstServeDateISO) profile.firstServeDateISO = s.dateISO;
          }
        } else if (s.status === "D") {
          profile.declinedByWeek[wi]++;
        } else if (s.status !== "B") {
          profile.unconfirmedByWeek[wi]++;
        }
        if (s.team) profile.teams.add(s.team);
        if (s.position) profile.positions.add(s.position);
      }
    }
  }

  // Enrich first-timers with retention (did they serve again on any team in a later week?)
  for (let wi = 0; wi < N; wi++) {
    for (const ft of firstTimerNames[wi]) {
      const pKey = ft.pid || ft.name;
      const prof = volunteerProfileMap[pKey];
      let returnedCount = 0;
      const returnedTeams = new Set();
      if (prof) {
        for (let w2 = wi + 1; w2 < N; w2++) {
          if (prof.confirmedByWeek[w2] > 0) {
            returnedCount += prof.confirmedByWeek[w2];
            const wd = weeklyPeople[w2][pKey];
            if (wd) wd.confirmedTeams.forEach(t => returnedTeams.add(t));
          }
        }
      }
      ft.returnedCount = returnedCount;
      ft.returnedTeams = Array.from(returnedTeams);
    }
  }

  const volunteerProfiles = Object.values(volunteerProfileMap)
    .map(p => {
      let lastServeWi = -1;
      p.confirmedByWeek.forEach((v, i) => { if (v > 0) lastServeWi = i; });
      const teamsArr = Array.from(p.teams);
      const primaryLeader = teamsArr.length && teamLeadersByName[teamsArr[0]] && teamLeadersByName[teamsArr[0]][0]
        ? teamLeadersByName[teamsArr[0]][0].name
        : null;
      return {
        name: p.name,
        pid: p.pid,
        confirmedByWeek: p.confirmedByWeek,
        scheduledByWeek: p.scheduledByWeek,
        declinedByWeek: p.declinedByWeek,
        unconfirmedByWeek: p.unconfirmedByWeek,
        teams: teamsArr,
        primaryLeader,
        positions: Array.from(p.positions),
        totalConfirmed: p.confirmedByWeek.reduce((s, v) => s + v, 0),
        totalScheduled: p.scheduledByWeek.reduce((s, v) => s + v, 0),
        lastServeWi,
        lastServeDate: p.lastServeDateISO || null,
        firstServeDate: p.firstServeDateISO || null,
      };
    })
    .filter(v => v.totalScheduled > 0)
    .sort((a, b) => b.totalConfirmed - a.totalConfirmed);

  // Per-team weekly aggregates (ALL service types, never dropping "Other" teams!)
  const weeklyTeamTotals = {};
  const teamMembersByWeek = {};
  const teamFirstSeen = {}; // teamName -> { pKey: dateISO }
  const teamByServiceTimeCountByWeek = Array.from({ length: N }, () => ({}));

  for (let wi = 0; wi < N; wi++) {
    const teamSetsForSvc = {};
    for (const [pKey, data] of Object.entries(weeklyPeople[wi])) {
      for (const s of data.schedules) {
        const tn = s.team || "Unassigned Team";
        if (!weeklyTeamTotals[tn]) {
          weeklyTeamTotals[tn] = {
            scheduledByWeek: new Array(N).fill(0),
            confirmedByWeek: new Array(N).fill(0),
            declinedByWeek: new Array(N).fill(0),
            blockedByWeek: new Array(N).fill(0),
            unconfirmedByWeek: new Array(N).fill(0),
          };
          teamMembersByWeek[tn] = Array.from({ length: N }, () => new Set());
          teamFirstSeen[tn] = {};
        }
        weeklyTeamTotals[tn].scheduledByWeek[wi]++;
        if (s.status === "C") weeklyTeamTotals[tn].confirmedByWeek[wi]++;
        else if (s.status === "D") weeklyTeamTotals[tn].declinedByWeek[wi]++;
        else if (s.status === "B") weeklyTeamTotals[tn].blockedByWeek[wi]++;
        else weeklyTeamTotals[tn].unconfirmedByWeek[wi]++;

        teamMembersByWeek[tn][wi].add(pKey);
        if (!teamFirstSeen[tn][pKey] || isos[wi] < teamFirstSeen[tn][pKey]) {
          teamFirstSeen[tn][pKey] = isos[wi];
        }

        if (s.status === "C" && s.serviceTime) {
          const times = s.serviceTime.split(", ").filter(Boolean);
          for (const t of times) {
            if (!teamSetsForSvc[tn]) teamSetsForSvc[tn] = {};
            if (!teamSetsForSvc[tn][t]) teamSetsForSvc[tn][t] = new Set();
            teamSetsForSvc[tn][t].add(pKey);
          }
        }
      }
    }
    for (const [tn, tMap] of Object.entries(teamSetsForSvc)) {
      teamByServiceTimeCountByWeek[wi][tn] = {};
      for (const [t, set] of Object.entries(tMap)) {
        teamByServiceTimeCountByWeek[wi][tn][t] = set.size;
      }
    }
  }

  // Per-team member details (full 52-week lookback for accurate "new" detection)
  const cutoff30ISO = daysAgoLocalISO(30, new Date(), tz);
  const teamMemberDetails = {};
  for (const [tn, firstMap] of Object.entries(teamFirstSeen)) {
    teamMemberDetails[tn] = [];
    for (const [pKey, firstISO] of Object.entries(firstMap)) {
      const prof = volunteerProfileMap[pKey];
      if (!prof) continue;
      let teamConfirmed = 0, teamScheduled = 0, teamDeclined = 0, lastTeamServeWi = -1;
      for (let wi = 0; wi < N; wi++) {
        if (!teamMembersByWeek[tn][wi].has(pKey)) continue;
        const wd = weeklyPeople[wi][pKey];
        if (!wd) continue;
        for (const s of wd.schedules) {
          if (s.team === tn) {
            teamScheduled++;
            if (s.status === "C") { teamConfirmed++; lastTeamServeWi = wi; }
            else if (s.status === "D") teamDeclined++;
          }
        }
      }
      const activeAsked = Math.max(0, teamScheduled - teamDeclined);
      const teamRate = activeAsked > 0 ? Math.round((teamConfirmed / activeAsked) * 100) : 0;
      const otherTeams = Array.from(prof.teams).filter(t => t !== tn);
      teamMemberDetails[tn].push({
        pid: prof.pid,
        name: prof.name,
        firstSeenISO: firstISO,
        isNew: firstISO >= cutoff30ISO,
        isInactive: lastTeamServeWi >= 0 && lastTeamServeWi < N - 4 && teamConfirmed >= 2,
        teamConfirmed,
        teamScheduled,
        teamDeclined,
        teamRate,
        lastTeamServeWi,
        lastTeamServeISO: lastTeamServeWi >= 0 ? isos[lastTeamServeWi] : null,
        otherTeams,
        isMultiTeam: otherTeams.length > 0,
      });
    }
    teamMemberDetails[tn].sort((a, b) => b.teamConfirmed - a.teamConfirmed);
  }

  const teamsWeekly = Object.entries(weeklyTeamTotals)
    .map(([name, d]) => ({
      id: teamIdByName[name] || null,
      serviceTypeId: teamServiceTypeByName[name] || null,
      name,
      category: getTeamCategory(name, cfg),
      leaders: teamLeadersByName[name] || [],
      scheduledByWeek: d.scheduledByWeek,
      confirmedByWeek: d.confirmedByWeek,
      declinedByWeek: d.declinedByWeek,
      blockedByWeek: d.blockedByWeek,
      unconfirmedByWeek: d.unconfirmedByWeek,
      // Fill rate = confirmed / (confirmed + unconfirmed), so early declines don't penalize a covered team
      fillRateByWeek: d.scheduledByWeek.map((_, i) => {
        const active = d.confirmedByWeek[i] + d.unconfirmedByWeek[i];
        return active > 0 ? Math.round((d.confirmedByWeek[i] / active) * 100) : (d.scheduledByWeek[i] > 0 ? 0 : 100);
      }),
      coverageByWeek: d.scheduledByWeek.map((s, i) => (s > 0 ? Math.round((d.confirmedByWeek[i] / s) * 100) : 0)),
      uniqueMembersByWeek: (teamMembersByWeek[name] || []).map(s => s.size),
    }))
    .filter(t => t.scheduledByWeek.some(s => s > 0))
    .sort((a, b) => b.scheduledByWeek.reduce((s, v) => s + v, 0) - a.scheduledByWeek.reduce((s, v) => s + v, 0));

  // ── 2. Sunday Attendance, Decisions & City Kids Headcounts ───────────────
  broadcast({ step: "Fetching Sunday attendance & decisions…", pct: 68 });
  const SUNDAY_EVENT_ID = cfg.events.sundayAttendance;
  const KIDS_EVENT_ID = cfg.events.cityKids;
  const DECISIONS_EVENT_ID = cfg.events.decisions;
  const DECISIONS_AT_ID = cfg.decisionsAttendanceType;
  const kidsATNames = cfg.kidsRoomNames || {};
  const volunteerRoomSet = new Set(cfg.kidsVolunteerRooms || ["KUEST Team"]);

  const etCacheSideload = {};
  const atNameLookup = {};
  function extractIncluded(included) {
    if (!Array.isArray(included)) return;
    for (const inc of included) {
      if (inc.type === "EventTime" && inc.id && !etCacheSideload[inc.id]) {
        const starts = inc.attributes && inc.attributes.starts_at;
        etCacheSideload[inc.id] = starts ? parseLocalDate(starts) : null;
      }
      if (inc.type === "AttendanceType" && inc.id && !atNameLookup[inc.id]) {
        atNameLookup[inc.id] = (inc.attributes && inc.attributes.name) || ("AT " + inc.id);
      }
    }
  }

  function resolveHeadcountInfo(hc) {
    const hcAttrs = hc.attributes || {};
    const etId = hc.relationships && hc.relationships.event_time && hc.relationships.event_time.data && hc.relationships.event_time.data.id;
    const serviceDate = etId && etCacheSideload[etId] ? etCacheSideload[etId] : null;
    const date = serviceDate || parseLocalDate(hcAttrs.updated_at || hcAttrs.created_at);
    let timeLabel = null, hour = null;
    if (serviceDate) {
      const hm = getLocalHourMinute(serviceDate, tz);
      hour = hm.hour;
      timeLabel = formatServiceTimeLabel(serviceDate, tz);
    }
    return { date, timeLabel, hour, etId };
  }

  // Fetch main Sunday attendance, City Kids, and Decisions headcounts in parallel
  const decisions = new Array(N).fill(0);
  const decisionsBreakdown = {}; // AT name -> array[N]
  const kidsAttendance = new Array(N).fill(0); // child rooms ONLY (KUEST excluded)
  const kidsRoomBreakdown = {};          // svcTime -> { roomName -> array[N] } (kids only)
  const kidsVolunteerRoomBreakdown = {}; // svcTime -> { roomName -> array[N] } (KUEST Team etc.)
  const kidsEventTimesByWeek = {};       // "wi_etId" -> { etId, wi, timeLabel, hasHeadcount }

  async function fetchEventHeadcounts(evId) {
    const { data, included } = await pcoPaginate(
      "/check-ins/v2/events/" + evId + "/headcounts?include=event_time,attendance_type&per_page=100&order=-updated_at",
      {
        maxItems: 2500,
        maxPages: 30,
        onPage: (_, inc) => extractIncluded(inc),
        stopWhen: page => {
          if (!page.length) return true;
          const oldest = page[page.length - 1].attributes || {};
          const oldestDate = new Date(oldest.updated_at || oldest.created_at || 0);
          return oldestDate < sinceDate;
        },
      }
    );
    extractIncluded(included);
    return deduplicateHeadcounts(data);
  }

  const [sundayHCs, kidsHCs, decisionHCs] = await Promise.all([
    fetchEventHeadcounts(SUNDAY_EVENT_ID).catch(() => []),
    fetchEventHeadcounts(KIDS_EVENT_ID).catch(() => []),
    fetchEventHeadcounts(DECISIONS_EVENT_ID).catch(() => []),
  ]);

  for (const hc of sundayHCs) {
    const { date, timeLabel, hour } = resolveHeadcountInfo(hc);
    if (hour !== null && hour >= 18) continue;
    const wi = bucketIndexFor(date, buckets);
    if (wi < 0) continue;
    const count = Number((hc.attributes || {}).total || (hc.attributes || {}).count || 0);
    attendance[wi] += count;
    const key = timeLabel || "Unknown";
    if (!attendanceByService[key]) attendanceByService[key] = new Array(N).fill(0);
    attendanceByService[key][wi] += count;
  }

  for (const hc of decisionHCs) {
    const { date, hour } = resolveHeadcountInfo(hc);
    if (hour !== null && hour >= 18) continue;
    const wi = bucketIndexFor(date, buckets);
    if (wi < 0) continue;
    const val = Number((hc.attributes || {}).total || (hc.attributes || {}).count || 0);
    const atId = hc.relationships && hc.relationships.attendance_type && hc.relationships.attendance_type.data && hc.relationships.attendance_type.data.id;
    const atName = (atId && atNameLookup[atId]) || (atId === DECISIONS_AT_ID ? "Decisions" : "Other");
    if (!decisionsBreakdown[atName]) decisionsBreakdown[atName] = new Array(N).fill(0);
    decisionsBreakdown[atName][wi] += val;
    if (atId === DECISIONS_AT_ID) decisions[wi] += val;
  }

  for (const hc of kidsHCs) {
    const { date, timeLabel, hour, etId } = resolveHeadcountInfo(hc);
    if (hour !== null && hour >= 18) continue;
    const wi = bucketIndexFor(date, buckets);
    if (wi < 0) continue;
    const val = Number((hc.attributes || {}).total || (hc.attributes || {}).count || 0);
    const atId = hc.relationships && hc.relationships.attendance_type && hc.relationships.attendance_type.data && hc.relationships.attendance_type.data.id;
    const roomName = (atId && (kidsATNames[atId] || atNameLookup[atId])) || ("Room " + (atId || "?"));
    const isVolRoom = volunteerRoomSet.has(roomName);

    if (timeLabel) {
      const target = isVolRoom ? kidsVolunteerRoomBreakdown : kidsRoomBreakdown;
      if (!target[timeLabel]) target[timeLabel] = {};
      if (!target[timeLabel][roomName]) target[timeLabel][roomName] = new Array(N).fill(0);
      target[timeLabel][roomName][wi] += val;
    }
    if (!isVolRoom) {
      kidsAttendance[wi] += val;
    }
    if (etId && !kidsEventTimesByWeek[wi + "_" + etId]) {
      kidsEventTimesByWeek[wi + "_" + etId] = { etId, wi, timeLabel: timeLabel || "Unknown", hasHeadcount: true };
    }
  }

  // ── 3. City Kids Event Periods Fallback + Individual Check-Ins ───────────
  broadcast({ step: "Fetching City Kids check-ins & room coverage…", pct: 76 });
  const kidsCheckinCounts = new Array(N).fill(0);
  const kidsCheckinByService = {};
  const weeklyKids = Array.from({ length: N }, () => ({}));
  const missingKidsHeadcountsByWeek = Array.from({ length: N }, () => []);

  try {
    const coverKey = (wi, tl) => wi + "|" + tl;
    const covered = new Set(Object.values(kidsEventTimesByWeek).map(e => coverKey(e.wi, e.timeLabel)));

    const { included: epIncl } = await pcoPaginate(
      "/check-ins/v2/events/" + KIDS_EVENT_ID + "/event_periods?per_page=25&order=-starts_at&include=event_times",
      {
        maxPages: 12,
        stopWhen: page => {
          if (!page.length) return true;
          const oldest = parseLocalDate((page[page.length - 1].attributes || {}).starts_at || 0);
          return oldest < sinceDate;
        },
      }
    );

    for (const inc of epIncl) {
      if (inc.type !== "EventTime") continue;
      const starts = (inc.attributes || {}).starts_at;
      if (!starts) continue;
      const etDate = parseLocalDate(starts);
      const wi = bucketIndexFor(etDate, buckets);
      if (wi < 0) continue;
      const { hour } = getLocalHourMinute(etDate, tz);
      if (hour >= 18) continue;
      const timeLabel = formatServiceTimeLabel(etDate, tz);
      if (covered.has(coverKey(wi, timeLabel))) continue;
      const key = wi + "_" + inc.id;
      if (kidsEventTimesByWeek[key]) continue;
      kidsEventTimesByWeek[key] = { etId: inc.id, wi, timeLabel, hasHeadcount: false };
      covered.add(coverKey(wi, timeLabel));
    }

    const etEntries = Object.values(kidsEventTimesByWeek);
    await pLimit(
      etEntries.map(entry => async () => {
        const { etId, wi, timeLabel, hasHeadcount } = entry;
        const { data: ciData, included: ciIncl } = await pcoPaginate(
          "/check-ins/v2/event_times/" + etId + "/check_ins?include=person&per_page=100",
          { maxPages: 15 }
        );
        const personLookup = {};
        for (const inc of ciIncl) {
          if (inc.type === "Person" && inc.id) {
            const pa = inc.attributes || {};
            personLookup[inc.id] = ((pa.first_name || "") + " " + (pa.last_name || "")).trim();
          }
        }
        const totalCount = ciData.length;
        if (!hasHeadcount && totalCount > 0) {
          if (!missingKidsHeadcountsByWeek[wi].includes(timeLabel)) {
            missingKidsHeadcountsByWeek[wi].push(timeLabel);
          }
        }
        for (const ci of ciData) {
          const personId = ci.relationships && ci.relationships.person && ci.relationships.person.data && ci.relationships.person.data.id;
          if (!personId) continue;
          const personName = personLookup[personId] || ("Child " + personId);
          if (!weeklyKids[wi][personId]) {
            weeklyKids[wi][personId] = { pid: personId, name: personName, services: new Set() };
          }
          weeklyKids[wi][personId].services.add(timeLabel);
        }
        kidsCheckinCounts[wi] += totalCount;
        if (!kidsCheckinByService[timeLabel]) kidsCheckinByService[timeLabel] = new Array(N).fill(0);
        kidsCheckinByService[timeLabel][wi] += totalCount;
      }),
      CONCURRENCY
    );
  } catch (e) {
    console.log("⚠ Kids check-in fetch error:", e.message);
  }

  // Special kids services (e.g. the Dec 23 Christmas service): check-ins used as headcounts
  const specialKidsServices = [];
  for (const svc of cfg.specialKidsServices || []) {
    try {
      const { data, included } = await pcoPaginate(
        "/check-ins/v2/event_times/" + svc.eventTimeId + "/check_ins?include=person,locations&per_page=100",
        { maxPages: 15 }
      );
      const { rooms, total } = roomHeadcountFromCheckins(data, included, svc.rooms);
      if (total > 0) specialKidsServices.push({ iso: svc.iso, name: svc.name, time: svc.time, rooms, total });
    } catch (e) {
      console.log("⚠ Special kids service fetch error (" + svc.name + "):", e.message);
    }
  }

  const weeklyMultiServiceKids = weeklyKids.map(weekMap =>
    Object.values(weekMap)
      .filter(k => k.services.size >= 2)
      .map(k => ({ pid: k.pid, name: k.name, serviceCount: k.services.size, services: sortServiceTimes(Array.from(k.services)) }))
      .sort((a, b) => b.serviceCount - a.serviceCount || a.name.localeCompare(b.name))
  );
  const uniqueKids = weeklyKids.map(wm => Object.keys(wm).length);

  // Lapsed City Kids (came 2+ times in the earlier 12 Sundays, 0 times in the last 4).
  // Only Sundays when kids checked in count, so at-home Sundays are never an absence.
  const kidsWeeks = weeklyKids.map((_, wi) => wi).filter(wi => Object.keys(weeklyKids[wi]).length > 0).slice(-16);
  const kidHistory = {};
  kidsWeeks.forEach((wi, pos) => {
    for (const [pid, k] of Object.entries(weeklyKids[wi])) {
      if (!kidHistory[pid]) kidHistory[pid] = { pid, name: k.name, priorWeeks: 0, recentWeeks: 0, lastWi: -1, lastPos: -1 };
      if (pos < kidsWeeks.length - 4) kidHistory[pid].priorWeeks++;
      else kidHistory[pid].recentWeeks++;
      kidHistory[pid].lastWi = wi;
      kidHistory[pid].lastPos = pos;
    }
  });
  const lapsedKids = Object.values(kidHistory)
    .filter(k => k.priorWeeks >= 2 && k.recentWeeks === 0 && k.lastWi >= 0)
    .map(k => ({
      pid: k.pid,
      name: k.name,
      priorVisits: k.priorWeeks,
      lastSeenLabel: labels[k.lastWi],
      lastSeenISO: isos[k.lastWi],
      weeksAbsent: (kidsWeeks.length - 1) - k.lastPos,
    }))
    .sort((a, b) => b.priorVisits - a.priorVisits || a.weeksAbsent - b.weeksAbsent)
    .slice(0, 100);

  // ── 4. New Families — Properly Split into Kids Families vs Adult Households ──
  broadcast({ step: "Fetching new households & families…", pct: 90 });
  const newKidsFamiliesByWeek = Array.from({ length: N }, () => []);
  const newKidsFamiliesCount = new Array(N).fill(0);
  const newAdultHouseholdsByWeek = Array.from({ length: N }, () => []);
  const newAdultHouseholdsCount = new Array(N).fill(0);

  try {
    let hhUrl = "/people/v2/households?order=-created_at&per_page=100&include=people";
    let hhDone = false;
    let hhPages = 0;
    while (hhUrl && !hhDone && hhPages < 40) {
      const hhRes = await pcoFetch(hhUrl);
      if (hhRes.status !== 200) break;
      hhPages++;
      const included = (hhRes.body && hhRes.body.included) || [];
      const personById = {};
      for (const inc of included) {
        if (inc.type === "Person") personById[inc.id] = inc.attributes || {};
      }
      for (const hh of (hhRes.body && hhRes.body.data) || []) {
        const createdAt = new Date(hh.attributes.created_at);
        if (createdAt < buckets[0].start) { hhDone = true; break; }
        const wi = bucketIndexFor(createdAt, buckets);
        if (wi < 0) continue;
        const memberIds = ((hh.relationships && hh.relationships.people && hh.relationships.people.data) || []).map(p => p.id);
        const members = memberIds.map(mid => {
          const p = personById[mid];
          if (!p) return null;
          return {
            id: mid,
            name: ((p.first_name || "") + " " + (p.last_name || "")).trim(),
            child: !!p.child,
          };
        }).filter(Boolean);
        const hasChild = members.some(m => m.child);
        const entry = {
          id: hh.id,
          name: hh.attributes.name || hh.attributes.primary_contact_name || "New Household",
          memberCount: hh.attributes.member_count || members.length,
          createdAt: hh.attributes.created_at,
          createdISO: formatLocalISO(createdAt, tz),
          primaryContact: hh.attributes.primary_contact_name || null,
          primaryPersonId: (members.find(m => !m.child) || members[0] || {}).id || null,
          hasChild,
          members,
        };
        if (hasChild) {
          newKidsFamiliesByWeek[wi].push(entry);
          newKidsFamiliesCount[wi]++;
        } else {
          newAdultHouseholdsByWeek[wi].push(entry);
          newAdultHouseholdsCount[wi]++;
        }
      }
      if (hhDone) break;
      const next = hhRes.body && hhRes.body.links && hhRes.body.links.next;
      hhUrl = next || null;
    }
  } catch (e) {
    console.log("⚠ New families fetch error:", e.message);
  }

  // ── 5. Data Completeness per Sunday ──────────────────────────────────────
  const completenessByWeek = isos.map((iso, wi) => {
    const activeSet = expectedServicesForDate(iso, cfg);
    const missingAdultServices = [];
    for (const st of activeSet) {
      const val = (attendanceByService[st] || [])[wi] || 0;
      if (val <= 0) missingAdultServices.push(st);
    }
    const activeSetLookup = new Set(activeSet);
    const missingKidsHeadcounts = sortServiceTimes(
      (missingKidsHeadcountsByWeek[wi] || []).filter(st => activeSetLookup.has(st))
    );
    const enteredAdultCount = activeSet.length - missingAdultServices.length;
    const totalKidsFromRooms = Object.keys(kidsRoomBreakdown).reduce((s, st) => {
      const rooms = kidsRoomBreakdown[st] || {};
      return s + Object.values(rooms).reduce((rs, arr) => rs + (arr[wi] || 0), 0);
    }, 0);
    const usedKidsBadgeFallback = totalKidsFromRooms === 0 && kidsCheckinCounts[wi] > 0;
    const status =
      enteredAdultCount === 0 && kidsCheckinCounts[wi] === 0
        ? "missing"
        : (missingAdultServices.length > 0 || missingKidsHeadcounts.length > 0 || usedKidsBadgeFallback)
          ? "partial"
          : "complete";

    return {
      iso,
      expectedServices: activeSet,
      enteredAdultCount,
      missingAdultServices,
      missingKidsHeadcounts,
      usedKidsBadgeFallback,
      unansweredVolunteers: unconfirmed[wi] || 0,
      status,
    };
  });

  // ── 6. At-Risk & Disengaging Volunteers (ALWAYS weekly/calendar accurate!) ──
  // Focus strictly on ACTUAL REGULARS (3+ confirmed serves) who went quiet in the
  // last 30–120 days and have no active scheduling in the last 3 weeks — avoids
  // alarm fatigue from one-off volunteers from 10 months ago.
  const recentWks = 3;
  const historyWks = 10;
  const atRiskVolunteers = N >= 6
    ? volunteerProfiles
      .filter(v => {
        const recentSlice = v.scheduledByWeek.slice(N - recentWks);
        const recentDeclined = v.declinedByWeek.slice(N - recentWks);
        const recentNonDeclined = recentSlice.reduce((s, sch, i) => s + Math.max(0, sch - recentDeclined[i]), 0);
        const histStart = Math.max(0, N - recentWks - historyWks);
        const priorServes = v.confirmedByWeek.slice(histStart, N - recentWks).reduce((s, x) => s + x, 0);
        return recentNonDeclined === 0 && priorServes >= 3;
      })
      .map(v => {
        const histStart = Math.max(0, N - recentWks - historyWks);
        const priorServes = v.confirmedByWeek.slice(histStart, N - recentWks).reduce((s, x) => s + x, 0);
        return {
          pid: v.pid,
          name: v.name,
          teams: v.teams,
          primaryLeader: v.primaryLeader,
          lastServeWi: v.lastServeWi,
          lastServeISO: v.lastServeDate,
          lastServeLabel: v.lastServeWi >= 0 ? labels[v.lastServeWi] : null,
          priorServes,
          weeksMissing: v.lastServeWi >= 0 ? (N - 1 - v.lastServeWi) : recentWks,
        };
      })
    : [];

  const disengagingVolunteers = volunteerProfiles
    .filter(v => {
      if (v.totalConfirmed < 3 || !v.lastServeDate) return false;
      if (v.lastServeDate >= cutoff30ISO) return false;
      const daysAgo = diffCalendarDays(v.lastServeDate, todayISO) || 0;
      if (daysAgo > 120) return false;
      // Exclude someone already scheduled (confirmed or pending) in the last 3 weeks
      const recentSlice = v.scheduledByWeek.slice(Math.max(0, N - recentWks));
      const recentDeclined = v.declinedByWeek.slice(Math.max(0, N - recentWks));
      const recentNonDeclined = recentSlice.reduce((s, sch, i) => s + Math.max(0, sch - recentDeclined[i]), 0);
      return recentNonDeclined === 0;
    })
    .map(v => {
      const daysAgo = diffCalendarDays(v.lastServeDate, todayISO) || 30;
      const dObj = parseLocalDate(v.lastServeDate);
      return {
        pid: v.pid,
        name: v.name,
        teams: v.teams,
        primaryLeader: v.primaryLeader,
        lastServeDate: v.lastServeDate,
        lastServeLabel: dObj.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: tz }),
        daysAgo,
        totalServes: v.totalConfirmed,
      };
    })
    .sort((a, b) => a.daysAgo - b.daysAgo);

  const elapsed = ((Date.now() - buildStart) / 1000).toFixed(1);
  console.log("✅ Canonical 52-week sync completed in " + elapsed + "s with " + getApiCallCount() + " API calls");
  broadcast({ step: "Synced! (" + elapsed + "s, " + getApiCallCount() + " API calls)", pct: 100 });

  return {
    version: 2,
    fetchedAt: new Date().toISOString(),
    syncSeconds: Number(elapsed),
    apiCalls: getApiCallCount(),
    weeks: N,
    labels,
    isos,
    fullLabels: buckets.map(b => b.fullLabel),
    attendance,
    attendanceByService,
    decisions,
    decisionsBreakdown,
    kidsAttendance,
    kidsCheckinCounts,
    kidsCheckinByService,
    kidsRoomBreakdown,
    kidsVolunteerRoomBreakdown,
    specialKidsServices,
    uniqueKids,
    weeklyMultiServiceKids,
    lapsedKids,
    scheduled,
    confirmed,
    declined,
    blocked,
    unconfirmed,
    uniqueVolunteers,
    uniqueScheduledVolunteers,
    firstTimers,
    firstTimerNames,
    weeklyMultiServers,
    burnoutWatch,
    volunteerProfiles,
    atRiskVolunteers,
    disengagingVolunteers,
    teamsWeekly,
    teamMemberDetails,
    teamLeadersByName,
    teamByServiceTimeCountByWeek,
    newKidsFamiliesByWeek,
    newKidsFamiliesCount,
    newAdultHouseholdsByWeek,
    newAdultHouseholdsCount,
    completenessByWeek,
  };
}

// Room headcounts (kids rooms only) summed per service time: { "10:00 AM": [per week] }
function kidsCountByServiceSeries(canonical) {
  const out = {};
  for (const [st, rooms] of Object.entries(canonical.kidsRoomBreakdown || {})) {
    out[st] = canonical.isos.map((_, i) => Object.values(rooms).reduce((s, arr) => s + (arr[i] || 0), 0));
  }
  return out;
}

function pickCounts(canonical, idx, cfg) {
  const c = countsForSunday(canonical, idx, cfg);
  return { kids: c.kids, kidsComplete: c.kidsComplete, adults: c.adults, atHome: c.atHome };
}

// ── Slice Canonical 52-Week Data into ANY Range or Single Sunday (<10ms!) ───
function sliceCanonicalData(canonical, opts = {}, cfg = {}) {
  const N = canonical.labels.length;
  const reqWeeks = Math.max(1, Math.min(N, parseInt(opts.weeks, 10) || 8));
  const useMonthlyAvg = opts.mode === "monthly_avg" || (opts.mode !== "weekly" && reqWeeks >= 13);

  // Latest Sunday with counts, or an at-home Sunday (shown as nobody in person)
  const defaultSundayIdx = latestSundayIndex(canonical, cfg);
  const inPersonIdx = latestSundayIndex(canonical, cfg, { inPersonOnly: true });

  // Optional explicit Sunday selection by ISO date
  let selectedSundayIdx = defaultSundayIdx;
  if (opts.sundayISO) {
    const idx = canonical.isos.indexOf(opts.sundayISO);
    if (idx >= 0) selectedSundayIdx = idx;
  }

  // A newer Sunday that has happened but has no counts yet
  const pendingSunday = canonical.isos.slice(defaultSundayIdx + 1).pop() || null;

  // Helper to extract a single Sunday snapshot (NEVER distorted by monthly mode!)
  function buildSundaySnapshot(idx) {
    // Compare with the last Sundays people attended in person, so at-home Sundays never skew it
    const prevIdx = previousInPerson(canonical, idx);
    const rollIndices = [];
    for (let k = prevIdx; k >= 0 && rollIndices.length < 4; k = previousInPerson(canonical, k)) rollIndices.push(k);
    const avg = vals => vals.length ? Math.round(vals.reduce((s, v) => s + v, 0) / vals.length) : null;

    const counts = countsForSunday(canonical, idx, cfg);
    const prevCounts = prevIdx >= 0 ? countsForSunday(canonical, prevIdx, cfg) : null;
    const rollCounts = rollIndices.map(k => countsForSunday(canonical, k, cfg));
    const rollTotal = avg(rollCounts.filter(c => c.total > 0).map(c => c.total));
    const rollKids = avg(rollCounts.filter(c => c.kidsComplete).map(c => c.kids));

    const adultAtt = counts.total;
    const kidsCheckins = canonical.kidsCheckinCounts[idx] || 0;

    const attBySvc = {};
    for (const [st, arr] of Object.entries(canonical.attendanceByService || {})) {
      if ((arr[idx] || 0) > 0) attBySvc[st] = arr[idx];
    }

    const kidsBySvc = {};
    for (const [st, arr] of Object.entries(kidsCountByServiceSeries(canonical))) {
      if ((arr[idx] || 0) > 0) kidsBySvc[st] = arr[idx];
    }

    // Room counts per service time with real configurable capacities
    const caps = cfg.kidsRoomCapacities || {};
    const kidsRoomsByService = {};
    for (const [st, rooms] of Object.entries(canonical.kidsRoomBreakdown || {})) {
      const list = [];
      for (const [roomName, arr] of Object.entries(rooms)) {
        const count = arr[idx] || 0;
        const capacity = caps[roomName] || null;
        const pctCap = capacity ? Math.round((count / capacity) * 100) : null;
        list.push({ name: roomName, count, capacity, pct: pctCap });
      }
      if (list.some(r => r.count > 0)) {
        kidsRoomsByService[st] = list.sort((a, b) => a.name.localeCompare(b.name));
      }
    }

    const kidsVolunteerRoomsByService = {};
    for (const [st, rooms] of Object.entries(canonical.kidsVolunteerRoomBreakdown || {})) {
      const list = [];
      for (const [roomName, arr] of Object.entries(rooms)) {
        const count = arr[idx] || 0;
        if (count > 0) list.push({ name: roomName, count });
      }
      if (list.length) kidsVolunteerRoomsByService[st] = list;
    }

    const sch = canonical.scheduled[idx] || 0;
    const conf = canonical.confirmed[idx] || 0;
    const dec = canonical.declined[idx] || 0;
    const blk = canonical.blocked[idx] || 0;
    const unc = canonical.unconfirmed[idx] || 0;
    const activeAsked = conf + unc;

    // Teams snapshot for THIS Sunday across ALL service types
    const teamsOnSunday = (canonical.teamsWeekly || [])
      .map(t => {
        const s = t.scheduledByWeek[idx] || 0;
        const c = t.confirmedByWeek[idx] || 0;
        const d = t.declinedByWeek[idx] || 0;
        const b = t.blockedByWeek[idx] || 0;
        const u = t.unconfirmedByWeek[idx] || 0;
        const active = c + u;
        return {
          id: t.id,
          name: t.name,
          category: getTeamCategory(t.name, cfg),
          leaders: t.leaders || [],
          scheduled: s,
          confirmed: c,
          declined: d,
          blocked: b,
          unconfirmed: u,
          fillRate: active > 0 ? Math.round((c / active) * 100) : 100,
          coverage: s > 0 ? Math.round((c / s) * 100) : 0,
          uniqueMembers: (t.uniqueMembersByWeek && t.uniqueMembersByWeek[idx]) || 0,
        };
      })
      .filter(t => t.scheduled > 0)
      .sort((a, b) => b.scheduled - a.scheduled);

    // Recompute completeness dynamically against current schedule rules so cached
    // Sundays immediately reflect discontinued services (like 1:00 PM) without resyncing.
    const iso = canonical.isos[idx];
    const activeSet = expectedServicesForDate(iso, cfg);
    const missingAdultServices = counts.atHome ? [] : activeSet.filter(st => !((canonical.attendanceByService && canonical.attendanceByService[st] && canonical.attendanceByService[st][idx]) > 0));
    const missingKidsHeadcounts = counts.missingKids;
    const compStatus = counts.atHome
      ? "at_home"
      : adultAtt === 0 && kidsCheckins === 0
        ? "missing"
        : (missingAdultServices.length > 0 || missingKidsHeadcounts.length > 0)
          ? "partial"
          : "complete";

    return {
      index: idx,
      iso,
      label: canonical.labels[idx],
      fullLabel: canonical.fullLabels[idx],
      atHome: counts.atHome,
      attendance: counts.total,
      prevAttendance: prevCounts ? prevCounts.total : null,
      rollingAvgAttendance: rollTotal,
      kids: counts.kids,
      kidsComplete: counts.kidsComplete,
      prevKids: prevCounts && prevCounts.kidsComplete ? prevCounts.kids : null,
      rollingAvgKids: rollKids,
      adults: counts.adults,
      prevLabel: prevIdx >= 0 ? canonical.labels[prevIdx] : null,
      prevISO: prevIdx >= 0 ? canonical.isos[prevIdx] : null,
      decisions: canonical.decisions[idx] || 0,
      prevDecisions: prevIdx >= 0 ? (canonical.decisions[prevIdx] || 0) : null,
      attendanceByService: attBySvc,
      kidsByService: kidsBySvc,
      kidsRoomsByService,
      kidsVolunteerRoomsByService,
      volunteersConfirmed: canonical.uniqueVolunteers[idx] || 0,
      volunteersScheduledUnique: canonical.uniqueScheduledVolunteers[idx] || 0,
      prevVolunteersConfirmed: prevIdx >= 0 ? (canonical.uniqueVolunteers[prevIdx] || 0) : null,
      rollingAvgVolunteers: avg(rollIndices.map(k => canonical.uniqueVolunteers[k] || 0)),
      positionsScheduled: sch,
      positionsConfirmed: conf,
      positionsDeclined: dec,
      positionsBlocked: blk,
      positionsUnconfirmed: unc,
      fillRate: activeAsked > 0 ? Math.round((conf / activeAsked) * 100) : 0,
      rawConfirmRate: sch > 0 ? Math.round((conf / sch) * 100) : 0,
      declineRate: sch > 0 ? Math.round((dec / sch) * 100) : 0,
      firstTimersConfirmed: canonical.firstTimers[idx] || 0,
      firstTimerNames: canonical.firstTimerNames[idx] || [],
      multiServers: canonical.weeklyMultiServers[idx] || [],
      multiServiceKids: canonical.weeklyMultiServiceKids[idx] || [],
      newKidsFamilies: canonical.newKidsFamiliesByWeek[idx] || [],
      newAdultHouseholds: canonical.newAdultHouseholdsByWeek[idx] || [],
      teams: teamsOnSunday,
      teamByServiceTimeCount: (canonical.teamByServiceTimeCountByWeek || [])[idx] || {},
      completeness: {
        iso,
        expectedServices: activeSet,
        enteredAdultCount: activeSet.length - missingAdultServices.length,
        missingAdultServices,
        missingKidsHeadcounts,
        unansweredVolunteers: unc,
        status: compStatus,
      },
    };
  }

  // Sunday index for dropdowns / report pickers (all 52 Sundays)
  const sundays = canonical.isos.map((iso, idx) => ({
    index: idx,
    iso,
    label: canonical.labels[idx],
    fullLabel: canonical.fullLabels[idx],
    attendance: canonical.attendance[idx] || 0,
    ...pickCounts(canonical, idx, cfg),
    volunteersConfirmed: canonical.uniqueVolunteers[idx] || 0,
    decisions: canonical.decisions[idx] || 0,
  }));

  // ── Trend series (weekly slice OR monthly Avg-per-Sunday rollup) ─────────
  const startIdx = Math.max(0, N - reqWeeks);
  let labels, isos, grouping;
  let attendance, attendanceByService, decisions, kidsAttendance;
  let scheduled, confirmed, declined, blocked, unconfirmed, uniqueVolunteers, firstTimers;
  let newKidsFamiliesCount, newAdultHouseholdsCount;
  let seriesSundayCounts;
  let kidsCountByService, kidsMissing, atHome;
  const kidsSeries = kidsCountByServiceSeries(canonical);

  if (!useMonthlyAvg) {
    grouping = "weekly";
    const sl = arr => (Array.isArray(arr) ? arr.slice(startIdx) : []);
    labels = sl(canonical.labels);
    isos = sl(canonical.isos);
    attendance = sl(canonical.attendance);
    attendanceByService = {};
    for (const [k, v] of Object.entries(canonical.attendanceByService || {})) {
      const sliced = sl(v);
      if (sliced.some(x => x > 0)) attendanceByService[k] = sliced;
    }
    decisions = sl(canonical.decisions);
    kidsAttendance = sl(canonical.kidsAttendance);
    scheduled = sl(canonical.scheduled);
    confirmed = sl(canonical.confirmed);
    declined = sl(canonical.declined);
    blocked = sl(canonical.blocked);
    unconfirmed = sl(canonical.unconfirmed);
    uniqueVolunteers = sl(canonical.uniqueVolunteers);
    firstTimers = sl(canonical.firstTimers);
    newKidsFamiliesCount = sl(canonical.newKidsFamiliesCount);
    newAdultHouseholdsCount = sl(canonical.newAdultHouseholdsCount);
    seriesSundayCounts = labels.map(() => 1);
    kidsCountByService = {};
    for (const [k, v] of Object.entries(kidsSeries)) {
      const sliced = sl(v);
      if (sliced.some(x => x > 0)) kidsCountByService[k] = sliced;
    }
    const weekCounts = labels.map((_, i) => countsForSunday(canonical, startIdx + i, cfg));
    kidsMissing = weekCounts.map(c => !c.atHome && c.total > 0 && !c.kidsComplete);
    atHome = weekCounts.map(c => c.atHome);
  } else {
    grouping = "monthly_avg";
    // Group sliced weekly indices by YYYY-MM and compute Avg per Active Sunday
    const monthOrder = [];
    const monthIndices = {};
    for (let wi = startIdx; wi < N; wi++) {
      const ym = canonical.isos[wi].slice(0, 7);
      if (!monthIndices[ym]) { monthIndices[ym] = []; monthOrder.push(ym); }
      monthIndices[ym].push(wi);
    }
    labels = monthOrder.map(ym => {
      const [y, m] = ym.split("-").map(Number);
      const d = new Date(y, m - 1, 15);
      return d.toLocaleDateString("en-US", { month: "short", year: monthOrder.length > 10 ? "2-digit" : undefined });
    });
    isos = monthOrder;
    seriesSundayCounts = monthOrder.map(ym => {
      const idxs = monthIndices[ym];
      const active = idxs.filter(i => hasInPersonCounts(canonical, i));
      return Math.max(1, active.length);
    });

    const avgSeries = arr => monthOrder.map((ym, mi) => {
      const idxs = monthIndices[ym];
      const sum = idxs.reduce((s, i) => s + (arr[i] || 0), 0);
      return Math.round(sum / seriesSundayCounts[mi]);
    });
    const sumSeries = arr => monthOrder.map(ym => monthIndices[ym].reduce((s, i) => s + (arr[i] || 0), 0));

    attendance = avgSeries(canonical.attendance);
    attendanceByService = {};
    for (const [k, v] of Object.entries(canonical.attendanceByService || {})) {
      const rolled = avgSeries(v);
      if (rolled.some(x => x > 0)) attendanceByService[k] = rolled;
    }
    decisions = sumSeries(canonical.decisions); // monthly total decisions
    // Kids averages only use Sundays with complete room counts, so gaps don't look like a drop
    const kidsWeeks = monthOrder.map(ym => monthIndices[ym].filter(i => countsForSunday(canonical, i, cfg).kidsComplete));
    const avgKids = arr => kidsWeeks.map(ix => ix.length ? Math.round(ix.reduce((s, i) => s + (arr[i] || 0), 0) / ix.length) : 0);
    kidsAttendance = avgKids(canonical.kidsAttendance);
    kidsCountByService = {};
    for (const [k, v] of Object.entries(kidsSeries)) {
      const rolled = avgKids(v);
      if (rolled.some(x => x > 0)) kidsCountByService[k] = rolled;
    }
    kidsMissing = kidsWeeks.map(ix => ix.length === 0);
    atHome = monthOrder.map(() => false);
    scheduled = avgSeries(canonical.scheduled);
    confirmed = avgSeries(canonical.confirmed);
    declined = avgSeries(canonical.declined);
    blocked = avgSeries(canonical.blocked);
    unconfirmed = avgSeries(canonical.unconfirmed);
    uniqueVolunteers = avgSeries(canonical.uniqueVolunteers);
    firstTimers = sumSeries(canonical.firstTimers);
    newKidsFamiliesCount = sumSeries(canonical.newKidsFamiliesCount);
    newAdultHouseholdsCount = sumSeries(canonical.newAdultHouseholdsCount);
  }

  // ── Teams summary (re-categorized live from current cfg + seasonal growth from true 52w) ──
  const qSize = 13;
  const numQ = Math.ceil(N / qSize);
  const quarterLabels = [];
  for (let q = 0; q < numQ; q++) {
    const s = q * qSize;
    const e = Math.min(s + qSize - 1, N - 1);
    quarterLabels.push(canonical.labels[s] + "–" + canonical.labels[e]);
  }

  const teamsSummary = (canonical.teamsWeekly || []).map(t => {
    const sl = arr => (arr || []).slice(startIdx);
    const schArr = sl(t.scheduledByWeek);
    const confArr = sl(t.confirmedByWeek);
    const decArr = sl(t.declinedByWeek);
    const uncArr = sl(t.unconfirmedByWeek);
    const uniqArr = sl(t.uniqueMembersByWeek);

    const totalSched = schArr.reduce((s, v) => s + v, 0);
    const totalConf = confArr.reduce((s, v) => s + v, 0);
    const totalDec = decArr.reduce((s, v) => s + v, 0);
    const totalUnc = uncArr.reduce((s, v) => s + v, 0);
    const activeAsked = totalConf + totalUnc;
    const fillRate = activeAsked > 0 ? Math.round((totalConf / activeAsked) * 100) : 100;
    const coverage = totalSched > 0 ? Math.round((totalConf / totalSched) * 100) : 0;

    // Quarterly max/avg unique active volunteers from full 52w
    const quarterCounts = [];
    for (let q = 0; q < numQ; q++) {
      const s = q * qSize;
      const e = Math.min(s + qSize, N);
      const slice = (t.uniqueMembersByWeek || []).slice(s, e);
      quarterCounts.push(slice.length ? Math.round(slice.reduce((a, b) => a + b, 0) / slice.length) : 0);
    }

    const details = (canonical.teamMemberDetails && canonical.teamMemberDetails[t.name]) || [];
    const health = computeTeamHealth({
      coverage: fillRate,
      uniqueByWeek: uniqArr,
      memberDetails: details,
    });

    return {
      id: t.id,
      serviceTypeId: t.serviceTypeId,
      name: t.name,
      category: getTeamCategory(t.name, cfg),
      leaders: t.leaders || [],
      scheduled: totalSched,
      confirmed: totalConf,
      declined: totalDec,
      unconfirmed: totalUnc,
      fillRate,
      coverage,
      health,
      members: details.length,
      newMembers: details.filter(m => m.isNew).length,
      inactiveMembers: details.filter(m => m.isInactive).length,
      multiTeamMembers: details.filter(m => m.isMultiTeam).length,
      scheduledByWeek: schArr,
      confirmedByWeek: confArr,
      fillRateByWeek: sl(t.fillRateByWeek),
      coverageByWeek: sl(t.coverageByWeek),
      uniqueMembersByWeek: uniqArr,
      quarterCounts,
      seasonDelta: quarterCounts.length >= 2 ? quarterCounts[quarterCounts.length - 1] - quarterCounts[quarterCounts.length - 2] : 0,
      roster: details,
    };
  }).filter(t => t.scheduled > 0);

  // Kids room breakdown for last 8 weekly Sundays (always weekly for room tables)
  const roomWeeksStart = Math.max(0, N - 8);
  const recentRoomLabels = canonical.labels.slice(roomWeeksStart);
  const recentKidsRoomBreakdown = {};
  for (const [st, rooms] of Object.entries(canonical.kidsRoomBreakdown || {})) {
    recentKidsRoomBreakdown[st] = {};
    for (const [rn, arr] of Object.entries(rooms)) {
      recentKidsRoomBreakdown[st][rn] = arr.slice(roomWeeksStart);
    }
  }
  const recentKidsVolBreakdown = {};
  for (const [st, rooms] of Object.entries(canonical.kidsVolunteerRoomBreakdown || {})) {
    recentKidsVolBreakdown[st] = {};
    for (const [rn, arr] of Object.entries(rooms)) {
      recentKidsVolBreakdown[st][rn] = arr.slice(roomWeeksStart);
    }
  }

  return {
    version: 2,
    fetchedAt: canonical.fetchedAt,
    syncSeconds: canonical.syncSeconds,
    weeks: reqWeeks,
    grouping,
    seriesSundayCounts,
    labels,
    isos,
    attendance,
    attendanceByService,
    decisions,
    decisionsBreakdown: canonical.decisionsBreakdown,
    kidsAttendance,
    kidsCountByService,
    kidsMissing,
    atHome,
    scheduled,
    confirmed,
    declined,
    blocked,
    unconfirmed,
    uniqueVolunteers,
    firstTimers,
    newKidsFamiliesCount,
    newAdultHouseholdsCount,
    // Always single-Sunday accurate:
    selectedSunday: buildSundaySnapshot(selectedSundayIdx),
    latestSunday: buildSundaySnapshot(defaultSundayIdx),
    latestInPersonSunday: buildSundaySnapshot(inPersonIdx),
    pendingSunday,
    sundays,
    // Always weekly-accurate last 8 Sundays for interactive pickers:
    recentWeeksLabels: recentRoomLabels,
    recentWeeksISOs: canonical.isos.slice(roomWeeksStart),
    recentMultiServers: canonical.weeklyMultiServers.slice(roomWeeksStart),
    recentMultiServiceKids: canonical.weeklyMultiServiceKids.slice(roomWeeksStart),
    recentNewKidsFamilies: canonical.newKidsFamiliesByWeek.slice(roomWeeksStart),
    recentNewAdultHouseholds: canonical.newAdultHouseholdsByWeek.slice(roomWeeksStart),
    recentFirstTimers: canonical.firstTimerNames.slice(roomWeeksStart),
    recentKidsRoomBreakdown,
    recentKidsVolBreakdown,
    specialKidsServices: canonical.specialKidsServices || [],
    // Cross-week care & health lists (apply regular-only 30–120d filter dynamically on cached data too!)
    burnoutWatch: canonical.burnoutWatch || [],
    lapsedKids: canonical.lapsedKids || [],
    atRiskVolunteers: canonical.atRiskVolunteers || [],
    disengagingVolunteers: (canonical.disengagingVolunteers || []).filter(
      v => (v.totalServes || 0) >= 3 && (v.daysAgo || 0) >= 30 && (v.daysAgo || 0) <= 120
    ),
    volunteerProfiles: canonical.volunteerProfiles || [],
    teamsSummary,
    quarterLabels,
    // Current active church config (capacities, categories, shadow teams):
    config: {
      churchName: cfg.churchName,
      serviceTimes: cfg.serviceTimes,
      atHomeSundays: cfg.atHomeSundays || [],
      kidsRoomCapacities: cfg.kidsRoomCapacities,
      capacitiesConfigured: !!cfg.capacitiesConfigured,
      kidsVolunteerRooms: cfg.kidsVolunteerRooms,
      teamCategories: cfg.teamCategories,
      shadowTeams: cfg.shadowTeams,
      lifeGroupHealthyMin: cfg.lifeGroupHealthyMin,
      lifeGroupHealthyMax: cfg.lifeGroupHealthyMax,
    },
  };
}

// ── 2. Life Groups Sync (with Group Tags, Year-Scoped DNR, Attendance Summary) ──
async function syncLifeGroups(cfg) {
  const LIFE_GROUP_TYPE_ID = cfg.lifeGroupTypeId || "112006";
  const LG_FIRST_YEAR = cfg.lifeGroupFirstYear || 2026;
  const LG_HIDDEN_SEASONS = new Set(cfg.lifeGroupHiddenSeasons || []);
  const minHealthy = cfg.lifeGroupHealthyMin || 5;
  const maxHealthy = cfg.lifeGroupHealthyMax || 25;
  const tz = cfg.timezone || "America/Chicago";

  const groups = [];
  const groupFields =
    "&fields[Group]=name,schedule,memberships_count,description_as_plain_text,public_church_center_web_url,created_at,archived_at,contact_email,listed";

  for (const flt of ["group_type", "group_type,archived"]) {
    const { data, included } = await pcoPaginate(
      "/groups/v2/groups?filter=" + flt + "&group_type_id=" + LIFE_GROUP_TYPE_ID + "&per_page=100&include=tags" + groupFields,
      { maxPages: 20 }
    );
    const tagMap = {};
    for (const inc of included) {
      if (inc.type === "Tag" && inc.id) tagMap[inc.id] = (inc.attributes && inc.attributes.name) || "";
    }
    for (const g of data) {
      const a = g.attributes || {};
      if (/serve team|young adult fridays|lg leaders|lg coaches|^lg \d+ - coach/i.test(a.name || "")) continue;
      const tagRels = (g.relationships && g.relationships.tags && g.relationships.tags.data) || [];
      const tags = tagRels.map(t => tagMap[t.id]).filter(Boolean);
      groups.push({
        id: g.id,
        name: a.name,
        schedule: a.schedule || null,
        members: a.memberships_count || 0,
        description: a.description_as_plain_text || null,
        churchCenterUrl: a.public_church_center_web_url || null,
        pcoUrl: "https://groups.planningcenteronline.com/groups/" + g.id,
        createdAt: a.created_at ? a.created_at.slice(0, 10) : null,
        archivedAt: a.archived_at ? a.archived_at.slice(0, 10) : null,
        contactEmail: a.contact_email || null,
        tags,
        demographic: detectLifeGroupDemographic(a.name, tags),
        meetingDay: detectLifeGroupDay(a.schedule),
      });
    }
  }

  for (let i = groups.length - 1; i >= 0; i--) {
    const g = groups[i];
    const s = detectLifeGroupSeason(g);
    if (!s || s.year < LG_FIRST_YEAR || LG_HIDDEN_SEASONS.has(s.label)) {
      groups.splice(i, 1);
      continue;
    }
    g.season = s.label;
    g.seasonKey = s.key;
    g.startYear = s.startYear;
    g.startMonth = s.startMonth;
    g.startYearMonth = s.startYearMonth;
    g.startLabel = s.startLabel;
    g.displayName = g.name
      .replace(new RegExp("\\s*\\|\\s*" + MONTH_TOKEN + "\\.?\\s*[\\-–]+\\s*" + MONTH_TOKEN + "\\b\\s*", "i"), " ")
      .replace(/\s*\|\s*$/, "")
      .trim();
  }
  groups.sort((a, b) => b.members - a.members);

  const todayISO = formatLocalISO(new Date(), tz);
  const [curYear, curMonth] = todayISO.split("-").map(Number);

  const seasonKeys = {};
  for (const g of groups) seasonKeys[g.season] = g.seasonKey;
  const allSeasons = Object.keys(seasonKeys).sort((a, b) => seasonKeys[a] - seasonKeys[b]);
  const calSeason = seasonOf(curYear, curMonth);
  const calendarSeason = SEASON_NAMES[calSeason.si] + " " + calSeason.sy;
  const currentSeasonLabel =
    seasonKeys[calendarSeason] !== undefined ? calendarSeason : (allSeasons[allSeasons.length - 1] || calendarSeason);

  // Year-scoped Active DNR: compare 3 months prior to upcoming month (e.g. Oct 2026 -> Jan 2027)
  const nextD = new Date(curYear, curMonth, 1); // curMonth is 1-based, so month=curMonth is next month
  const fromD = new Date(nextD.getFullYear(), nextD.getMonth() - 3, 1);
  const activeDnrFromYM = fromD.getFullYear() + "-" + String(fromD.getMonth() + 1).padStart(2, "0");
  const activeDnrToYM = nextD.getFullYear() + "-" + String(nextD.getMonth() + 1).padStart(2, "0");
  const activeDnrFrom = MONTH_NAMES[fromD.getMonth()].charAt(0).toUpperCase() + MONTH_NAMES[fromD.getMonth()].slice(1) + " " + fromD.getFullYear();
  const activeDnrTo = MONTH_NAMES[nextD.getMonth()].charAt(0).toUpperCase() + MONTH_NAMES[nextD.getMonth()].slice(1) + " " + nextD.getFullYear();

  const groupPersonIds = {};
  const membershipRoles = {};
  const personNameMap = {};
  await pLimit(
    groups.map(g => async () => {
      const pids = new Set();
      membershipRoles[g.id] = {};
      const { data, included } = await pcoPaginate(
        "/groups/v2/groups/" + g.id + "/memberships?per_page=100&include=person&fields[Person]=first_name,last_name",
        { maxPages: 10 }
      );
      const pMap = {};
      for (const inc of included) if (inc.type === "Person") pMap[inc.id] = inc.attributes || {};
      for (const m of data) {
        const pid = m.relationships && m.relationships.person && m.relationships.person.data && m.relationships.person.data.id;
        if (!pid) continue;
        pids.add(pid);
        membershipRoles[g.id][pid] = (m.attributes || {}).role || "member";
        if (!personNameMap[pid]) {
          const pa = pMap[pid] || {};
          personNameMap[pid] = ((pa.first_name || "") + " " + (pa.last_name || "")).trim();
        }
      }
      groupPersonIds[g.id] = pids;
    }),
    CONCURRENCY
  );

  const groupLeaderMap = {};
  for (const g of groups) {
    const roles = membershipRoles[g.id] || {};
    const leaders = Object.entries(roles)
      .filter(([, role]) => role === "leader")
      .map(([pid]) => personNameMap[pid] || "")
      .filter(Boolean);
    groupLeaderMap[g.id] = leaders.length ? leaders.join(", ") : null;
    g.leader = groupLeaderMap[g.id];
  }

  const personGroupHistory = {};
  for (const g of groups) {
    for (const pid of groupPersonIds[g.id] || []) {
      if (!personGroupHistory[pid]) personGroupHistory[pid] = [];
      personGroupHistory[pid].push({
        groupId: g.id,
        season: g.season,
        seasonKey: g.seasonKey,
        groupName: g.displayName || g.name,
        leader: g.leader,
      });
    }
  }

  const seasonStats = {};
  const seasonPersonIds = {};
  for (const sl of allSeasons) {
    const sGroups = groups.filter(g => g.season === sl);
    const personIds = new Set();
    const personGroupsInSeason = {};
    for (const g of sGroups) {
      for (const pid of groupPersonIds[g.id] || []) {
        personIds.add(pid);
        if (!personGroupsInSeason[pid]) personGroupsInSeason[pid] = [];
        personGroupsInSeason[pid].push(g.displayName || g.name);
      }
    }
    seasonPersonIds[sl] = personIds;
    const multiGroup = Object.entries(personGroupsInSeason)
      .filter(([, gs]) => gs.length >= 2)
      .map(([pid, gs]) => ({ pid, name: personNameMap[pid] || "Unknown", groups: gs }))
      .sort((a, b) => b.groups.length - a.groups.length || a.name.localeCompare(b.name));
    const totalEnrolled = sGroups.reduce((s, g) => s + g.members, 0);
    seasonStats[sl] = {
      starts: [...new Set(sGroups.map(g => g.startMonth))].sort((a, b) => ((a + 1) % 12) - ((b + 1) % 12)).map(m => MONTH_NAMES[m - 1].charAt(0).toUpperCase() + MONTH_NAMES[m - 1].slice(1, 3)),
      total: sGroups.length,
      totalEnrolled,
      uniqueIndividuals: personIds.size,
      avgSize: sGroups.length ? Math.round(totalEnrolled / sGroups.length) : 0,
      healthyGroups: sGroups.filter(g => g.members >= minHealthy && g.members <= maxHealthy).length,
      largeGroups: sGroups.filter(g => g.members > maxHealthy).length,
      smallGroups: sGroups.filter(g => g.members < minHealthy).length,
      multiGroupPeople: multiGroup,
    };
  }

  const seasonTransitions = [];
  for (let si = 1; si < allSeasons.length; si++) {
    const prevSeason = allSeasons[si - 1];
    const currSeason = allSeasons[si];
    const prevIds = seasonPersonIds[prevSeason] || new Set();
    const currIds = seasonPersonIds[currSeason] || new Set();
    const returning = [...currIds].filter(id => prevIds.has(id));
    const newPeople = [...currIds].filter(id => !prevIds.has(id));
    const didNotReturn = [...prevIds].filter(id => !currIds.has(id));
    seasonTransitions.push({
      from: prevSeason,
      to: currSeason,
      isCurrentTransition: currSeason === currentSeasonLabel,
      returning: returning.length,
      returningNames: returning.map(id => personNameMap[id] || "Unknown").sort(),
      new: newPeople.length,
      newNames: newPeople.map(id => personNameMap[id] || "Unknown").sort(),
      didNotReturn: didNotReturn.length,
      didNotReturnPeople: didNotReturn.map(id => ({
        id,
        name: personNameMap[id] || "Unknown",
        prevGroups: groups
          .filter(g => g.season === prevSeason && (groupPersonIds[g.id] || new Set()).has(id))
          .map(g => ({ id: g.id, name: g.displayName || g.name, leader: g.leader })),
      })).sort((a, b) => a.name.localeCompare(b.name)),
      retentionRate: prevIds.size > 0 ? Math.round((returning.length / prevIds.size) * 100) : 0,
    });
  }

  // Year-scoped month DNR
  const ymPersonIds = {};
  for (const g of groups) {
    if (!g.startYearMonth) continue;
    if (!ymPersonIds[g.startYearMonth]) ymPersonIds[g.startYearMonth] = new Set();
    for (const pid of groupPersonIds[g.id] || []) ymPersonIds[g.startYearMonth].add(pid);
  }
  const fromIds = ymPersonIds[activeDnrFromYM] || new Set();
  const toIds = ymPersonIds[activeDnrToYM] || new Set();
  const activeDnrPeople = [...fromIds]
    .filter(id => !toIds.has(id))
    .map(id => ({
      id,
      name: personNameMap[id] || "Unknown",
      prevGroups: groups
        .filter(g => g.startYearMonth === activeDnrFromYM && (groupPersonIds[g.id] || new Set()).has(id))
        .map(g => ({ id: g.id, name: g.displayName || g.name, leader: g.leader })),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  const allPersonIds = new Set();
  for (const pids of Object.values(groupPersonIds)) for (const pid of pids) allPersonIds.add(pid);
  const totalEnrolled = groups.reduce((s, g) => s + g.members, 0);

  const globalPersonGroups = {};
  for (const g of groups) {
    for (const pid of groupPersonIds[g.id] || []) {
      if (!globalPersonGroups[pid]) globalPersonGroups[pid] = [];
      globalPersonGroups[pid].push(g.displayName || g.name);
    }
  }
  const multiGroupPeople = Object.entries(globalPersonGroups)
    .filter(([, gs]) => gs.length >= 2)
    .map(([pid, gs]) => ({ pid, name: personNameMap[pid] || "Unknown", groups: gs }))
    .sort((a, b) => b.groups.length - a.groups.length || a.name.localeCompare(b.name));

  const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const dayGroupsMap = {};
  for (const g of groups) {
    const d = g.meetingDay;
    if (d && d !== "Unscheduled") {
      if (!dayGroupsMap[d]) dayGroupsMap[d] = [];
      dayGroupsMap[d].push({ id: g.id, name: g.displayName || g.name, members: g.members, schedule: g.schedule });
    }
  }
  const meetingDays = days.filter(d => dayGroupsMap[d]).map(d => ({ day: d, count: dayGroupsMap[d].length, groups: dayGroupsMap[d] }));

  return {
    fetchedAt: new Date().toISOString(),
    healthyRange: { min: minHealthy, max: maxHealthy },
    groups,
    stats: {
      total: groups.length,
      totalEnrolled,
      uniqueIndividuals: allPersonIds.size,
      avgSize: groups.length ? Math.round(totalEnrolled / groups.length) : 0,
      healthyGroups: groups.filter(g => g.members >= minHealthy && g.members <= maxHealthy).length,
      largeGroups: groups.filter(g => g.members > maxHealthy).length,
      smallGroups: groups.filter(g => g.members < minHealthy).length,
    },
    meetingDays,
    multiGroupPeople,
    seasons: allSeasons,
    currentSeason: currentSeasonLabel,
    seasonStats,
    seasonTransitions,
    activeDnrFrom,
    activeDnrTo,
    activeDnrFromYM,
    activeDnrToYM,
    activeDnrPeople,
    personGroupHistory,
  };
}

// ── 3. People Growth & Inactivations Sync ────────────────────────────────────
async function syncPeopleData(cfg) {
  const tz = cfg.timezone || "America/Chicago";
  const now = new Date();
  const cutoffISO = daysAgoLocalISO(395, now, tz);

  const { data: newPeopleRaw } = await pcoPaginate(
    "/people/v2/people?where[created_at][gte]=" + cutoffISO + "&per_page=100&fields[Person]=created_at,status",
    { maxPages: 60 }
  );

  const countByMonth = {};
  for (const p of newPeopleRaw) {
    const createdAt = p.attributes && p.attributes.created_at;
    if (!createdAt) continue;
    const key = formatLocalMonth(createdAt, tz);
    if (key) countByMonth[key] = (countByMonth[key] || 0) + 1;
  }

  const todayISO = formatLocalISO(now, tz);
  const [ty, tm] = todayISO.split("-").map(Number);
  const monthKeys = [], monthLabels = [], newPerMonth = [];
  for (let i = 11; i >= 0; i--) {
    const d = new Date(ty, tm - 1 - i, 15);
    const key = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
    monthKeys.push(key);
    monthLabels.push(d.toLocaleDateString("en-US", { month: "short", year: "2-digit" }));
    newPerMonth.push(countByMonth[key] || 0);
  }

  const [activeR, inactiveR] = await Promise.all([
    pcoFetch("/people/v2/people?where[status]=active&per_page=1"),
    pcoFetch("/people/v2/people?where[status]=inactive&per_page=1"),
  ]);

  const thisMonthKey = monthKeys[monthKeys.length - 1];
  const lastMonthKey = monthKeys[monthKeys.length - 2];

  const growth = {
    months: monthLabels,
    monthKeys,
    newPerMonth,
    totalActive: (activeR.body && activeR.body.meta && activeR.body.meta.total_count) || 0,
    totalInactive: (inactiveR.body && inactiveR.body.meta && inactiveR.body.meta.total_count) || 0,
    newThisMonth: countByMonth[thisMonthKey] || 0,
    newLastMonth: countByMonth[lastMonthKey] || 0,
    totalInRange: newPerMonth.reduce((s, v) => s + v, 0),
  };

  // Recently inactivated congregants (past 180 days)
  const inactCutoffISO = daysAgoLocalISO(180, now, tz);
  const recentlyInactive = [];
  await pcoPaginate(
    "/people/v2/people?where[status]=inactive&order=-inactivated_at&per_page=100&fields[Person]=first_name,last_name,inactivated_at,membership",
    {
      maxPages: 25,
      onPage: page => {
        for (const p of page) {
          const a = p.attributes || {};
          if (!a.inactivated_at) continue;
          const inactISO = formatLocalISO(a.inactivated_at, tz);
          if (inactISO < inactCutoffISO) continue;
          const name = ((a.first_name || "") + " " + (a.last_name || "")).trim();
          if (!name || name.length < 3 || /anonymous|test tester|accounts payable/i.test(name)) continue;
          recentlyInactive.push({
            id: p.id,
            name,
            inactivatedDate: inactISO,
            daysInactive: diffCalendarDays(inactISO, todayISO) || 0,
            membership: a.membership || null,
          });
        }
      },
      stopWhen: page => {
        if (!page.length) return true;
        const last = page[page.length - 1].attributes || {};
        return !last.inactivated_at || formatLocalISO(last.inactivated_at, tz) < inactCutoffISO;
      },
    }
  );
  recentlyInactive.sort((a, b) => a.daysInactive - b.daysInactive);

  return {
    fetchedAt: new Date().toISOString(),
    growth,
    atRisk: {
      available: true,
      mode: "inactivations",
      modeNote: "Sunday service uses headcount attendance. Showing profiles marked inactive in PCO in the past 180 days.",
      atRiskCongregants: recentlyInactive.slice(0, 120),
    },
  };
}

// ── 4. Birthdays Sync (enriched with Volunteer + Life Group + Child flag) ────
async function syncBirthdays(cfg, canonical, lifegroups) {
  const tz = cfg.timezone || "America/Chicago";
  const now = new Date();
  const todayISO = formatLocalISO(now, tz);
  const [, todayM, todayD] = todayISO.split("-").map(Number);

  // Build lookup sets by person ID
  const volById = {};
  const volByName = {};
  for (const v of (canonical && canonical.volunteerProfiles) || []) {
    if (v.totalConfirmed > 0) {
      if (v.pid) volById[v.pid] = v.teams;
      volByName[v.name.toLowerCase()] = v.teams;
    }
  }
  const lgHistory = (lifegroups && lifegroups.personGroupHistory) || {};

  const people = [];
  await pcoPaginate(
    "/people/v2/people?where[status]=active&per_page=100&fields[Person]=first_name,last_name,birthdate,child",
    {
      maxPages: 200,
      onPage: page => {
        for (const p of page) {
          const a = p.attributes || {};
          if (!a.birthdate || !/^\d{4}-\d{2}-\d{2}$/.test(a.birthdate)) continue;
          const parts = a.birthdate.split("-").map(Number);
          const name = ((a.first_name || "") + " " + (a.last_name || "")).trim();
          const teams = volById[p.id] || volByName[name.toLowerCase()] || [];
          const lgList = lgHistory[p.id] || [];
          const isVolunteer = teams.length > 0;
          const inLifeGroup = lgList.length > 0;
          people.push({
            id: p.id,
            name,
            birthdate: a.birthdate,
            month: parts[1],
            day: parts[2],
            child: !!a.child,
            isVolunteer,
            teams: teams.slice(0, 3),
            inLifeGroup,
            lifeGroups: [...new Set(lgList.map(x => x.groupName))].slice(0, 2),
            isCoreCommunity: isVolunteer || inLifeGroup,
          });
        }
      },
    }
  );

  people.sort((a, b) => a.month - b.month || a.day - b.day || a.name.localeCompare(b.name));

  const upcoming = [];
  const thisWeek = [];
  const monthCounts = new Array(12).fill(0);
  const coreMonthCounts = new Array(12).fill(0);

  for (const p of people) {
    monthCounts[p.month - 1]++;
    if (p.isCoreCommunity) coreMonthCounts[p.month - 1]++;
    const { daysUntil } = daysUntilBirthday(p.month, p.day, now, tz);
    const turningAge = turningAgeForBirthday(p.birthdate, now, tz);
    if (daysUntil <= 14) upcoming.push({ ...p, daysUntil, turningAge });
    if (daysUntil <= 7) thisWeek.push({ ...p, daysUntil, turningAge });
  }
  const sortUpcoming = (a, b) =>
    (b.isCoreCommunity ? 1 : 0) - (a.isCoreCommunity ? 1 : 0) ||
    a.daysUntil - b.daysUntil ||
    a.name.localeCompare(b.name);
  upcoming.sort(sortUpcoming);
  thisWeek.sort(sortUpcoming);

  const today = upcoming.filter(p => p.month === todayM && p.day === todayD);

  return {
    fetchedAt: new Date().toISOString(),
    total: people.length,
    coreTotal: people.filter(p => p.isCoreCommunity).length,
    allBirthdays: people,
    upcoming,
    thisWeek,
    today,
    monthCounts,
    coreMonthCounts,
  };
}

// ── 5. Real Prayer Card Count (actually checks Ask God / Thank God fields!) ──
async function syncPrayerCount(cfg) {
  const tz = cfg.timezone || "America/Chicago";
  const now = new Date();
  const todayISO = formatLocalISO(now, tz);
  const [y, m, d] = todayISO.split("-").map(Number);
  const dow = new Date(y, m - 1, d, 12, 0, 0).getDay(); // 0=Sun..6=Sat
  const daysSinceMonday = (dow + 6) % 7;
  const monday = new Date(y, m - 1, d - daysSinceMonday, 0, 0, 0, 0);

  let prayerCount = 0;
  let totalCards = 0;
  for (const fid of PRAYER_FORM_IDS) {
    const formCfg = PRAYER_FORMS[fid];
    if (!formCfg) continue;
    const r = await pcoFetch("/people/v2/forms/" + fid + "/form_submissions?order=-created_at&per_page=100");
    if (r.status !== 200) continue;
    const recent = ((r.body && r.body.data) || []).filter(sub => new Date(sub.attributes.created_at) >= monday);
    totalCards += recent.length;

    // Inspect values (concurrency-limited) to count actual prayer requests, not blank Connect Cards
    await pLimit(
      recent.map(sub => async () => {
        const vr = await pcoFetch("/people/v2/forms/" + fid + "/form_submissions/" + sub.id + "/form_submission_values?per_page=50");
        if (vr.status !== 200) return;
        const hasPrayer = ((vr.body && vr.body.data) || []).some(v => {
          const fieldId = v.relationships && v.relationships.form_field && v.relationships.form_field.data && v.relationships.form_field.data.id;
          const val = ((v.attributes && v.attributes.display_value) || "").trim();
          return val.length > 0 && (fieldId === formCfg.ask || fieldId === formCfg.thank);
        });
        if (hasPrayer) prayerCount++;
      }),
      CONCURRENCY
    );
  }
  return {
    count: prayerCount,
    totalConnectCards: totalCards,
    since: monday.toISOString(),
  };
}

// ── 6. City Kids New Team Members (year-aware, defaults to current year) ─────
async function syncCityKidsNewTeam(cfg, canonical, year) {
  const targetYear = year || new Date().getFullYear();
  const CITY_KIDS_ST_ID = cfg.cityKidsServiceTypeId || "1328172";
  const startYearDate = new Date(targetYear + "-01-01T00:00:00");
  const prevYearISO = (targetYear - 1) + "-01-01";
  const tz = cfg.timezone || "America/Chicago";

  const teamNameMap = {};
  const { data: teams } = await pcoPaginate("/services/v2/service_types/" + CITY_KIDS_ST_ID + "/teams?per_page=100", { maxPages: 5 });
  for (const t of teams) teamNameMap[t.id] = normalizeTeamName((t.attributes || {}).name || "City Kids", cfg);

  const { data: plans } = await pcoPaginate(
    "/services/v2/service_types/" + CITY_KIDS_ST_ID + "/plans?filter=past&after=" + prevYearISO + "&per_page=100&order=sort_date",
    { maxPages: 6 }
  );

  const personFirstSeen = {};
  const personSeenPrior = new Set();

  await pLimit(
    plans.map(plan => async () => {
      const planDate = parseLocalDate((plan.attributes || {}).sort_date || "");
      const { data: tms } = await pcoPaginate(
        "/services/v2/service_types/" + CITY_KIDS_ST_ID + "/plans/" + plan.id + "/team_members?per_page=100",
        { maxPages: 5 }
      );
      for (const tm of tms) {
        const pid = tm.relationships && tm.relationships.person && tm.relationships.person.data && tm.relationships.person.data.id;
        if (!pid) continue;
        const name = ((tm.attributes && tm.attributes.name) || "").trim();
        const teamId = tm.relationships && tm.relationships.team && tm.relationships.team.data && tm.relationships.team.data.id;
        const teamName = (teamId && teamNameMap[teamId]) || "City Kids";
        if (planDate < startYearDate) {
          personSeenPrior.add(pid);
        } else if (planDate.getFullYear() === targetYear) {
          const iso = formatLocalISO(planDate, tz);
          if (!personFirstSeen[pid] || iso < personFirstSeen[pid].firstDateISO) {
            personFirstSeen[pid] = { pid, name, teamName, firstDateISO: iso };
          }
        }
      }
    }),
    CONCURRENCY
  );

  const members = Object.entries(personFirstSeen)
    .filter(([id]) => !personSeenPrior.has(id))
    .map(([, m]) => m)
    .sort((a, b) => a.firstDateISO.localeCompare(b.firstDateISO));

  return { year: targetYear, fetchedAt: new Date().toISOString(), members };
}

module.exports = {
  roomHeadcountFromCheckins,
  deduplicateHeadcounts,
  computeTeamHealth,
  detectLifeGroupSeason,
  detectLifeGroupDemographic,
  detectLifeGroupDay,
  buildCanonicalData,
  sliceCanonicalData,
  syncLifeGroups,
  syncPeopleData,
  syncBirthdays,
  syncPrayerCount,
  syncCityKidsNewTeam,
};

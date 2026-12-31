// API client & demo data generator (v2 schema)

async function jsonFetch(url, opts = {}) {
  const res = await fetch(url, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "HTTP " + res.status);
  return data;
}

export const api = {
  getStatus: () => jsonFetch("/status"),
  connectPCO: (appId, secret) =>
    jsonFetch("/auth", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ appId, secret }) }),
  getData: ({ weeks = 8, mode = null, sunday = null, refresh = false } = {}) => {
    const p = new URLSearchParams({ weeks: String(weeks) });
    if (mode) p.set("mode", mode);
    if (sunday) p.set("sunday", sunday);
    if (refresh) p.set("refresh", "1");
    return jsonFetch("/data?" + p.toString());
  },
  getLifeGroups: (refresh = false) => jsonFetch("/lifegroups-data" + (refresh ? "?refresh=1" : "")),
  getLifeGroupDetail: id => jsonFetch("/lifegroup-detail?id=" + encodeURIComponent(id)),
  getPeople: (refresh = false) => jsonFetch("/people-data" + (refresh ? "?refresh=1" : "")),
  getBirthdays: (refresh = false) => jsonFetch("/birthdays-data" + (refresh ? "?refresh=1" : "")),
  getPrayerCount: () => jsonFetch("/prayer-count"),
  getVolPerson: id => jsonFetch("/vol-person?id=" + encodeURIComponent(id)),
  getFTAssignments: () => jsonFetch("/ft-assignments"),
  saveFTAssignment: (key, team) =>
    jsonFetch("/ft-assignments", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key, team }) }),
  getFollowUps: () => jsonFetch("/followups"),
  saveFollowUp: ({ key, status, note = "", snoozeDays = 30 }) =>
    jsonFetch("/followups", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key, status, note, snoozeDays }) }),
  getSettings: () => jsonFetch("/settings"),
  saveSettings: patch =>
    jsonFetch("/settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) }),
  getAuditLog: () => jsonFetch("/audit-log"),
  askAssistant: question =>
    jsonFetch("/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ question }) }),
};

// Rich v2 demo payload so staff can preview every tab even without PCO creds
export function buildDemoData() {
  const N = 12;
  const labels = [], isos = [], fullLabels = [];
  const attendance = [], decisions = [], kidsAttendance = [];
  const scheduled = [], confirmed = [], declined = [], blocked = [], unconfirmed = [], uniqueVolunteers = [], firstTimers = [];
  const attendanceByService = { "8:30 AM": [], "10:00 AM": [], "11:30 AM": [], "1:00 PM": [] };
  const kidsCountByService = { "8:30 AM": [], "10:00 AM": [], "11:30 AM": [], "1:00 PM": [] };
  const recentKidsRoomBreakdown = {};

  for (let i = N - 1; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - d.getDay() - i * 7);
    const iso = d.toISOString().slice(0, 10);
    isos.push(iso);
    labels.push(d.toLocaleDateString("en-US", { month: "short", day: "numeric" }));
    fullLabels.push(d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" }));

    const att = 980 + Math.round(Math.sin(i) * 90 + (N - i) * 12);
    attendance.push(att);
    attendanceByService["8:30 AM"].push(Math.round(att * 0.19));
    attendanceByService["10:00 AM"].push(Math.round(att * 0.34));
    attendanceByService["11:30 AM"].push(Math.round(att * 0.31));
    attendanceByService["1:00 PM"].push(att - Math.round(att * 0.84));

    const ku = Math.round(att * 0.17);
    const split = [Math.round(ku * 0.16), Math.round(ku * 0.36), Math.round(ku * 0.34)];
    kidsAttendance.push(ku);
    kidsCountByService["8:30 AM"].push(split[0]);
    kidsCountByService["10:00 AM"].push(split[1]);
    kidsCountByService["11:30 AM"].push(split[2]);
    kidsCountByService["1:00 PM"].push(ku - split[0] - split[1] - split[2]);

    decisions.push(2 + (i % 4));
    const sch = 148 + (i % 12);
    const dec = 10 + (i % 5);
    const unc = 8 + (i % 4);
    const conf = sch - dec - unc;
    scheduled.push(sch);
    confirmed.push(conf);
    declined.push(dec);
    blocked.push(3);
    unconfirmed.push(unc);
    uniqueVolunteers.push(Math.round(conf * 0.82));
    firstTimers.push(1 + (i % 3));
  }

  ["8:30 AM", "10:00 AM", "11:30 AM", "1:00 PM"].forEach(st => {
    recentKidsRoomBreakdown[st] = {
      "01 Crawlers": [6, 7, 8, 9, 8, 10, 9, 11],
      "02 Walkers": [10, 12, 11, 13, 12, 14, 13, 15],
      "03 Pre-K & K": [16, 18, 17, 19, 20, 21, 19, 22],
      "04 Elem": [24, 26, 28, 25, 29, 30, 28, 32],
      "05 J High": st === "11:30 AM" ? [14, 16, 15, 18, 17, 19, 18, 20] : [0, 0, 0, 0, 0, 0, 0, 0],
    };
  });

  const li = N - 1;
  const sundays = isos.map((iso, idx) => ({
    index: idx, iso, label: labels[idx], fullLabel: fullLabels[idx],
    attendance: attendance[idx], kids: kidsAttendance[idx], adults: attendance[idx] - kidsAttendance[idx], kidsComplete: true, atHome: false,
    volunteersConfirmed: uniqueVolunteers[idx], decisions: decisions[idx],
  }));

  const teamsSummary = [
    { id: "1", name: "Host Team", category: "Guest Services", leaders: [{ id: "101", name: "Jordan Ellis" }], scheduled: 240, confirmed: 218, declined: 12, unconfirmed: 10, fillRate: 96, coverage: 91, health: 89, members: 34, newMembers: 4, inactiveMembers: 1, multiTeamMembers: 6, scheduledByWeek: new Array(N).fill(20), confirmedByWeek: new Array(N).fill(18), fillRateByWeek: new Array(N).fill(95), uniqueMembersByWeek: new Array(N).fill(18), quarterCounts: [16, 18, 20, 22], seasonDelta: 2, roster: [] },
    { id: "2", name: "City Kids", category: "City Kids", leaders: [{ id: "102", name: "Hannah Brooks" }], scheduled: 320, confirmed: 265, declined: 28, unconfirmed: 27, fillRate: 91, coverage: 83, health: 82, members: 48, newMembers: 5, inactiveMembers: 2, multiTeamMembers: 5, scheduledByWeek: new Array(N).fill(26), confirmedByWeek: new Array(N).fill(22), fillRateByWeek: new Array(N).fill(90), uniqueMembersByWeek: new Array(N).fill(22), quarterCounts: [20, 21, 22, 24], seasonDelta: 2, roster: [] },
    { id: "3", name: "Worship Band", category: "Worship", leaders: [{ id: "103", name: "Marcus Reed" }], scheduled: 144, confirmed: 132, declined: 8, unconfirmed: 4, fillRate: 97, coverage: 92, health: 91, members: 18, newMembers: 1, inactiveMembers: 0, multiTeamMembers: 3, scheduledByWeek: new Array(N).fill(12), confirmedByWeek: new Array(N).fill(11), fillRateByWeek: new Array(N).fill(96), uniqueMembersByWeek: new Array(N).fill(11), quarterCounts: [10, 11, 11, 12], seasonDelta: 1, roster: [] },
    { id: "4", name: "Outdoor + Parking Team", category: "Guest Services", leaders: [{ id: "104", name: "Devon Carter" }], scheduled: 96, confirmed: 62, declined: 14, unconfirmed: 20, fillRate: 76, coverage: 65, health: 48, members: 14, newMembers: 0, inactiveMembers: 3, multiTeamMembers: 2, scheduledByWeek: new Array(N).fill(8), confirmedByWeek: new Array(N).fill(5), fillRateByWeek: new Array(N).fill(74), uniqueMembersByWeek: new Array(N).fill(6), quarterCounts: [9, 8, 7, 6], seasonDelta: -1, roster: [] },
  ];

  const latestSunday = {
    index: li, iso: isos[li], label: labels[li], fullLabel: fullLabels[li],
    attendance: attendance[li], prevAttendance: attendance[li - 1], rollingAvgAttendance: attendance[li] - 24,
    atHome: false, kids: kidsAttendance[li], kidsComplete: true, adults: attendance[li] - kidsAttendance[li],
    prevKids: kidsAttendance[li - 1], rollingAvgKids: kidsAttendance[li] - 6,
    prevISO: isos[li - 1], prevLabel: labels[li - 1],
    decisions: decisions[li], prevDecisions: decisions[li - 1],
    attendanceByService: { "8:30 AM": attendanceByService["8:30 AM"][li], "10:00 AM": attendanceByService["10:00 AM"][li], "11:30 AM": attendanceByService["11:30 AM"][li], "1:00 PM": attendanceByService["1:00 PM"][li] },
    kidsByService: { "8:30 AM": kidsCountByService["8:30 AM"][li], "10:00 AM": kidsCountByService["10:00 AM"][li], "11:30 AM": kidsCountByService["11:30 AM"][li], "1:00 PM": kidsCountByService["1:00 PM"][li] },
    kidsRoomsByService: {
      "10:00 AM": [
        { name: "01 Crawlers", count: 11, capacity: 12, pct: 92 },
        { name: "02 Walkers", count: 15, capacity: 16, pct: 94 },
        { name: "03 Pre-K & K", count: 22, capacity: 24, pct: 92 },
        { name: "04 Elem", count: 32, capacity: 35, pct: 91 },
      ],
      "11:30 AM": [
        { name: "01 Crawlers", count: 8, capacity: 12, pct: 67 },
        { name: "02 Walkers", count: 11, capacity: 16, pct: 69 },
        { name: "03 Pre-K & K", count: 18, capacity: 24, pct: 75 },
        { name: "04 Elem", count: 26, capacity: 35, pct: 74 },
        { name: "05 J High", count: 20, capacity: 25, pct: 80 },
      ],
    },
    kidsVolunteerRoomsByService: { "10:00 AM": [{ name: "KUEST Team", count: 14 }] },
    volunteersConfirmed: uniqueVolunteers[li], volunteersScheduledUnique: uniqueVolunteers[li] + 14,
    prevVolunteersConfirmed: uniqueVolunteers[li - 1], rollingAvgVolunteers: uniqueVolunteers[li] - 3,
    positionsScheduled: scheduled[li], positionsConfirmed: confirmed[li], positionsDeclined: declined[li],
    positionsBlocked: blocked[li], positionsUnconfirmed: unconfirmed[li],
    fillRate: Math.round((confirmed[li] / (confirmed[li] + unconfirmed[li])) * 100),
    rawConfirmRate: Math.round((confirmed[li] / scheduled[li]) * 100),
    declineRate: Math.round((declined[li] / scheduled[li]) * 100),
    firstTimersConfirmed: 2,
    firstTimerNames: [
      { name: "Taylor Morgan", pid: "5001", status: "C", serviceTime: "10:00 AM", sundayISO: isos[li], returnedCount: 0, returnedTeams: [] },
      { name: "Samira Patel", pid: "5002", status: "C", serviceTime: "11:30 AM", sundayISO: isos[li], returnedCount: 1, returnedTeams: ["Host Team"] },
    ],
    multiServers: [
      { pid: "5010", name: "Chris Alvarez", appearances: 2, serviceTimeCount: 2, teams: ["Host Team", "City Kids"], serviceTimes: ["10:00 AM", "11:30 AM"], schedules: [] },
    ],
    multiServiceKids: [
      { pid: "6001", name: "Noah Rivera", serviceCount: 2, services: ["10:00 AM", "11:30 AM"] },
    ],
    newKidsFamilies: [
      { id: "h1", name: "Rivera Family", primaryPersonId: "6010", memberCount: 4, hasChild: true, createdAt: new Date().toISOString(), members: [{ name: "Carlos Rivera", child: false }, { name: "Elena Rivera", child: false }, { name: "Noah Rivera", child: true }] },
    ],
    newAdultHouseholds: [
      { id: "h2", name: "Maya Lin", primaryPersonId: "6020", memberCount: 1, hasChild: false, createdAt: new Date().toISOString(), members: [{ name: "Maya Lin", child: false }] },
    ],
    teams: teamsSummary,
    completeness: { iso: isos[li], status: "complete", missingAdultServices: [], missingKidsHeadcounts: [], unansweredVolunteers: unconfirmed[li] },
  };

  return {
    version: 2,
    fetchedAt: new Date().toISOString(),
    weeks: N, grouping: "weekly", labels, isos,
    attendance, attendanceByService, decisions, kidsAttendance, kidsCountByService,
    kidsMissing: labels.map(() => false), atHome: labels.map(() => false),
    scheduled, confirmed, declined, blocked, unconfirmed, uniqueVolunteers, firstTimers,
    newKidsFamiliesCount: new Array(N).fill(2), newAdultHouseholdsCount: new Array(N).fill(3),
    selectedSunday: latestSunday, latestSunday, latestInPersonSunday: latestSunday, pendingSunday: null, sundays,
    recentWeeksLabels: labels.slice(-8), recentWeeksISOs: isos.slice(-8),
    recentMultiServers: Array.from({ length: 8 }, () => latestSunday.multiServers),
    recentMultiServiceKids: Array.from({ length: 8 }, () => latestSunday.multiServiceKids),
    recentNewKidsFamilies: Array.from({ length: 8 }, () => latestSunday.newKidsFamilies),
    recentNewAdultHouseholds: Array.from({ length: 8 }, () => latestSunday.newAdultHouseholds),
    recentFirstTimers: Array.from({ length: 8 }, () => latestSunday.firstTimerNames),
    recentKidsRoomBreakdown, recentKidsVolBreakdown: {},
    burnoutWatch: [{ pid: "5010", name: "Chris Alvarez", weeksMulti: 3, teams: ["Host Team", "City Kids"], dates: labels.slice(-3) }],
    lapsedKids: [{ pid: "6005", name: "Liam Brooks", priorVisits: 5, lastSeenLabel: labels[N - 6], lastSeenISO: isos[N - 6], weeksAbsent: 5 }],
    atRiskVolunteers: [{ pid: "5020", name: "Jamie Chen", teams: ["Outdoor + Parking Team"], primaryLeader: "Devon Carter", lastServeLabel: labels[N - 5], lastServeISO: isos[N - 5], priorServes: 6, weeksMissing: 4 }],
    disengagingVolunteers: [{ pid: "5020", name: "Jamie Chen", teams: ["Outdoor + Parking Team"], primaryLeader: "Devon Carter", lastServeDate: isos[N - 5], lastServeLabel: labels[N - 5], daysAgo: 35, totalServes: 6 }],
    volunteerProfiles: [
      { name: "Chris Alvarez", pid: "5010", teams: ["Host Team", "City Kids"], primaryLeader: "Jordan Ellis", totalConfirmed: 14, totalScheduled: 15, lastServeWi: li, confirmedByWeek: new Array(N).fill(1), scheduledByWeek: new Array(N).fill(1), declinedByWeek: new Array(N).fill(0) },
      { name: "Jamie Chen", pid: "5020", teams: ["Outdoor + Parking Team"], primaryLeader: "Devon Carter", totalConfirmed: 6, totalScheduled: 6, lastServeWi: N - 5, confirmedByWeek: [1,1,1,1,1,1,0,0,0,0,0,0], scheduledByWeek: [1,1,1,1,1,1,0,0,0,0,0,0], declinedByWeek: new Array(N).fill(0) },
    ],
    teamsSummary,
    quarterLabels: ["Q1", "Q2", "Q3", "Q4"],
    config: {
      churchName: "City Church Chicago (Demo)",
      serviceTimes: ["8:30 AM", "10:00 AM", "11:30 AM", "1:00 PM"],
      kidsRoomCapacities: { "01 Crawlers": 12, "02 Walkers": 16, "03 Pre-K & K": 24, "04 Elem": 35, "05 J High": 25 },
      capacitiesConfigured: false,
      kidsVolunteerRooms: ["KUEST Team"],
      teamCategories: { Worship: ["Worship Band"], "City Kids": ["City Kids"], "Guest Services": ["Host Team", "Outdoor + Parking Team"] },
      shadowTeams: ["Host Team", "City Kids", "Live Planted Team", "First Impressions Team", "Worship Band", "Outdoor + Parking Team"],
      lifeGroupHealthyMin: 5, lifeGroupHealthyMax: 25,
    },
  };
}

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");

const { assertPcoReadOnly, normalizePcoPath } = require("../src/pco");
const {
  formatLocalISO,
  daysUntilBirthday,
  turningAgeForBirthday,
  buildWeeklyBuckets,
  bucketIndexFor,
  parseLocalDate,
} = require("../src/dates");
const { createStore } = require("../src/store");
const {
  deduplicateHeadcounts,
  roomHeadcountFromCheckins,
  detectLifeGroupSeason,
  detectLifeGroupDemographic,
  sliceCanonicalData,
} = require("../src/sync");
const { verifyPcoSignature, handlePrayerDelivery } = require("../src/webhooks");
const { applyCorsHeaders } = require("../src/auth");
const { renderSundayReportHtml, renderCityKidsReportHtml } = require("../src/reports");
const { handleChatQuestion } = require("../src/assistant");
const { DEFAULT_CHURCH_CONFIG, expectedServicesForDate } = require("../src/config");

// ── 1. Read-Only Guard ───────────────────────────────────────────────────────
test("PCO read-only guard refuses all non-GET methods and non-PCO hosts", () => {
  assert.doesNotThrow(() => assertPcoReadOnly("GET", "/people/v2/people"));
  for (const m of ["POST", "PATCH", "PUT", "DELETE"]) {
    assert.throws(() => assertPcoReadOnly(m, "/people/v2/people"), /read-only/i);
  }
  assert.equal(normalizePcoPath("https://api.planningcenteronline.com/groups/v2/groups?per_page=10"), "/groups/v2/groups?per_page=10");
  assert.throws(() => normalizePcoPath("https://evil.example.com/groups/v2/groups"), /non-PCO/i);
});

// ── 2. Timezone-Safe Dates & Birthday Turning Age ────────────────────────────
test("Dates handle America/Chicago evening without UTC rollover & Dec->Jan birthday wrap", () => {
  // 11:30 PM Chicago time on Dec 12 = 05:30 AM UTC on Dec 13
  const lateNightCT = new Date("2026-12-13T05:30:00Z");
  assert.equal(formatLocalISO(lateNightCT, "America/Chicago"), "2026-12-12");

  // On Dec 28, 2026, someone born 1995-01-02 turns 32 (not 31!) in 5 days
  const dec28 = new Date("2026-12-28T18:00:00Z");
  const d = daysUntilBirthday(1, 2, dec28, "America/Chicago");
  assert.equal(d.daysUntil, 5);
  assert.equal(d.nextYear, 2027);
  assert.equal(turningAgeForBirthday("1995-01-02", dec28, "America/Chicago"), 32);

  // Weekly buckets align Sun-Sat
  const { buckets } = buildWeeklyBuckets(4, new Date("2026-12-12T18:00:00Z"), "America/Chicago");
  assert.equal(buckets.length, 4);
  assert.equal(buckets[3].iso, "2026-12-06");
  assert.equal(bucketIndexFor(parseLocalDate("2026-12-06"), buckets), 3);
});

// ── 3. Persistent SQLite Store ───────────────────────────────────────────────
test("SQLite store persists cache, FT assignments, follow-up actions, sessions, prayer dedup, and audit", () => {
  const store = createStore({ memory: true, legacyFTFile: null });
  assert.equal(store.backend, "sqlite");

  store.setCache("test_key", { hello: 42 });
  assert.deepEqual(store.getCache("test_key").payload, { hello: 42 });

  store.setFTAssignment("123_2026-12-06", "Host Team");
  assert.equal(store.getFTAssignments()["123_2026-12-06"], "Host Team");

  store.setFollowUpAction("quiet_vol:55", { status: "done", actor: "Kenny", note: "Texted" });
  assert.equal(store.getFollowUpActions()["quiet_vol:55"].status, "done");
  store.setFollowUpAction("quiet_vol:55", { status: "open" });
  assert.equal(store.getFollowUpActions()["quiet_vol:55"], undefined);

  store.createSession("tok123", { email: "kenny@ccc.org", role: "admin" }, 60000);
  assert.equal(store.getSession("tok123").role, "admin");
  store.deleteSession("tok123");
  assert.equal(store.getSession("tok123"), null);

  assert.equal(store.hasPrayerSeen("999"), false);
  store.markPrayerSeen("999");
  assert.equal(store.hasPrayerSeen("999"), true);
  store.unmarkPrayerSeen("999");
  assert.equal(store.hasPrayerSeen("999"), false);

  store.logAudit({ actor: "kenny", role: "admin", action: "test", detail: "ok" });
  assert.equal(store.getAuditLog(5).length, 1);
  store.close();
});

// ── 4. Headcount Dedup, Life Group Season/Tags & Canonical Slicing ───────────
test("Headcount deduplication keeps latest record per (event_time, attendance_type)", () => {
  const list = [
    { id: "1", attributes: { total: 50, created_at: "2026-12-06T15:00:00Z" }, relationships: { event_time: { data: { id: "et1" } }, attendance_type: { data: { id: "at1" } } } },
    { id: "2", attributes: { total: 42, created_at: "2026-12-06T15:10:00Z" }, relationships: { event_time: { data: { id: "et1" } }, attendance_type: { data: { id: "at1" } } } },
    { id: "3", attributes: { total: 18, created_at: "2026-12-06T15:05:00Z" }, relationships: { event_time: { data: { id: "et1" } }, attendance_type: { data: { id: "at2" } } } },
  ];
  const deduped = deduplicateHeadcounts(list);
  assert.equal(deduped.length, 2);
  const at1 = deduped.find(x => x.relationships.attendance_type.data.id === "at1");
  assert.equal(at1.attributes.total, 42);
});

test("Life Group season detection is year-aware and uses tags for demographic", () => {
  const g1 = detectLifeGroupSeason({ name: "Men's Study | Oct-Dec", createdAt: "2026-09-15" });
  assert.equal(g1.label, "Fall 2026");
  assert.equal(g1.startYearMonth, "2026-10");

  const g2 = detectLifeGroupSeason({ name: "Women's Bible Study | Jan-Mar", createdAt: "2026-11-20" });
  assert.equal(g2.label, "Winter 2027");
  assert.equal(g2.startYearMonth, "2027-01");

  assert.equal(detectLifeGroupDemographic("Tuesday Dinner", ["Women"]), "Women");
  assert.equal(detectLifeGroupDemographic("Men of City", []), "Men");
});

test("Canonical slicing preserves single-Sunday accuracy even in 52-week monthly_avg mode", () => {
  const { buckets, labels, isos } = buildWeeklyBuckets(52, new Date("2026-12-12T18:00:00Z"), "America/Chicago");
  const N = buckets.length;
  const canonical = {
    version: 2,
    fetchedAt: new Date().toISOString(),
    weeks: N,
    labels,
    isos,
    fullLabels: buckets.map(b => b.fullLabel),
    attendance: new Array(N).fill(1000),
    attendanceByService: { "10:00 AM": new Array(N).fill(1000) },
    decisions: new Array(N).fill(5),
    decisionsBreakdown: {},
    kidsAttendance: new Array(N).fill(150),
    kidsCheckinCounts: new Array(N).fill(170),
    kidsCheckinByService: { "10:00 AM": new Array(N).fill(170) },
    kidsRoomBreakdown: { "10:00 AM": { "04 Elem": new Array(N).fill(30) } },
    kidsVolunteerRoomBreakdown: { "10:00 AM": { "KUEST Team": new Array(N).fill(12) } },
    uniqueKids: new Array(N).fill(160),
    weeklyMultiServiceKids: Array.from({ length: N }, () => []),
    lapsedKids: [],
    scheduled: new Array(N).fill(120),
    confirmed: new Array(N).fill(100),
    declined: new Array(N).fill(10),
    blocked: new Array(N).fill(0),
    unconfirmed: new Array(N).fill(10),
    uniqueVolunteers: new Array(N).fill(90),
    uniqueScheduledVolunteers: new Array(N).fill(105),
    firstTimers: new Array(N).fill(2),
    firstTimerNames: Array.from({ length: N }, () => []),
    weeklyMultiServers: Array.from({ length: N }, () => []),
    burnoutWatch: [],
    volunteerProfiles: [],
    atRiskVolunteers: [],
    disengagingVolunteers: [],
    teamsWeekly: [],
    teamMemberDetails: {},
    teamLeadersByName: {},
    teamByServiceTimeCountByWeek: Array.from({ length: N }, () => ({})),
    newKidsFamiliesByWeek: Array.from({ length: N }, () => []),
    newKidsFamiliesCount: new Array(N).fill(3),
    newAdultHouseholdsByWeek: Array.from({ length: N }, () => []),
    newAdultHouseholdsCount: new Array(N).fill(4),
    completenessByWeek: isos.map(iso => ({ iso, status: "complete", missingAdultServices: [], missingKidsHeadcounts: [] })),
  };

  // Put Easter spike on 2026-04-05
  const easterIdx = isos.indexOf("2026-04-05");
  assert.ok(easterIdx >= 0, "Easter 2026 should be in 52-week window");
  canonical.attendance[easterIdx] = 1850;
  canonical.kidsRoomBreakdown["10:00 AM"]["04 Elem"][easterIdx] = 55;

  const sliced52 = sliceCanonicalData(canonical, { weeks: 52, mode: "monthly_avg" }, DEFAULT_CHURCH_CONFIG);
  assert.equal(sliced52.grouping, "monthly_avg");
  // Monthly avg should be ~1000 per Sunday, NOT 4000-5000!
  assert.equal(sliced52.attendance[sliced52.attendance.length - 1], 1000);
  // latestSunday is still one exact Sunday; its total already includes kids, who come from room counts (150), not check-ins
  assert.equal(sliced52.latestSunday.attendance, 1000);
  assert.equal(sliced52.latestSunday.kids, 150);
  assert.equal(sliced52.latestSunday.adults, 850);

  // Easter Report finds actual April 5, 2026 (1850) — NOT last Sunday (1000)!
  const easterHtml = renderSundayReportHtml(canonical, DEFAULT_CHURCH_CONFIG, { dateISO: "2026-04-05", titleOverride: "Easter Sunday Report" });
  assert.ok(easterHtml.includes("1,850"), "Easter report must show actual Easter adult attendance");

  // City Kids YTD Report shows true weekly peak (55), not a diluted monthly average
  const ckHtml = renderCityKidsReportHtml(canonical, { members: [] }, DEFAULT_CHURCH_CONFIG, 2026);
  assert.ok(ckHtml.includes(">55 "), "City Kids report must show true single-Sunday high (55)");
});

// ── 5. Prayer Card Webhook Middleware (Render) ───────────────────────────────
test("Prayer webhook verifies HMAC, posts Ask/Thank God to Slack, skips empty cards, and deduplicates in SQLite", async () => {
  const secret = "test-webhook-secret";
  const raw = Buffer.from(JSON.stringify({ hello: "world" }));
  const goodSig = crypto.createHmac("sha256", secret).update(raw).digest("hex");
  assert.equal(verifyPcoSignature(raw, goodSig, secret), true);
  assert.equal(verifyPcoSignature(raw, "bad-signature", secret), false);

  const store = createStore({ memory: true, legacyFTFile: null });
  const posted = [];
  const fakeSlack = async (url, msg) => { posted.push({ url, msg }); };
  const fakePco = async path => {
    if (path.includes("/people/p1/emails")) {
      return { status: 200, body: { data: [
        { attributes: { address: "old@example.com", primary: false } },
        { attributes: { address: "grace+church@example.com", primary: true } },
      ] } };
    }
    if (path.includes("/1001?")) {
      return {
        status: 200,
        body: {
          data: { id: "1001", attributes: { created_at: "2026-12-06T16:00:00Z" } },
          included: [
            { type: "Person", id: "p1", attributes: { name: "Grace <Test>" } },
            { type: "FormSubmissionValue", attributes: { display_value: "Pray for healing" }, relationships: { form_field: { data: { id: "4186658" } } } },
          ],
        },
      };
    }
    return { status: 200, body: { data: { id: "1002", attributes: {} }, included: [] } };
  };

  const makeDelivery = id => ({
    attributes: {
      name: "people.v2.events.form_submission.created",
      payload: JSON.stringify({ data: { id, relationships: { form: { data: { id: "534490" } } } } }),
    },
  });

  // 1) Non-empty card posts once
  const r1 = await handlePrayerDelivery(makeDelivery("1001"), { store, pcoFetch: fakePco, postToSlack: fakeSlack, slackWebhookUrl: "https://hooks.slack.com/test", prayerFormIds: ["534490"] });
  assert.equal(r1, "posted");
  assert.equal(posted.length, 1);
  assert.ok(posted[0].msg.blocks[0].text.text.includes("Grace &lt;Test&gt;"));

  // Card carries the primary email as a mail link
  assert.ok(JSON.stringify(posted[0].msg.blocks).includes("✉️ <mailto:grace%2Bchurch@example.com|grace+church@example.com>"));

  // A failed email lookup still posts the card, without the email
  const emailDown = async path => { if (path.includes("/emails")) throw new Error("down"); return fakePco("/1001?"); };
  const rDown = await handlePrayerDelivery(makeDelivery("1003"), { store, pcoFetch: emailDown, postToSlack: fakeSlack, slackWebhookUrl: "https://hooks.slack.com/test", prayerFormIds: ["534490"] });
  assert.equal(rDown, "posted");
  assert.ok(!JSON.stringify(posted.pop().msg.blocks).includes("mailto:"));

  // 2) Duplicate delivery is suppressed via SQLite
  const r2 = await handlePrayerDelivery(makeDelivery("1001"), { store, pcoFetch: fakePco, postToSlack: fakeSlack, slackWebhookUrl: "https://hooks.slack.com/test", prayerFormIds: ["534490"] });
  assert.equal(r2, "duplicate");
  assert.equal(posted.length, 1);

  // 3) Empty Connect Card is skipped
  const r3 = await handlePrayerDelivery(makeDelivery("1002"), { store, pcoFetch: fakePco, postToSlack: fakeSlack, slackWebhookUrl: "https://hooks.slack.com/test", prayerFormIds: ["534490"] });
  assert.equal(r3, "no-prayer-content");
  assert.equal(posted.length, 1);
  store.close();
});

test("Life Group Pastoral Reports post every answer in order to their own channel, only when configured", async () => {
  const store = createStore({ memory: true, legacyFTFile: null });
  const posted = [];
  const value = (id, v) => ({ type: "FormSubmissionValue", attributes: { display_value: v }, relationships: { form_field: { data: { id } } } });
  const deps = {
    store,
    slackWebhookUrl: "https://hooks.slack.com/prayer",
    lgSlackWebhookUrl: "https://hooks.slack.com/lg",
    postToSlack: async (url, msg) => { posted.push({ url, msg }); },
    pcoFetch: async path => path.includes("/emails")
      ? { status: 200, body: { data: [{ attributes: { address: "leader@example.com", primary: true } }] } }
      : { status: 200, body: { data: { id: "2001", attributes: {} }, included: [
          { type: "Person", id: "p2", attributes: { name: "Leader" } },
          value("9136862", "A baptism"), value("9136863", "Most weeks"),
        ] } },
  };
  const delivery = { attributes: {
    name: "people.v2.events.form_submission.created",
    payload: { data: { id: "2001", relationships: { form: { data: { id: "1155111" } } } } },
  } };
  assert.equal(await handlePrayerDelivery(delivery, { ...deps, lgSlackWebhookUrl: null }), "other-form");
  assert.equal(await handlePrayerDelivery(delivery, deps), "posted-lg-report");
  assert.equal(await handlePrayerDelivery(delivery, deps), "duplicate");
  assert.equal(posted.length, 1);
  assert.equal(posted[0].url, "https://hooks.slack.com/lg");
  const text = JSON.stringify(posted[0].msg.blocks);
  assert.ok(text.indexOf("Most weeks") < text.indexOf("A baptism"));
  assert.ok(text.includes("leader@example.com"));
  store.close();
});

// ── 6. CORS Security & Report XSS Escaping ───────────────────────────────────
test("CORS strictly rejects foreign origins and reports escape HTML", () => {
  const makeRes = () => {
    const headers = {};
    return { setHeader: (k, v) => { headers[k] = v; }, headers };
  };
  const rEvil = makeRes();
  applyCorsHeaders({ headers: { origin: "https://evil.com", host: "ccc.onrender.com" } }, rEvil);
  assert.equal(rEvil.headers["Access-Control-Allow-Origin"], undefined);

  const rSame = makeRes();
  applyCorsHeaders({ headers: { origin: "https://ccc.onrender.com", host: "ccc.onrender.com" } }, rSame);
  assert.equal(rSame.headers["Access-Control-Allow-Origin"], "https://ccc.onrender.com");

  const { buckets, labels, isos } = buildWeeklyBuckets(2, new Date("2026-12-12T18:00:00Z"), "America/Chicago");
  const xssCanonical = {
    isos, labels, fullLabels: buckets.map(b => b.fullLabel),
    attendance: [100, 120], attendanceByService: { "10:00 AM": [100, 120] },
    uniqueKids: [20, 25], kidsCheckinCounts: [20, 25], kidsAttendance: [20, 25], kidsRoomBreakdown: {},
    decisions: [1, 2], uniqueVolunteers: [10, 12], newKidsFamiliesCount: [1, 1],
    firstTimerNames: [[], [{ name: "<script>alert(1)</script>", status: "C", serviceTime: "10:00 AM" }]],
    teamByServiceTimeCountByWeek: [{}, {}],
    completenessByWeek: [{}, {}],
  };
  const html = renderSundayReportHtml(xssCanonical, DEFAULT_CHURCH_CONFIG);
  assert.ok(!html.includes("<script>alert(1)</script>"), "Report must escape HTML in names");
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
});

// ── 7. Assistant Access Tiers & Audit ────────────────────────────────────────
test("Data assistant enforces staff aggregate tier vs admin tier and logs audit trail", async () => {
  const store = createStore({ memory: true, legacyFTFile: null });
  const mockView = {
    latestSunday: { iso: "2026-12-06", fullLabel: "Sun, Dec 6, 2026", attendance: 1100, kids: 150, adults: 950, atHome: false, decisions: 4, volunteersConfirmed: 85, fillRate: 92, completeness: {} },
    teamsSummary: [{ name: "Host Team", category: "Guest Services", leaders: [{ name: "Jordan Ellis" }], members: 25, health: 88, fillRate: 95 }],
    disengagingVolunteers: [{ name: "Secret Person", teams: ["Host Team"], lastServeLabel: "Oct 1", daysAgo: 60, primaryLeader: "Jordan Ellis" }],
    atRiskVolunteers: [], burnoutWatch: [], lapsedKids: [], sundays: [],
  };

  const staffRes = await handleChatQuestion("Who leads Host Team?", { view: mockView, user: { name: "Staff", role: "staff" }, store });
  assert.ok(!staffRes.answer.includes("Jordan Ellis"), "Staff tier must not expose leader names");

  const adminRes = await handleChatQuestion("Who leads Host Team?", { view: mockView, user: { name: "Kenny", role: "admin" }, store });
  assert.ok(adminRes.answer.includes("Jordan Ellis"), "Admin tier sees leader names");

  const logs = store.getAuditLog(10);
  assert.equal(logs.length, 2);
  store.close();
});

// ── 8. Discontinued 1:00 PM Service Schedule Completeness ────────────────────
test("1:00 PM service is expected in Spring 2026 but NOT flagged missing after Summer 2026 while preserving historical totals", () => {
  assert.deepEqual(expectedServicesForDate("2026-03-15", DEFAULT_CHURCH_CONFIG), ["9:00 AM", "10:30 AM", "12:30 PM"]);
  assert.deepEqual(expectedServicesForDate("2026-04-05", DEFAULT_CHURCH_CONFIG), ["8:30 AM", "10:00 AM", "11:30 AM", "1:00 PM"]);
  assert.deepEqual(expectedServicesForDate("2026-12-06", DEFAULT_CHURCH_CONFIG), ["8:30 AM", "10:00 AM", "11:30 AM"]);

  const { buckets, labels, isos } = buildWeeklyBuckets(52, new Date("2026-12-12T18:00:00Z"), "America/Chicago");
  const N = buckets.length;
  const att830 = new Array(N).fill(280);
  const att1000 = new Array(N).fill(450);
  const att1130 = new Array(N).fill(390);
  const att100 = new Array(N).fill(0);
  const easterIdx = isos.indexOf("2026-04-05");
  att100[easterIdx] = 350; // historical 1 PM service still counted!
  const totals = isos.map((_, i) => att830[i] + att1000[i] + att1130[i] + att100[i]);

  const canonical = {
    version: 2, fetchedAt: new Date().toISOString(), weeks: N, labels, isos,
    fullLabels: buckets.map(b => b.fullLabel),
    attendance: totals,
    attendanceByService: { "8:30 AM": att830, "10:00 AM": att1000, "11:30 AM": att1130, "1:00 PM": att100 },
    decisions: new Array(N).fill(3), decisionsBreakdown: {},
    kidsAttendance: new Array(N).fill(80), kidsCheckinCounts: new Array(N).fill(85),
    kidsCheckinByService: { "8:30 AM": new Array(N).fill(20), "10:00 AM": new Array(N).fill(35), "11:30 AM": new Array(N).fill(30) },
    kidsRoomBreakdown: {}, kidsVolunteerRoomBreakdown: {},
    uniqueKids: new Array(N).fill(80), weeklyMultiServiceKids: Array.from({ length: N }, () => []), lapsedKids: [],
    scheduled: new Array(N).fill(100), confirmed: new Array(N).fill(90), declined: new Array(N).fill(5),
    blocked: new Array(N).fill(0), unconfirmed: new Array(N).fill(5),
    uniqueVolunteers: new Array(N).fill(85), uniqueScheduledVolunteers: new Array(N).fill(95),
    firstTimers: new Array(N).fill(1), firstTimerNames: Array.from({ length: N }, () => []),
    weeklyMultiServers: Array.from({ length: N }, () => []), burnoutWatch: [],
    volunteerProfiles: [], atRiskVolunteers: [], disengagingVolunteers: [],
    teamsWeekly: [], teamMemberDetails: {}, teamLeadersByName: {},
    teamByServiceTimeCountByWeek: Array.from({ length: N }, () => ({})),
    newKidsFamiliesByWeek: Array.from({ length: N }, () => []), newKidsFamiliesCount: new Array(N).fill(2),
    newAdultHouseholdsByWeek: Array.from({ length: N }, () => []), newAdultHouseholdsCount: new Array(N).fill(1),
    completenessByWeek: isos.map(iso => ({ iso, status: "partial", missingAdultServices: ["1:00 PM"], missingKidsHeadcounts: ["1:00 PM"] })),
  };

  // Latest Sunday (Dec 6) must NOT flag 1:00 PM as missing!
  const decView = sliceCanonicalData(canonical, { weeks: 8, sundayISO: "2026-12-06" }, DEFAULT_CHURCH_CONFIG);
  assert.deepEqual(decView.selectedSunday.completeness.missingAdultServices, []);
  assert.deepEqual(decView.selectedSunday.completeness.missingKidsHeadcounts, []);
  assert.equal(decView.selectedSunday.completeness.status, "complete");

  // Historical Easter Sunday STILL includes 1:00 PM attendance (350) in its total!
  const easterView = sliceCanonicalData(canonical, { weeks: 52, sundayISO: "2026-04-05" }, DEFAULT_CHURCH_CONFIG);
  assert.equal(easterView.selectedSunday.attendanceByService["1:00 PM"], 350);
  assert.equal(easterView.selectedSunday.attendance, 280 + 450 + 390 + 350);
});

test("Special kids service check-ins become room headcounts, counting each child once", () => {
  const ci = (id, person, loc) => ({
    id,
    relationships: {
      person: { data: person ? { id: person } : null },
      locations: { data: loc ? [{ id: loc }] : [] },
    },
  });
  const included = [
    { type: "Location", id: "L1", attributes: { name: "Toddlers" } },
    { type: "Location", id: "L2", attributes: { name: "1st-5th Grade" } },
  ];
  const christmas = DEFAULT_CHURCH_CONFIG.specialKidsServices.find(s => s.iso === "2026-12-23");
  const out = roomHeadcountFromCheckins(
    [ci("1", "a", "L1"), ci("2", "b", "L2"), ci("3", "b", "L2"), ci("4", null, "L2"), ci("5", "c", null)],
    included,
    christmas.rooms
  );
  assert.deepEqual(out, { rooms: { "02 Walkers": 1, "04 Elem": 2, "No room": 1 }, total: 4 });
});

test("At-home Sundays show nobody and stay out of averages; missing kids room counts are not a zero", () => {
  const isos = ["2026-11-29", "2026-12-06", "2026-12-13", "2026-12-20", "2026-12-27"];
  const canonical = {
    isos, labels: isos, fullLabels: isos,
    attendance: [900, 1000, 1100, 1000, 0],
    attendanceByService: Object.fromEntries(["8:30 AM", "10:00 AM", "11:30 AM"].map(t => [t, [300, 300, 300, 300, 0]])),
    kidsAttendance: [80, 0, 90, 70, 0], kidsCheckinCounts: [95, 99, 110, 74, 0],
    kidsCheckinByService: { "10:00 AM": [95, 99, 110, 74, 0] },
    kidsRoomBreakdown: { "10:00 AM": { "04 Elem": [80, 0, 90, 70, 0] } }, kidsVolunteerRoomBreakdown: {},
    decisions: [1, 1, 1, 1, 0], uniqueVolunteers: [90, 90, 90, 90, 24], uniqueScheduledVolunteers: [90, 90, 90, 90, 24],
    scheduled: [1, 1, 1, 1, 1], confirmed: [1, 1, 1, 1, 1], declined: [0, 0, 0, 0, 0], blocked: [0, 0, 0, 0, 0], unconfirmed: [0, 0, 0, 0, 0],
    firstTimers: [0, 0, 0, 0, 0], firstTimerNames: [[], [], [], [], []],
    weeklyMultiServers: [[], [], [], [], []], weeklyMultiServiceKids: [[], [], [], [], []],
    newKidsFamiliesByWeek: [[], [], [], [], []], newKidsFamiliesCount: [0, 0, 0, 0, 0],
    newAdultHouseholdsByWeek: [[], [], [], [], []], newAdultHouseholdsCount: [0, 0, 0, 0, 0],
    teamByServiceTimeCountByWeek: [{}, {}, {}, {}, {}], completenessByWeek: [{}, {}, {}, {}, {}], teamsWeekly: [],
  };
  const view = sliceCanonicalData(canonical, { weeks: 5 }, DEFAULT_CHURCH_CONFIG);
  assert.equal(view.latestSunday.iso, "2026-12-27");
  assert.equal(view.latestSunday.atHome, true);
  assert.equal(view.latestSunday.attendance, 0);
  assert.equal(view.latestSunday.completeness.status, "at_home");
  assert.equal(view.latestInPersonSunday.iso, "2026-12-20");
  assert.equal(view.latestInPersonSunday.rollingAvgAttendance, 1000);
  assert.equal(view.latestInPersonSunday.kids, 70);
  assert.equal(view.latestInPersonSunday.rollingAvgKids, 85, "average skips the Sunday with no room counts");

  const dec6 = view.sundays.find(s => s.iso === "2026-12-06");
  assert.equal(dec6.kids, null, "check-ins never stand in for room counts");
  assert.equal(dec6.adults, null);

  const monthly = sliceCanonicalData(canonical, { weeks: 5, mode: "monthly_avg" }, DEFAULT_CHURCH_CONFIG);
  assert.equal(monthly.attendance[1], 1033, "December averages its three in-person Sundays");

  const html = renderSundayReportHtml(canonical, DEFAULT_CHURCH_CONFIG, { dateISO: "2026-12-27" });
  assert.ok(html.includes("At-home service"));
});

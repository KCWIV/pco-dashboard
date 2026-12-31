const http = require("http");
const fs = require("fs");
const path = require("path");

const {
  PORT,
  ROOT_DIR,
  SYNC_TTL_MS,
  SLOW_CACHE_TTL_MS,
  BIRTHDAY_TTL_MS,
  PRAYER_COUNT_TTL_MS,
  mergeChurchConfig,
} = require("./src/config");
const { createStore } = require("./src/store");
const { getCreds, setCreds, testCreds, pcoFetch } = require("./src/pco");
const {
  buildCanonicalData,
  sliceCanonicalData,
  syncLifeGroups,
  syncPeopleData,
  syncBirthdays,
  syncPrayerCount,
  syncCityKidsNewTeam,
} = require("./src/sync");
const {
  getAuthConfig,
  parseCookies,
  getClientIp,
  checkRateLimit,
  clearRateLimit,
  generateToken,
  applyCorsHeaders,
  getAuthenticatedUser,
  authenticateCredentials,
  buildSessionCookie,
  buildClearSessionCookie,
  renderLoginPage,
} = require("./src/auth");
const { handlePcoFormWebhook } = require("./src/webhooks");
const { serveComposePage } = require("./src/email-compose");
const {
  renderSundayReportHtml,
  renderCityKidsReportHtml,
  renderNewProfilesReportHtml,
} = require("./src/reports");
const { handleChatQuestion } = require("./src/assistant");

const store = createStore();
let progressClients = [];
let inFlightCanonical = null;
let inFlightLifeGroups = null;
let inFlightPeople = null;
let inFlightBirthdays = null;
let inFlightKidsTeam = null;

function getChurchConfig() {
  return mergeChurchConfig(store.getSettings());
}

function broadcast(msg) {
  const data = "data: " + JSON.stringify(msg) + "\n\n";
  progressClients.forEach(c => {
    try { c.write(data); } catch (e) {}
  });
}

function readJsonBody(req, maxBytes = 1e6) {
  return new Promise((resolve, reject) => {
    let body = "";
    let size = 0;
    req.on("data", chunk => {
      size += chunk.length;
      if (size > maxBytes) {
        req.destroy();
        reject(new Error("Payload too large"));
        return;
      }
      body += chunk;
    });
    req.on("end", () => {
      try { resolve(body ? JSON.parse(body) : {}); }
      catch (e) { reject(new Error("Invalid JSON body")); }
    });
    req.on("error", reject);
  });
}

function sendJson(res, code, obj) {
  res.writeHead(code, { "Content-Type": "application/json" });
  res.end(JSON.stringify(obj));
}

// ── Shared single-flight Stale-While-Revalidate cache getters ────────────────
// If SQLite already has a valid snapshot, serve it IMMEDIATELY (<15ms) and
// refresh quietly in the background when past TTL. Only block on a true cold
// empty database or an explicit manual ?refresh=1 click!
async function getCanonicalData(forceRefresh = false) {
  const cached = store.getCache("canonical_52");
  const hasData = cached && cached.payload && cached.payload.version === 2 &&
    ((cached.payload.attendance || []).some(v => v > 0) || (cached.payload.scheduled || []).some(v => v > 0));
  const isFresh = hasData && (Date.now() - cached.ts) < SYNC_TTL_MS;

  if (!forceRefresh && isFresh) return cached.payload;

  const triggerSync = () => {
    if (!inFlightCanonical) {
      const cfg = getChurchConfig();
      inFlightCanonical = buildCanonicalData(cfg, broadcast)
        .then(payload => {
          store.setCache("canonical_52", payload);
          return payload;
        })
        .catch(e => {
          console.log("⚠ Background canonical sync failed:", e.message);
          throw e;
        })
        .finally(() => { inFlightCanonical = null; });
    }
    return inFlightCanonical;
  };

  if (!forceRefresh && hasData) {
    // Stale-while-revalidate: serve immediately, refresh quietly in background!
    triggerSync().catch(() => {});
    return cached.payload;
  }

  return triggerSync();
}

async function getLifeGroupsData(forceRefresh = false) {
  const cached = store.getCache("lifegroups");
  const hasData = !!(cached && cached.payload);
  const isFresh = hasData && (Date.now() - cached.ts) < SLOW_CACHE_TTL_MS;
  if (!forceRefresh && isFresh) return cached.payload;
  const trigger = () => {
    if (!inFlightLifeGroups) {
      const cfg = getChurchConfig();
      inFlightLifeGroups = syncLifeGroups(cfg)
        .then(payload => { store.setCache("lifegroups", payload); return payload; })
        .finally(() => { inFlightLifeGroups = null; });
    }
    return inFlightLifeGroups;
  };
  if (!forceRefresh && hasData) { trigger().catch(() => {}); return cached.payload; }
  return trigger();
}

async function getPeopleData(forceRefresh = false) {
  const cached = store.getCache("people");
  const hasData = !!(cached && cached.payload);
  const isFresh = hasData && (Date.now() - cached.ts) < SLOW_CACHE_TTL_MS;
  if (!forceRefresh && isFresh) return cached.payload;
  const trigger = () => {
    if (!inFlightPeople) {
      const cfg = getChurchConfig();
      inFlightPeople = syncPeopleData(cfg)
        .then(payload => { store.setCache("people", payload); return payload; })
        .finally(() => { inFlightPeople = null; });
    }
    return inFlightPeople;
  };
  if (!forceRefresh && hasData) { trigger().catch(() => {}); return cached.payload; }
  return trigger();
}

async function getBirthdaysData(forceRefresh = false) {
  const cached = store.getCache("birthdays");
  const hasData = !!(cached && cached.payload);
  const isFresh = hasData && (Date.now() - cached.ts) < BIRTHDAY_TTL_MS;
  if (!forceRefresh && isFresh) return cached.payload;
  const trigger = () => {
    if (!inFlightBirthdays) {
      const cfg = getChurchConfig();
      inFlightBirthdays = (async () => {
        const canonical = (store.getCache("canonical_52") || {}).payload || null;
        const lg = (store.getCache("lifegroups") || {}).payload || null;
        const payload = await syncBirthdays(cfg, canonical, lg);
        store.setCache("birthdays", payload);
        return payload;
      })().finally(() => { inFlightBirthdays = null; });
    }
    return inFlightBirthdays;
  };
  if (!forceRefresh && hasData) { trigger().catch(() => {}); return cached.payload; }
  return trigger();
}

async function getCityKidsTeamData(forceRefresh = false) {
  const cached = store.getCache("citykids_team");
  const TTL = 4 * 60 * 60 * 1000;
  if (!forceRefresh && cached && cached.payload && (Date.now() - cached.ts) < TTL) {
    return cached.payload;
  }
  if (!inFlightKidsTeam) {
    const cfg = getChurchConfig();
    inFlightKidsTeam = syncCityKidsNewTeam(cfg, (store.getCache("canonical_52") || {}).payload)
      .then(payload => {
        store.setCache("citykids_team", payload);
        return payload;
      })
      .finally(() => { inFlightKidsTeam = null; });
  }
  return inFlightKidsTeam;
}

async function getPrayerCountData(forceRefresh = false) {
  const cached = store.getCache("prayer_count");
  if (!forceRefresh && cached && cached.payload && (Date.now() - cached.ts) < PRAYER_COUNT_TTL_MS) {
    return cached.payload;
  }
  const payload = await syncPrayerCount(getChurchConfig());
  store.setCache("prayer_count", payload);
  return payload;
}

// ── Background Cache Warmup (Single 52-week sync, then secondary caches) ────
let warmupRunning = false;
async function runBackgroundWarmup(force = false) {
  if (!getCreds() || warmupRunning) return;
  warmupRunning = true;
  try {
    store.pruneSessions();
    await getCanonicalData(force);
    await Promise.allSettled([
      getPeopleData(force),
      getLifeGroupsData(force),
      getPrayerCountData(force),
    ]);
    // Birthdays & City Kids team run after canonical + life groups so cross-referencing works
    await getBirthdaysData(force).catch(e => console.log("⚠ Birthdays warm error:", e.message));
    await getCityKidsTeamData(force).catch(e => console.log("⚠ City Kids team warm error:", e.message));
  } catch (e) {
    console.log("⚠ Background warmup error:", e.message);
  } finally {
    warmupRunning = false;
  }
}

// ── HTTP Server ──────────────────────────────────────────────────────────────
const server = http.createServer(async (req, res) => {
  const parsed = new URL(req.url, "http://localhost");
  const pathname = parsed.pathname;

  applyCorsHeaders(req, res);
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    return res.end();
  }

  // ── 1. PCO Prayer Card Webhook (MUST stay before staff login for Render!) ──
  if (req.method === "POST" && pathname === "/webhooks/pco/form-submission") {
    return handlePcoFormWebhook(req, res, {
      store,
      onPosted: () => store.clearCache("prayer_count"),
    });
  }

  // Opens Gmail from the button on older Slack cards (public: Slack users may not be signed in)
  if (req.method === "GET" && pathname === "/email-compose") return serveComposePage(res);

  // ── 2. Staff Authentication ────────────────────────────────────────────────
  if (req.method === "POST" && pathname === "/login") {
    const ip = getClientIp(req);
    const rl = checkRateLimit(ip);
    if (!rl.allowed) {
      return sendJson(res, 429, { error: "Too many sign-in attempts. Try again in " + rl.retryAfterSec + "s." });
    }
    try {
      const body = await readJsonBody(req, 16384);
      const user = authenticateCredentials(body);
      if (!user) {
        return sendJson(res, 401, { error: "Incorrect email or password" });
      }
      clearRateLimit(ip);
      const token = generateToken();
      store.createSession(token, user);
      store.logAudit({ actor: user.email || user.name, role: user.role, action: "login", detail: ip });
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Set-Cookie": buildSessionCookie(token, req),
      });
      return res.end(JSON.stringify({ ok: true, user }));
    } catch (e) {
      return sendJson(res, 400, { error: e.message });
    }
  }

  if (req.method === "GET" && pathname === "/logout") {
    const cookies = parseCookies(req);
    if (cookies.session) store.deleteSession(cookies.session);
    res.writeHead(302, {
      "Set-Cookie": buildClearSessionCookie(req),
      Location: "/",
    });
    return res.end();
  }

  // Allow logo assets on login page
  const isPublicAsset = pathname === "/logo.png" || pathname === "/logo.svg";
  const user = getAuthenticatedUser(req, store);
  if (!user && !isPublicAsset) {
    if (pathname.startsWith("/data") || pathname.startsWith("/lifegroups") || pathname.startsWith("/people") || pathname.startsWith("/birthdays") || pathname === "/chat" || pathname === "/settings") {
      return sendJson(res, 401, { error: "Sign-in required" });
    }
    res.writeHead(200, { "Content-Type": "text/html" });
    return res.end(renderLoginPage(getChurchConfig().churchName));
  }

  // ── 3. Session & PCO Status ────────────────────────────────────────────────
  if (req.method === "GET" && pathname === "/me") {
    return sendJson(res, 200, { user, authMode: getAuthConfig().mode, storeBackend: store.backend });
  }

  if (req.method === "GET" && pathname === "/status") {
    const cached = store.getCache("canonical_52");
    return sendJson(res, 200, {
      authenticated: !!getCreds(),
      cacheWarm: !!(cached && cached.payload),
      lastSyncedAt: cached && cached.payload ? cached.payload.fetchedAt : null,
      storeBackend: store.backend,
      user,
    });
  }

  if (req.method === "POST" && pathname === "/auth") {
    try {
      const { appId, secret } = await readJsonBody(req, 16384);
      if (!appId || !secret) return sendJson(res, 400, { error: "Missing appId or secret" });
      await testCreds(appId, secret);
      setCreds({ appId, secret });
      store.clearCache();
      store.logAudit({ actor: user.email || user.name, role: user.role, action: "pco_connect", detail: "Updated PCO credentials" });
      runBackgroundWarmup(true);
      return sendJson(res, 200, { ok: true });
    } catch (e) {
      return sendJson(res, 401, { error: e.message });
    }
  }

  // ── 4. SSE Progress Stream ─────────────────────────────────────────────────
  if (req.method === "GET" && pathname === "/progress") {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
    res.write("data: " + JSON.stringify({ step: "Connected…", pct: 0 }) + "\n\n");
    progressClients.push(res);
    req.on("close", () => { progressClients = progressClients.filter(c => c !== res); });
    return;
  }

  // ── 5. Main Dashboard Data (Instant Slice from Canonical 52-Week Cache) ───
  if (req.method === "GET" && pathname === "/data") {
    if (!getCreds()) return sendJson(res, 401, { error: "No PCO credentials configured." });
    try {
      const force = parsed.searchParams.get("refresh") === "1";
      const reqWeeks = parseInt(parsed.searchParams.get("weeks"), 10) || 8;
      const mode = parsed.searchParams.get("mode") || undefined;
      const sundayISO = parsed.searchParams.get("sunday") || undefined;

      const canonical = await getCanonicalData(force);
      const sliced = sliceCanonicalData(canonical, { weeks: reqWeeks, mode, sundayISO }, getChurchConfig());
      broadcast({ step: "Ready", pct: 100 });
      return sendJson(res, 200, sliced);
    } catch (e) {
      return sendJson(res, 500, { error: e.message });
    }
  }

  // ── 6. Life Groups, People, Birthdays, Prayer Count, Person Profile ───────
  if (req.method === "GET" && pathname === "/lifegroups-data") {
    if (!getCreds()) return sendJson(res, 401, { error: "Not authenticated" });
    try {
      const payload = await getLifeGroupsData(parsed.searchParams.get("refresh") === "1");
      return sendJson(res, 200, payload);
    } catch (e) { return sendJson(res, 500, { error: e.message }); }
  }

  if (req.method === "GET" && pathname === "/lifegroup-detail") {
    if (!getCreds()) return sendJson(res, 401, { error: "Not authenticated" });
    const groupId = parsed.searchParams.get("id");
    if (!groupId || !/^\d+$/.test(groupId)) return sendJson(res, 400, { error: "Invalid group id" });
    try {
      const { pcoPaginate, pLimit } = require("./src/pco");
      const { data: memData, included: memIncl } = await pcoPaginate(
        "/groups/v2/groups/" + groupId + "/memberships?include=person&per_page=100&order=role,first_name",
        { maxPages: 10 }
      );
      const personMap = {};
      for (const inc of memIncl) if (inc.type === "Person") personMap[inc.id] = inc.attributes || {};
      const members = memData.map(m => {
        const pid = m.relationships && m.relationships.person && m.relationships.person.data && m.relationships.person.data.id;
        const p = pid ? (personMap[pid] || {}) : {};
        return {
          id: pid,
          firstName: p.first_name || "",
          lastName: p.last_name || "",
          avatarUrl: p.avatar_url || null,
          role: (m.attributes && m.attributes.role) || "member",
          joinedAt: m.attributes && m.attributes.joined_at ? m.attributes.joined_at.slice(0, 10) : null,
        };
      });

      const cutoff = new Date(Date.now() - 84 * 86400000);
      const { data: evtData } = await pcoPaginate(
        "/groups/v2/groups/" + groupId + "/events?per_page=50&order=-starts_at&filter=not_canceled",
        { maxPages: 3 }
      );
      const recentEvents = evtData
        .map(e => ({ id: e.id, name: (e.attributes || {}).name, date: (e.attributes || {}).starts_at ? e.attributes.starts_at.slice(0, 10) : null }))
        .filter(e => !e.date || new Date(e.date + "T12:00:00") >= cutoff)
        .slice(0, 12);

      const attendance = new Array(recentEvents.length);
      await pLimit(
        recentEvents.map((evt, i) => async () => {
          const att = { eventId: evt.id, date: evt.date, name: evt.name, attended: 0, absent: 0, records: [] };
          const { data: aData, included: aIncl } = await pcoPaginate(
            "/groups/v2/groups/" + groupId + "/events/" + evt.id + "/attendances?include=person&per_page=100",
            { maxPages: 5 }
          );
          const pMap = {};
          for (const inc of aIncl) if (inc.type === "Person") pMap[inc.id] = inc.attributes || {};
          for (const a of aData) {
            const pid = a.relationships && a.relationships.person && a.relationships.person.data && a.relationships.person.data.id;
            const p = pid ? (pMap[pid] || {}) : {};
            const didAttend = a.attributes && a.attributes.attended === true;
            if (didAttend) att.attended++; else att.absent++;
            att.records.push({ personId: pid, firstName: p.first_name || "", lastName: p.last_name || "", attended: didAttend });
          }
          attendance[i] = att;
        }),
        4
      );

      return sendJson(res, 200, {
        leaders: members.filter(m => m.role === "leader"),
        members: members.filter(m => m.role !== "leader"),
        attendance: attendance.filter(Boolean),
        totalMembers: members.length,
        pcoUrl: "https://groups.planningcenteronline.com/groups/" + groupId,
      });
    } catch (e) { return sendJson(res, 500, { error: e.message }); }
  }

  if (req.method === "GET" && pathname === "/people-data") {
    if (!getCreds()) return sendJson(res, 401, { error: "Not authenticated" });
    try {
      const payload = await getPeopleData(parsed.searchParams.get("refresh") === "1");
      return sendJson(res, 200, payload);
    } catch (e) { return sendJson(res, 500, { error: e.message }); }
  }

  if (req.method === "GET" && pathname === "/birthdays-data") {
    if (!getCreds()) return sendJson(res, 401, { error: "Not authenticated" });
    try {
      const payload = await getBirthdaysData(parsed.searchParams.get("refresh") === "1");
      return sendJson(res, 200, payload);
    } catch (e) { return sendJson(res, 500, { error: e.message }); }
  }

  if (req.method === "GET" && pathname === "/prayer-count") {
    if (!getCreds()) return sendJson(res, 200, { count: null, totalConnectCards: null });
    try {
      const payload = await getPrayerCountData(parsed.searchParams.get("refresh") === "1");
      return sendJson(res, 200, payload);
    } catch (e) { return sendJson(res, 200, { count: null, totalConnectCards: null }); }
  }

  if (req.method === "GET" && pathname === "/vol-person") {
    if (!getCreds()) return sendJson(res, 401, { error: "Not authenticated" });
    const personId = parsed.searchParams.get("id");
    if (!personId || !/^\d+$/.test(personId)) return sendJson(res, 400, { error: "Invalid person id" });
    try {
      const [personRes, defsRes] = await Promise.all([
        pcoFetch("/people/v2/people/" + personId + "?include=field_data&fields[Person]=first_name,last_name,birthdate,anniversary,created_at,membership,status,gender,marital_status"),
        pcoFetch("/people/v2/field_definitions?per_page=100&fields[FieldDefinition]=name,field_type"),
      ]);
      if (personRes.status !== 200) return sendJson(res, personRes.status, { error: "PCO returned " + personRes.status });
      const attrs = (personRes.body.data && personRes.body.data.attributes) || {};
      const defMap = {};
      for (const d of (defsRes.body && defsRes.body.data) || []) defMap[d.id] = (d.attributes && d.attributes.name) || d.id;
      const fieldData = (personRes.body.included || [])
        .filter(i => i.type === "FieldDatum")
        .map(f => {
          const defId = f.relationships && f.relationships.field_definition && f.relationships.field_definition.data && f.relationships.field_definition.data.id;
          return { name: defMap[defId] || null, value: (f.attributes && f.attributes.value) || null };
        })
        .filter(f => f.name && f.value);
      return sendJson(res, 200, {
        id: personId,
        pcoUrl: "https://people.planningcenteronline.com/people/AC" + personId,
        birthdate: attrs.birthdate || null,
        anniversary: attrs.anniversary || null,
        createdAt: attrs.created_at || null,
        membership: attrs.membership || null,
        gender: attrs.gender || null,
        maritalStatus: attrs.marital_status || null,
        fieldData,
      });
    } catch (e) { return sendJson(res, 500, { error: e.message }); }
  }

  // ── 7. Persistent Staff Workflow State (First-Timers, Care Inbox, Settings) ──
  if (req.method === "GET" && pathname === "/ft-assignments") {
    return sendJson(res, 200, store.getFTAssignments());
  }

  if (req.method === "POST" && pathname === "/ft-assignments") {
    try {
      const { key, team } = await readJsonBody(req, 16384);
      if (!key) return sendJson(res, 400, { error: "Missing key" });
      store.setFTAssignment(key, team || "");
      store.logAudit({ actor: user.email || user.name, role: user.role, action: "ft_assign", detail: key + " -> " + (team || "cleared") });
      return sendJson(res, 200, { ok: true, assignments: store.getFTAssignments() });
    } catch (e) { return sendJson(res, 400, { error: e.message }); }
  }

  if (req.method === "GET" && pathname === "/followups") {
    return sendJson(res, 200, store.getFollowUpActions());
  }

  if (req.method === "POST" && pathname === "/followups") {
    try {
      const { key, status, note, snoozeDays } = await readJsonBody(req, 16384);
      if (!key) return sendJson(res, 400, { error: "Missing key" });
      store.setFollowUpAction(key, {
        status: status || "done",
        note: note || "",
        actor: user.name || user.email || "Staff",
        snoozeDays: Number(snoozeDays) || 30,
      });
      store.logAudit({ actor: user.email || user.name, role: user.role, action: "followup_" + (status || "done"), detail: key });
      return sendJson(res, 200, { ok: true, actions: store.getFollowUpActions() });
    } catch (e) { return sendJson(res, 400, { error: e.message }); }
  }

  if (req.method === "GET" && pathname === "/settings") {
    return sendJson(res, 200, { config: getChurchConfig(), storeBackend: store.backend });
  }

  if (req.method === "POST" && pathname === "/settings") {
    if (user.role !== "admin") return sendJson(res, 403, { error: "Admin role required to edit settings" });
    try {
      const patch = await readJsonBody(req, 65536);
      store.saveSettings(patch);
      store.logAudit({ actor: user.email || user.name, role: user.role, action: "settings_update", detail: Object.keys(patch).join(", ") });
      return sendJson(res, 200, { ok: true, config: getChurchConfig() });
    } catch (e) { return sendJson(res, 400, { error: e.message }); }
  }

  if (req.method === "GET" && pathname === "/audit-log") {
    if (user.role !== "admin") return sendJson(res, 403, { error: "Admin role required" });
    return sendJson(res, 200, { entries: store.getAuditLog(100) });
  }

  // ── 8. "Ask the Dashboard" Data Assistant ──────────────────────────────────
  if (req.method === "POST" && pathname === "/chat") {
    try {
      const { question } = await readJsonBody(req, 16384);
      if (!question || !String(question).trim()) return sendJson(res, 400, { error: "Ask a question first." });
      const canonical = (store.getCache("canonical_52") || {}).payload || null;
      const view = canonical ? sliceCanonicalData(canonical, { weeks: 12 }, getChurchConfig()) : null;
      const lifegroups = (store.getCache("lifegroups") || {}).payload || null;
      const people = (store.getCache("people") || {}).payload || null;
      const birthdays = (store.getCache("birthdays") || {}).payload || null;
      const prayerCount = (store.getCache("prayer_count") || {}).payload || null;
      const result = await handleChatQuestion(question, { view, lifegroups, people, birthdays, prayerCount, user, store });
      return sendJson(res, 200, result);
    } catch (e) { return sendJson(res, 500, { error: e.message }); }
  }

  // ── 9. Unified Printable Reports ───────────────────────────────────────────
  if (req.method === "GET" && pathname === "/report") {
    if (!getCreds()) { res.writeHead(401); return res.end("Not authenticated — connect Planning Center first."); }
    try {
      const canonical = await getCanonicalData(false);
      const dateISO = parsed.searchParams.get("date") || null;
      const html = renderSundayReportHtml(canonical, getChurchConfig(), { dateISO });
      res.writeHead(200, { "Content-Type": "text/html" });
      return res.end(html);
    } catch (e) { res.writeHead(500); return res.end("Error generating report: " + e.message); }
  }

  if (req.method === "GET" && pathname === "/easter-report") {
    if (!getCreds()) { res.writeHead(401); return res.end("Not authenticated — connect Planning Center first."); }
    try {
      const canonical = await getCanonicalData(false);
      const html = renderSundayReportHtml(canonical, getChurchConfig(), {
        dateISO: "2026-04-05",
        titleOverride: "Easter Sunday Report",
      });
      res.writeHead(200, { "Content-Type": "text/html" });
      return res.end(html);
    } catch (e) { res.writeHead(500); return res.end("Error generating Easter report: " + e.message); }
  }

  if (req.method === "GET" && pathname === "/city-kids-report") {
    if (!getCreds()) { res.writeHead(401); return res.end("Not authenticated — connect Planning Center first."); }
    try {
      const year = parseInt(parsed.searchParams.get("year"), 10) || new Date().getFullYear();
      const canonical = await getCanonicalData(false);
      const teamData = (store.getCache("citykids_team") || {}).payload || await getCityKidsTeamData(false).catch(() => null);
      const html = renderCityKidsReportHtml(canonical, teamData, getChurchConfig(), year);
      res.writeHead(200, { "Content-Type": "text/html" });
      return res.end(html);
    } catch (e) { res.writeHead(500); return res.end("Error generating City Kids report: " + e.message); }
  }

  if (req.method === "GET" && pathname === "/new-profiles-report") {
    if (!getCreds()) { res.writeHead(401); return res.end("Not authenticated — connect Planning Center first."); }
    try {
      const html = await renderNewProfilesReportHtml(getChurchConfig());
      res.writeHead(200, { "Content-Type": "text/html" });
      return res.end(html);
    } catch (e) { res.writeHead(500); return res.end("Error generating New Profiles report: " + e.message); }
  }

  // ── 10. Admin Debug Endpoints (Fixed URLs + Admin-gated) ───────────────────
  if (req.method === "GET" && pathname.startsWith("/debug")) {
    if (user.role !== "admin") return sendJson(res, 403, { error: "Admin role required" });
    if (!getCreds()) return sendJson(res, 401, { error: "No PCO credentials." });
    try {
      if (pathname === "/debug-groups") {
        const typesRes = await pcoFetch("/groups/v2/group_types?per_page=25");
        const groupsRes = await pcoFetch("/groups/v2/groups?per_page=50&include=group_type,tags");
        return sendJson(res, 200, {
          groupTypes: ((typesRes.body && typesRes.body.data) || []).map(g => ({ id: g.id, name: g.attributes.name })),
          totalGroups: groupsRes.body && groupsRes.body.meta && groupsRes.body.meta.total_count,
          groups: ((groupsRes.body && groupsRes.body.data) || []).map(g => ({ id: g.id, name: g.attributes.name, members: g.attributes.memberships_count, schedule: g.attributes.schedule })),
        });
      }
      if (pathname === "/debug-people") {
        const peopleRes = await pcoFetch("/people/v2/people?per_page=20&fields[Person]=first_name,last_name,membership,status,created_at,birthdate,child");
        const fieldsRes = await pcoFetch("/people/v2/field_definitions?per_page=50");
        return sendJson(res, 200, {
          totalPeople: peopleRes.body && peopleRes.body.meta && peopleRes.body.meta.total_count,
          samplePeople: ((peopleRes.body && peopleRes.body.data) || []).map(p => ({ id: p.id, name: (p.attributes.first_name || "") + " " + (p.attributes.last_name || ""), status: p.attributes.status, child: p.attributes.child })),
          customFields: ((fieldsRes.body && fieldsRes.body.data) || []).map(f => ({ id: f.id, name: f.attributes.name, dataType: f.attributes.data_type })),
        });
      }
      if (pathname === "/debug") {
        const cached = store.getCache("canonical_52");
        return sendJson(res, 200, {
          storeBackend: store.backend,
          config: getChurchConfig(),
          cacheSummary: cached ? { ts: new Date(cached.ts).toISOString(), weeks: cached.payload.weeks, apiCalls: cached.payload.apiCalls, syncSeconds: cached.payload.syncSeconds } : null,
        });
      }
    } catch (e) { return sendJson(res, 500, { error: e.message }); }
  }

  // ── 11. Static File Server (public/) ───────────────────────────────────────
  const publicDir = path.join(ROOT_DIR, "public");
  const relPath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const filePath = path.resolve(publicDir, relPath);
  if (!filePath.startsWith(publicDir + path.sep) && filePath !== path.join(publicDir, "index.html")) {
    res.writeHead(403);
    return res.end("Forbidden");
  }
  fs.readFile(filePath, (err, data) => {
    if (err) { res.writeHead(404); return res.end("Not found"); }
    const ext = path.extname(filePath);
    const mime = {
      ".html": "text/html; charset=utf-8",
      ".js": "application/javascript; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".svg": "image/svg+xml",
      ".png": "image/png",
      ".jpg": "image/jpeg",
      ".ico": "image/x-icon",
      ".json": "application/json",
    }[ext] || "text/plain";
    res.writeHead(200, { "Content-Type": mime });
    res.end(data);
  });
});

if (require.main === module) {
  server.listen(PORT, () => {
    console.log("\n✅ City Church PCO Dashboard v2 running at http://localhost:" + PORT);
    console.log("   Persistence: " + store.backend + " · Prayer webhook: POST /webhooks/pco/form-submission\n");
    if (getCreds()) {
      runBackgroundWarmup(false);
      // Periodic background refresh every 30 minutes
      setInterval(() => runBackgroundWarmup(true), SYNC_TTL_MS).unref();
    }
  });
}

module.exports = { server, store, getChurchConfig };

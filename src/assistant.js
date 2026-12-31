const https = require("https");
const { getEnv } = require("./config");

// "Ask the Dashboard" Data Agent:
// - Always respects access tiers (staff = aggregate counts only; ministry_lead = scoped; admin = full)
// - Always logs queries to audit_log in SQLite
// - Works out-of-the-box with zero API keys using a fast deterministic query engine over synced cache
// - Optionally enhances answers with Claude Messages API when ANTHROPIC_API_KEY is set

function fmt(n) {
  return Number(n || 0).toLocaleString("en-US");
}

function canSeeNames(user, ministryScope = null) {
  if (!user) return false;
  if (user.role === "admin") return true;
  if (user.role === "ministry_lead") {
    if (!ministryScope || !user.ministry) return false;
    return String(ministryScope).toLowerCase().includes(String(user.ministry).toLowerCase());
  }
  return false;
}

function answerFromCache(question, { view, lifegroups, people, birthdays, prayerCount, user }) {
  const q = String(question || "").trim();
  const ql = q.toLowerCase();
  const sources = [];

  if (!view || !view.latestSunday) {
    return {
      answer: "The dashboard hasn't finished its first Planning Center sync yet. Try again in a moment.",
      sources: [],
      mode: "local",
    };
  }

  // An at-home Sunday has nothing to report, so answer from the last in-person one and say so
  const sun = (view.latestSunday.atHome && view.latestInPersonSunday) || view.latestSunday;
  const atHomeNote = view.latestSunday.atHome ? `${view.latestSunday.fullLabel} was an at-home service with nobody in person. The last in-person Sunday:\n\n` : "";

  // 1. Easter lookup
  if (/\beaster\b/.test(ql)) {
    const easter = (view.sundays || []).find(s => s.iso === "2026-04-05");
    sources.push("Canonical 52-week Check-Ins & Services cache");
    if (!easter) {
      return { answer: "Easter 2026 (April 5) is outside the current 52-week synced window.", sources, mode: "local" };
    }
    return {
      answer: `**Easter Sunday (April 5, 2026):**\n- **Total Attendance:** ${fmt(easter.attendance)}${easter.kids ? ` (${fmt(easter.kids)} of them City Kids)` : ""}\n- **Decisions:** ${fmt(easter.decisions)}\n- **Confirmed Volunteers:** ${fmt(easter.volunteersConfirmed)}\n\nYou can view or print the full Easter breakdown in **Reports → Easter Sunday**.`,
      sources,
      mode: "local",
    };
  }

  // 2. Data completeness / missing headcounts
  if (/missing|incomplete|wrong|headcount|skipped|data health|completeness/.test(ql)) {
    const c = sun.completeness || {};
    sources.push(`Sunday ${sun.iso} completeness check`);
    const issues = [];
    if (c.missingAdultServices && c.missingAdultServices.length) issues.push(`Missing attendance headcounts: **${c.missingAdultServices.join(", ")}**`);
    if (c.missingKidsHeadcounts && c.missingKidsHeadcounts.length) issues.push(`Missing City Kids room headcounts: **${c.missingKidsHeadcounts.join(", ")}**`);
    if (c.unansweredVolunteers > 0) issues.push(`**${c.unansweredVolunteers}** volunteer invites are still unanswered.`);
    const msg = issues.length
      ? `**Data check for ${sun.fullLabel}:**\n- ` + issues.join("\n- ")
      : `**${sun.fullLabel}** looks complete—all expected attendance headcounts and City Kids room counts are entered.`;
    return { answer: msg, sources, mode: "local" };
  }

  // 3. Team leader lookup ("who leads Host Team?")
  if (/who leads|team lead|leader of/.test(ql)) {
    sources.push("PCO Services Teams & Team Leaders");
    const teams = view.teamsSummary || [];
    const matched = teams.find(t => ql.includes(t.name.toLowerCase()) || t.name.toLowerCase().split(" ").some(w => w.length > 3 && ql.includes(w)));
    if (matched) {
      const leaders = (matched.leaders || []).map(l => l.name);
      if (!canSeeNames(user, matched.category)) {
        return {
          answer: `**${matched.name}** (${matched.category}) has **${leaders.length}** team leader(s) listed in Planning Center and **${matched.members}** active volunteers. (Individual names require Ministry Lead or Admin access.)`,
          sources,
          mode: "local",
        };
      }
      return {
        answer: leaders.length
          ? `**${matched.name}** (${matched.category}) is led by **${leaders.join(", ")}**.\n- Fill rate: **${matched.fillRate}%** · Health score: **${matched.health}/100** · ${matched.members} members.`
          : `No team leader is assigned to **${matched.name}** in Planning Center Services yet.`,
        sources,
        mode: "local",
      };
    }
    if (canSeeNames(user)) {
      const withLeaders = teams.filter(t => t.leaders && t.leaders.length).slice(0, 10);
      if (withLeaders.length) {
        return {
          answer: "**Serve Team Leaders:**\n" + withLeaders.map(t => `- **${t.name}:** ${t.leaders.map(l => l.name).join(", ")}`).join("\n"),
          sources,
          mode: "local",
        };
      }
    }
    return { answer: "Specify a team name (for example, \"Who leads Host Team?\") and I'll look up the leaders from Planning Center.", sources, mode: "local" };
  }

  // 4. Going quiet / at-risk / burnout
  if (/quiet|at[- ]?risk|disengag|burnout|lapsed|follow[- ]?up/.test(ql)) {
    sources.push("52-week Services & Check-Ins care analysis");
    const dis = view.disengagingVolunteers || [];
    const atRisk = view.atRiskVolunteers || [];
    const burn = view.burnoutWatch || [];
    const lapsed = view.lapsedKids || [];
    let out = `**Care & Follow-Up Summary:**\n- **${dis.length}** volunteers haven't served in 30+ days\n- **${atRisk.length}** regular volunteers have no schedule in the last 3 weeks\n- **${burn.length}** volunteers are on Burnout Watch (multi-service 2+ times in the last 4 weeks)\n- **${lapsed.length}** City Kids children haven't checked in for 4+ weeks after regular attendance`;
    if (canSeeNames(user) && dis.length) {
      out += "\n\n**Most recently quiet volunteers:**\n" + dis.slice(0, 5).map(v => `- **${v.name}** (${v.teams.slice(0, 2).join(", ")}) — last served ${v.lastServeLabel} (${v.daysAgo}d ago)${v.primaryLeader ? ` · Leader: ${v.primaryLeader}` : ""}`).join("\n");
    } else if (!canSeeNames(user)) {
      out += "\n\n*(Showing aggregate counts only for your access tier.)*";
    }
    return { answer: out, sources, mode: "local" };
  }

  // 5. Life Groups
  if (/life ?group|small group|retention|dnr|did not return|connection rate/.test(ql)) {
    if (!lifegroups) {
      return { answer: "Life Groups data is still loading from Planning Center. Open the **Life Groups** tab or try again in a few seconds.", sources: [], mode: "local" };
    }
    sources.push("PCO Groups API (active + archived)");
    const cur = lifegroups.currentSeason;
    const ss = (lifegroups.seasonStats && lifegroups.seasonStats[cur]) || lifegroups.stats || {};
    const activeTotal = people && people.growth ? people.growth.totalActive : 0;
    const connRate = activeTotal > 0 ? Math.round((ss.uniqueIndividuals / activeTotal) * 100) : null;
    const lastTrans = (lifegroups.seasonTransitions || []).slice(-1)[0];
    let out = `**Life Groups (${cur}):**\n- **${fmt(ss.total)}** groups · **${fmt(ss.uniqueIndividuals)}** unique people (avg **${ss.avgSize}** per group)\n- **${ss.healthyGroups}** healthy · **${ss.smallGroups}** small · **${ss.largeGroups}** large`;
    if (connRate !== null) out += `\n- **Connection Rate:** ${connRate}% of ${fmt(activeTotal)} active profiles`;
    if (lastTrans) out += `\n- **Retention (${lastTrans.from} → ${lastTrans.to}):** ${lastTrans.retentionRate}% continued (${lastTrans.returning} returned, ${lastTrans.new} new)`;
    return { answer: out, sources, mode: "local" };
  }

  // 6. City Kids
  if (/kid|crawler|walker|pre-?k|elem|j ?high|nursery|room/.test(ql)) {
    sources.push(`City Kids room headcounts (${sun.iso})`);
    const bySvc = Object.entries(sun.kidsByService || {}).map(([t, c]) => `${t}: ${fmt(c)}`).join(" · ");
    let out = `**City Kids (${sun.fullLabel}):**\n- **Kids (room counts):** ${sun.kids != null ? fmt(sun.kids) : "not entered"}\n- **New Families with Kids:** ${fmt((sun.newKidsFamilies || []).length)}\n- **Lapsed Kids (4+ wks absent):** ${fmt((view.lapsedKids || []).length)}`;
    if (bySvc) out += `\n- **By Service:** ${bySvc}`;
    return { answer: out, sources, mode: "local" };
  }

  // 7. Birthdays
  if (/birthday/.test(ql)) {
    if (!birthdays) {
      return { answer: "Birthdays haven't finished loading yet—visit the **Birthdays** tab or ask again shortly.", sources: [], mode: "local" };
    }
    sources.push("PCO People Birthdays (cross-referenced with Volunteers & Life Groups)");
    const coreWeek = (birthdays.thisWeek || []).filter(p => p.isCoreCommunity);
    let out = `**Birthdays This Week:**\n- **${(birthdays.today || []).length}** today · **${(birthdays.thisWeek || []).length}** total in the next 7 days (**${coreWeek.length}** in our core volunteer/Life Group community).`;
    if (canSeeNames(user) && coreWeek.length) {
      out += "\n\n**Core community birthdays coming up:**\n" + coreWeek.slice(0, 6).map(p => `- **${p.name}** — ${p.daysUntil === 0 ? "Today" : p.daysUntil === 1 ? "Tomorrow" : "in " + p.daysUntil + "d"}${p.teams.length ? ` (${p.teams[0]})` : ""}`).join("\n");
    }
    return { answer: out, sources, mode: "local" };
  }

  // 8. Prayer / Connect cards
  if (/prayer|connect card|ask god|thank god/.test(ql)) {
    sources.push("PCO Connect Card Form Submissions");
    if (!prayerCount || prayerCount.count === null) {
      return { answer: "Prayer card counts aren't loaded yet.", sources, mode: "local" };
    }
    return {
      answer: `**Prayer Cards This Week (since Monday):**\n- **${fmt(prayerCount.count)}** cards with an Ask God / Thank God prayer request (out of ${fmt(prayerCount.totalConnectCards)} total Connect Cards submitted).\n- New cards are automatically forwarded to Slack via the Render webhook.`,
      sources,
      mode: "local",
    };
  }

  // 9. Teams / Volunteer health
  if (/team|volunteer|serve|coverage|fill rate|first[- ]?timer|first serve/.test(ql)) {
    sources.push(`PCO Services (${sun.iso})`);
    const teams = view.teamsSummary || [];
    const lowTeams = teams.filter(t => t.health < 60 || t.fillRate < 75).sort((a, b) => a.health - b.health);
    let out = `**Volunteers & Serve Teams (${sun.fullLabel}):**\n- **Confirmed Volunteers:** ${fmt(sun.volunteersConfirmed)} unique people (${fmt(sun.positionsConfirmed)}/${fmt(sun.positionsScheduled)} positions · **${sun.fillRate}%** fill rate)\n- **First-Time Volunteers:** ${fmt(sun.firstTimersConfirmed)} confirmed\n- **Multi-Service Volunteers:** ${fmt((sun.multiServers || []).length)} serving 2+ services`;
    if (lowTeams.length) {
      out += `\n\n**Teams needing attention (${lowTeams.length}):**\n` + lowTeams.slice(0, 5).map(t => `- **${t.name}** — Health ${t.health}/100, Fill rate ${t.fillRate}%`).join("\n");
    }
    return { answer: out, sources, mode: "local" };
  }

  // 10. Default: Attendance & Sunday Summary
  sources.push(`Sunday Pulse (${sun.iso}) + 52-week trends`);
  const bySvc = Object.entries(sun.attendanceByService || {}).map(([t, c]) => `${t}: ${fmt(c)}`).join(" · ");
  const avg4 = sun.rollingAvgAttendance ? ` (4-wk avg: ${fmt(sun.rollingAvgAttendance)})` : "";
  const recent8 = (view.sundays || []).slice(-8).filter(s => s.attendance > 0);
  const avg8Adult = recent8.length ? Math.round(recent8.reduce((s, x) => s + x.attendance, 0) / recent8.length) : 0;
  return {
    answer: `${atHomeNote}**Sunday Pulse — ${sun.fullLabel}:**\n- **Total Attendance:** ${fmt(sun.attendance)}${avg4}${sun.kids != null ? ` — includes **${fmt(sun.kids)}** City Kids` : ""}\n${bySvc ? `- **By service:** ${bySvc}\n` : ""}- **Decisions:** ${fmt(sun.decisions)} · **Confirmed Volunteers:** ${fmt(sun.volunteersConfirmed)} (**${sun.fillRate}%** fill rate)\n- **8-Week Avg:** ${fmt(avg8Adult)} per Sunday\n\nTry asking about **Easter**, **City Kids**, **Life Groups**, **Teams needing attention**, **Who leads [Team]**, **Going quiet**, **Birthdays**, or **Missing data**.`,
    sources,
    mode: "local",
  };
}

// Optional Claude Messages API enhancement (uses stdlib https, zero npm deps)
function callClaudeApi(apiKey, systemPrompt, userPrompt) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({
      model: getEnv("ANTHROPIC_MODEL", "claude-sonnet-4-20250514"),
      max_tokens: 700,
      system: systemPrompt,
      messages: [{ role: "user", content: userPrompt }],
    });
    const req = https.request(
      {
        hostname: "api.anthropic.com",
        path: "/v1/messages",
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01",
          "Content-Length": Buffer.byteLength(body),
        },
      },
      res => {
        let d = "";
        res.on("data", c => (d += c));
        res.on("end", () => {
          try {
            const parsed = JSON.parse(d);
            if (res.statusCode >= 200 && res.statusCode < 300) {
              const txt = (parsed.content || []).filter(b => b.type === "text").map(b => b.text).join("\n");
              resolve(txt);
            } else {
              reject(new Error((parsed.error && parsed.error.message) || ("HTTP " + res.statusCode)));
            }
          } catch (e) {
            reject(e);
          }
        });
      }
    );
    req.setTimeout(15000, () => req.destroy(new Error("Claude API timed out")));
    req.on("error", reject);
    req.end(body);
  });
}

async function handleChatQuestion(question, ctx) {
  const { user, store } = ctx;
  const localResult = answerFromCache(question, ctx);

  if (store) {
    store.logAudit({
      actor: (user && (user.email || user.name)) || "Staff",
      role: (user && user.role) || "staff",
      action: "chat_query",
      detail: String(question || "").slice(0, 300),
    });
  }

  // If ANTHROPIC_API_KEY is configured, enrich using Claude over the role-safe context summary
  const apiKey = getEnv("ANTHROPIC_API_KEY");
  if (apiKey && ctx.view) {
    try {
      const sun = ctx.view.latestSunday || {};
      const safeContext = {
        role: user ? user.role : "staff",
        latestSunday: {
          date: sun.iso,
          atHome: sun.atHome,
          totalInBuilding: sun.attendance,
          kidsRoomCounts: sun.kids,
          adults: sun.adults,
          decisions: sun.decisions,
          volunteersConfirmed: sun.volunteersConfirmed,
          fillRate: sun.fillRate,
          completeness: sun.completeness,
        },
        recentSundays: (ctx.view.sundays || []).slice(-12),
        teams: (ctx.view.teamsSummary || []).map(t => ({
          name: t.name,
          category: t.category,
          health: t.health,
          fillRate: t.fillRate,
          members: t.members,
          leaders: canSeeNames(user, t.category) ? t.leaders.map(l => l.name) : undefined,
        })),
        lifeGroups: ctx.lifegroups ? {
          currentSeason: ctx.lifegroups.currentSeason,
          seasonStats: ctx.lifegroups.seasonStats,
          activeDnrCount: (ctx.lifegroups.activeDnrPeople || []).length,
        } : null,
        peopleGrowth: ctx.people ? ctx.people.growth : null,
        prayerCountThisWeek: ctx.prayerCount,
      };
      const sys = "You are City Church Chicago's Planning Center dashboard assistant. Answer concisely in plain English using ONLY the verified JSON data provided. Never invent numbers. If a user's role is 'staff', never reveal personal names.";
      const answer = await callClaudeApi(apiKey, sys, "Data:\n" + JSON.stringify(safeContext) + "\n\nQuestion: " + question);
      if (answer) {
        return { answer, sources: [...localResult.sources, "Claude AI synthesis"], mode: "claude" };
      }
    } catch (e) {
      // Gracefully fall back to deterministic local answer
    }
  }

  return localResult;
}

module.exports = {
  answerFromCache,
  handleChatQuestion,
};

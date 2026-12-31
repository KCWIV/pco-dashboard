const fs = require("fs");
const path = require("path");

const ROOT_DIR = path.resolve(__dirname, "..");

// Load .env file without overriding already-set process environment variables
function loadEnvFile(envPath) {
  const out = {};
  try {
    const content = fs.readFileSync(envPath, "utf8");
    content.split(/\r?\n/).forEach(line => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) return;
      const m = trimmed.match(/^([^=]+)=(.*)$/);
      if (m) {
        let val = m[2].trim();
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
          val = val.slice(1, -1);
        }
        out[m[1].trim()] = val;
      }
    });
  } catch (e) {
    // .env is optional (Render uses environment variables directly)
  }
  return out;
}

const earlyEnv = loadEnvFile(path.join(ROOT_DIR, ".env"));

function getEnv(key, fallback) {
  if (process.env[key] !== undefined && process.env[key] !== "") return process.env[key];
  if (earlyEnv[key] !== undefined && earlyEnv[key] !== "") return earlyEnv[key];
  return fallback !== undefined ? fallback : null;
}

if (getEnv("SKIP_TLS_VERIFY") === "1") {
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
  console.log("⚠ TLS certificate verification disabled (SKIP_TLS_VERIFY=1) — do NOT use in production");
}

const DEFAULT_CHURCH_CONFIG = {
  churchName: "City Church Chicago",
  timezone: "America/Chicago",
  events: {
    sundayAttendance: "607918",
    cityKids: "609801",
    decisions: "609021",
    // Kept for optional debug inspection only; not fetched on every normal sync
    sundayRelatedExtra: ["609040", "891172", "698601"],
  },
  cityKidsServiceTypeId: "1328172",
  lifeGroupTypeId: "112006",
  decisionsAttendanceType: "191897",
  // Currently active Sunday service times (1:00 PM ended in Summer 2026;
  // historical 1:00 PM data is always kept in totals & charts, just not flagged as missing).
  serviceTimes: ["8:30 AM", "10:00 AM", "11:30 AM"],
  springFourServiceTimes: ["8:30 AM", "10:00 AM", "11:30 AM", "1:00 PM"],
  legacyServiceTimes: ["9:00 AM", "10:30 AM", "12:30 PM"],
  kidsRoomNames: {
    "197437": "01 Crawlers",
    "197431": "02 Walkers",
    "197435": "03 Pre-K & K",
    "197436": "04 Elem",
    "197438": "05 J High",
    "306869": "KUEST Team",
  },
  // Rooms in kidsRoomNames that represent volunteers/leaders rather than kids
  kidsVolunteerRooms: ["KUEST Team"],
  // Editable in Admin Settings; capacitiesConfigured becomes true once staff saves them
  kidsRoomCapacities: {
    "01 Crawlers": 12,
    "02 Walkers": 16,
    "03 Pre-K & K": 24,
    "04 Elem": 35,
    "05 J High": 25,
  },
  capacitiesConfigured: false,
  // Sundays streamed at home: nobody in person. Editable in Settings.
  atHomeSundays: ["2026-12-27"],
  // City Kids services outside the Sunday event. Nobody entered headcounts for these in PCO,
  // so the dashboard uses check-ins as the room headcount. They keep their own date and never
  // count toward Sunday totals or averages.
  specialKidsServices: [
    {
      iso: "2026-12-23",
      name: "City Kids Christmas Service",
      time: "7:00 PM",
      eventTimeId: "65655646",
      // PCO check-in location -> dashboard room name
      rooms: {
        "Infants": "01 Crawlers",
        "Toddlers": "02 Walkers",
        "Pre-K & K": "03 Pre-K & K",
        "1st-5th Grade": "04 Elem",
      },
    },
  ],
  teamRenames: {
    "Connect Bar Team": "Live Planted Team",
  },
  teamCategories: {
    "Worship": ["Worship Band", "Worship Vocals", "Worship Leads", "Production", "Platform Speakers", "Online Services"],
    "City Kids": ["City Kids", "Elementary (1st-5th)", "Pre-K & K (3-5)", "Nursery - Infants (0-1)", "Nursery - Toddlers (1-3)", "J High (6th-8th)", "Check In"],
    "Guest Services": ["First Impressions Team", "Host Team", "Hospitality Team", "Live Planted Team", "Lobby Team", "Next Step Team", "Outdoor + Parking Team", "Parking Team"],
    "Operations": ["Anointing Team", "Finance Team", "Pastoral Host Team", "Photography Team", "Security Team", "Upper Room Team", "Sunday Rally"],
  },
  shadowTeams: [
    "Live Planted Team",
    "First Impressions Team",
    "Host Team",
    "Hospitality Team",
    "Outdoor + Parking Team",
    "City Kids",
    "Worship Band",
    "Production",
    "Security Team",
    "Anointing Team",
    "Photography Team",
    "Other",
  ],
  lifeGroupHealthyMin: 5,
  lifeGroupHealthyMax: 25,
  lifeGroupFirstYear: 2026,
  lifeGroupHiddenSeasons: [],
};

// Pin process timezone to church's timezone so Date operations align cleanly
process.env.TZ = DEFAULT_CHURCH_CONFIG.timezone;

const PRAYER_FORMS = {
  "534490": { name: "Connect Card", ask: "4186658", thank: "4186665" },
  "503695": { name: "Ask God / Thank God", ask: "3883147", thank: "3883249" },
};

const PRAYER_FORM_IDS = (getEnv("PRAYER_FORM_IDS", "534490") || "534490")
  .split(",")
  .map(s => s.trim())
  .filter(id => PRAYER_FORMS[id]);

// Life Group Pastoral Reports → their own Slack channel. Every answer is posted,
// in this order. Off until SLACK_LG_REPORTS_WEBHOOK_URL is set.
const LG_REPORT_FORMS = {
  "1155111": {
    name: "Life Group Pastoral Report",
    fields: [
      ["9136863", "⛪ *Sunday participation*"],
      ["9136860", "🤝 *Care needs*"],
      ["9136861", "🙏 *How to pray*"],
      ["9136862", "🎉 *What to celebrate*"],
    ],
  },
};

function mergeChurchConfig(overrides) {
  if (!overrides || typeof overrides !== "object") {
    return JSON.parse(JSON.stringify(DEFAULT_CHURCH_CONFIG));
  }
  const base = JSON.parse(JSON.stringify(DEFAULT_CHURCH_CONFIG));
  if (overrides.churchName) base.churchName = String(overrides.churchName);
  if (Array.isArray(overrides.serviceTimes) && overrides.serviceTimes.length) {
    base.serviceTimes = overrides.serviceTimes.map(String);
  }
  if (overrides.kidsRoomCapacities && typeof overrides.kidsRoomCapacities === "object") {
    base.kidsRoomCapacities = { ...base.kidsRoomCapacities, ...overrides.kidsRoomCapacities };
  }
  if (typeof overrides.capacitiesConfigured === "boolean") {
    base.capacitiesConfigured = overrides.capacitiesConfigured;
  }
  if (Array.isArray(overrides.atHomeSundays)) {
    base.atHomeSundays = overrides.atHomeSundays.map(String).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d));
  }
  if (Array.isArray(overrides.kidsVolunteerRooms)) {
    base.kidsVolunteerRooms = overrides.kidsVolunteerRooms.map(String);
  }
  if (overrides.teamCategories && typeof overrides.teamCategories === "object") {
    base.teamCategories = overrides.teamCategories;
  }
  if (overrides.teamRenames && typeof overrides.teamRenames === "object") {
    base.teamRenames = { ...base.teamRenames, ...overrides.teamRenames };
  }
  if (Array.isArray(overrides.shadowTeams) && overrides.shadowTeams.length) {
    base.shadowTeams = overrides.shadowTeams.map(String);
  }
  if (typeof overrides.lifeGroupHealthyMin === "number" && overrides.lifeGroupHealthyMin >= 1) {
    base.lifeGroupHealthyMin = overrides.lifeGroupHealthyMin;
  }
  if (typeof overrides.lifeGroupHealthyMax === "number" && overrides.lifeGroupHealthyMax >= base.lifeGroupHealthyMin) {
    base.lifeGroupHealthyMax = overrides.lifeGroupHealthyMax;
  }
  if (Array.isArray(overrides.lifeGroupHiddenSeasons)) {
    base.lifeGroupHiddenSeasons = overrides.lifeGroupHiddenSeasons.map(String);
  }
  return base;
}

function normalizeTeamName(name, cfg) {
  const trimmed = (name || "").trim();
  const renames = (cfg && cfg.teamRenames) || DEFAULT_CHURCH_CONFIG.teamRenames;
  return renames[trimmed] || trimmed || "Unassigned Team";
}

function getTeamCategory(name, cfg) {
  const cats = (cfg && cfg.teamCategories) || DEFAULT_CHURCH_CONFIG.teamCategories;
  for (const [cat, teams] of Object.entries(cats)) {
    if (Array.isArray(teams) && teams.includes(name)) return cat;
  }
  return "Other";
}

// Date-aware expected active service times for completeness checks.
// Historical 1:00 PM data (Apr–Jun 2026) is still preserved in all totals/charts,
// while Sundays from Jul 2026 onward only expect the active 3-service schedule.
function expectedServicesForDate(iso, cfg) {
  const current = (cfg && cfg.serviceTimes) || DEFAULT_CHURCH_CONFIG.serviceTimes;
  const spring4 = (cfg && cfg.springFourServiceTimes) || DEFAULT_CHURCH_CONFIG.springFourServiceTimes;
  const legacy = (cfg && cfg.legacyServiceTimes) || DEFAULT_CHURCH_CONFIG.legacyServiceTimes;
  if (!iso) return current;
  if (iso < "2026-04-05") return legacy;
  if (iso >= "2026-04-05" && iso < "2026-07-01") return spring4;
  return current;
}

module.exports = {
  ROOT_DIR,
  PORT: Number(getEnv("PORT", "3000")) || 3000,
  PCO_BASE: "api.planningcenteronline.com",
  CONCURRENCY: 6,
  CANONICAL_WEEKS: 52,
  SYNC_TTL_MS: 30 * 60 * 1000,       // 30 minutes
  SLOW_CACHE_TTL_MS: 60 * 60 * 1000, // 1 hour (Life Groups, People)
  BIRTHDAY_TTL_MS: 6 * 60 * 60 * 1000,
  PRAYER_COUNT_TTL_MS: 15 * 60 * 1000,
  DATA_DIR: getEnv("DATA_DIR", path.join(ROOT_DIR, "data")),
  DEFAULT_CHURCH_CONFIG,
  PRAYER_FORMS,
  PRAYER_FORM_IDS,
  LG_REPORT_FORMS,
  getEnv,
  mergeChurchConfig,
  normalizeTeamName,
  getTeamCategory,
  expectedServicesForDate,
};

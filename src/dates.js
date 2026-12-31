// Timezone-safe date helpers pinned to the church's local timezone (America/Chicago)

const DEFAULT_TZ = "America/Chicago";

// Parse a PCO date string into a Date object without UTC midnight day-shift bugs.
function parseLocalDate(str) {
  if (!str) return new Date(0);
  if (str instanceof Date) return new Date(str.getTime());
  if (typeof str === "string" && /^\d{4}-\d{2}-\d{2}$/.test(str.trim())) {
    return new Date(str.trim() + "T12:00:00");
  }
  return new Date(str);
}

// Format a Date as YYYY-MM-DD in the church's local timezone (never UTC-shifted!)
function formatLocalISO(date, tz = DEFAULT_TZ) {
  const d = date instanceof Date ? date : parseLocalDate(date);
  if (isNaN(d.getTime())) return null;
  return d.toLocaleDateString("en-CA", { timeZone: tz });
}

// Format a Date as YYYY-MM in the church's local timezone
function formatLocalMonth(date, tz = DEFAULT_TZ) {
  const iso = formatLocalISO(date, tz);
  return iso ? iso.slice(0, 7) : null;
}

// Return local hour (0-23) and minute (0-59) in church timezone
function getLocalHourMinute(date, tz = DEFAULT_TZ) {
  const d = date instanceof Date ? date : parseLocalDate(date);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hour: "numeric",
    minute: "numeric",
    hour12: false,
  }).formatToParts(d);
  let hour = 0, minute = 0;
  for (const p of parts) {
    if (p.type === "hour") hour = parseInt(p.value, 10) % 24;
    if (p.type === "minute") minute = parseInt(p.value, 10);
  }
  return { hour, minute };
}

function formatServiceTimeLabel(date, tz = DEFAULT_TZ) {
  const { hour, minute } = getLocalHourMinute(date, tz);
  const ampm = hour >= 12 ? "PM" : "AM";
  const h12 = hour % 12 || 12;
  return h12 + ":" + (minute < 10 ? "0" : "") + minute + " " + ampm;
}

// Return DST-aware timezone offset string (e.g. "-05:00" or "-06:00") for a YYYY-MM-DD date
function getTzOffsetForDate(dateISO, tz = DEFAULT_TZ) {
  const offRaw = new Date(dateISO + "T12:00:00Z")
    .toLocaleString("en-US", { timeZone: tz, timeZoneName: "shortOffset" })
    .split("GMT")[1] || "";
  const m = offRaw.match(/^([+-])(\d{1,2})(?::(\d{2}))?$/);
  return m ? m[1] + m[2].padStart(2, "0") + ":" + (m[3] || "00") : "+00:00";
}

// Get Sunday 00:00 local time for the week containing `refDate`
function getSundayOfWeek(refDate = new Date(), tz = DEFAULT_TZ) {
  const iso = formatLocalISO(refDate, tz);
  const [y, m, d] = iso.split("-").map(Number);
  const noon = new Date(y, m - 1, d, 12, 0, 0, 0);
  const dow = noon.getDay(); // 0=Sun..6=Sat
  const sun = new Date(y, m - 1, d - dow, 0, 0, 0, 0);
  return sun;
}

// Build N weekly buckets (Sun 00:00:00.000 -> Sat 23:59:59.999) ending with refDate's week.
function buildWeeklyBuckets(weeks, refDate = new Date(), tz = DEFAULT_TZ) {
  const latestSun = getSundayOfWeek(refDate, tz);
  const buckets = [];
  const labels = [];
  const isos = [];
  for (let i = weeks - 1; i >= 0; i--) {
    const start = new Date(latestSun.getFullYear(), latestSun.getMonth(), latestSun.getDate() - i * 7, 0, 0, 0, 0);
    const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6, 23, 59, 59, 999);
    const iso = formatLocalISO(start, tz);
    const label = start.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: tz });
    const fullLabel = start.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: tz });
    buckets.push({ start, end, iso, label, fullLabel });
    labels.push(label);
    isos.push(iso);
  }
  return { buckets, labels, isos };
}

function bucketIndexFor(date, buckets) {
  const d = date instanceof Date ? date : parseLocalDate(date);
  const t = d.getTime();
  for (let i = 0; i < buckets.length; i++) {
    if (t >= buckets[i].start.getTime() && t <= buckets[i].end.getTime()) return i;
  }
  return -1;
}

function sortServiceTimes(keys) {
  return keys.slice().sort((a, b) => {
    const pa = Date.parse("2000-01-01 " + a);
    const pb = Date.parse("2000-01-01 " + b);
    return (isNaN(pa) ? 9999999999999 : pa) - (isNaN(pb) ? 9999999999999 : pb);
  });
}

// Exact days until next occurrence of (month 1-12, day 1-31), leap-year & year-wrap safe
function daysUntilBirthday(month, day, refDate = new Date(), tz = DEFAULT_TZ) {
  const todayISO = formatLocalISO(refDate, tz);
  const [ty, tm, td] = todayISO.split("-").map(Number);
  const todayUTC = Date.UTC(ty, tm - 1, td);
  let targetYear = ty;
  let bdUTC = Date.UTC(targetYear, month - 1, day);
  if (bdUTC < todayUTC) {
    targetYear = ty + 1;
    bdUTC = Date.UTC(targetYear, month - 1, day);
  }
  const days = Math.round((bdUTC - todayUTC) / 86400000);
  return { daysUntil: days, nextYear: targetYear };
}

// Accurate turning age for an upcoming birthday (fixes Dec -> Jan off-by-one bug)
function turningAgeForBirthday(birthdateISO, refDate = new Date(), tz = DEFAULT_TZ) {
  if (!birthdateISO || !/^\d{4}-\d{2}-\d{2}$/.test(birthdateISO)) return null;
  const [by, bm, bd] = birthdateISO.split("-").map(Number);
  if (by <= 1900) return null;
  const { nextYear } = daysUntilBirthday(bm, bd, refDate, tz);
  const age = nextYear - by;
  return age > 0 && age < 130 ? age : null;
}

// Local calendar date N days ago as YYYY-MM-DD
function daysAgoLocalISO(days, refDate = new Date(), tz = DEFAULT_TZ) {
  const todayISO = formatLocalISO(refDate, tz);
  const [y, m, d] = todayISO.split("-").map(Number);
  const target = new Date(y, m - 1, d - days, 12, 0, 0, 0);
  return formatLocalISO(target, tz);
}

// Difference in whole calendar days between two YYYY-MM-DD dates (b - a)
function diffCalendarDays(isoA, isoB) {
  if (!isoA || !isoB) return null;
  const [ay, am, ad] = isoA.split("-").map(Number);
  const [by, bm, bd] = isoB.split("-").map(Number);
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86400000);
}

module.exports = {
  DEFAULT_TZ,
  parseLocalDate,
  formatLocalISO,
  formatLocalMonth,
  getLocalHourMinute,
  formatServiceTimeLabel,
  getTzOffsetForDate,
  getSundayOfWeek,
  buildWeeklyBuckets,
  bucketIndexFor,
  sortServiceTimes,
  daysUntilBirthday,
  turningAgeForBirthday,
  daysAgoLocalISO,
  diffCalendarDays,
};

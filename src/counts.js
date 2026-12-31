// The church's counting rules, in one place:
//  - Total  = Sunday Attendance headcounts. Its "CK Main Lvl" area is kids plus teachers,
//             counted by the lobby team: part of the total, never used as the kids number.
//  - Kids   = City Kids room headcounts, never check-ins.
//  - Adults = total minus kids, only when every service's room counts were entered.
//  - At-home Sundays have nobody in person: not missing data, and left out of averages.
const { expectedServicesForDate } = require("./config");

function isAtHome(iso, cfg) {
  return ((cfg && cfg.atHomeSundays) || []).includes(iso);
}

// Expected services where kids checked in but no room headcount was entered
function missingKidsServices(canonical, idx, cfg) {
  if (isAtHome(canonical.isos[idx], cfg)) return [];
  const expected = expectedServicesForDate(canonical.isos[idx], cfg);
  const nothingEntered = !(canonical.kidsAttendance[idx] > 0) && canonical.kidsCheckinCounts[idx] > 0;
  if (nothingEntered) {
    const bySvc = canonical.kidsCheckinByService || {};
    return expected.filter(st => ((bySvc[st] || [])[idx] || 0) > 0);
  }
  const stored = ((canonical.completenessByWeek || [])[idx] || {}).missingKidsHeadcounts || [];
  return stored.filter(st => expected.includes(st));
}

function countsForSunday(canonical, idx, cfg) {
  const total = canonical.attendance[idx] || 0;
  const roomCount = canonical.kidsAttendance[idx] || 0;
  const missingKids = missingKidsServices(canonical, idx, cfg);
  const kids = roomCount > 0 ? roomCount : null; // null = not entered
  const kidsComplete = kids !== null && missingKids.length === 0;
  return {
    total,
    kids,
    kidsComplete,
    missingKids,
    adults: kidsComplete && total > 0 ? Math.max(0, total - kids) : null,
    atHome: isAtHome(canonical.isos[idx], cfg),
  };
}

function hasInPersonCounts(canonical, idx) {
  return (canonical.attendance[idx] || 0) > 0 || (canonical.kidsAttendance[idx] || 0) > 0 || (canonical.kidsCheckinCounts[idx] || 0) > 0;
}

// Most recent Sunday before idx that people attended in person (-1 if none)
function previousInPerson(canonical, idx) {
  for (let i = idx - 1; i >= 0; i--) if (hasInPersonCounts(canonical, i)) return i;
  return -1;
}

// Latest Sunday to show: has counts, or was an at-home Sunday. A Sunday nobody has counted yet is skipped.
function latestSundayIndex(canonical, cfg, { inPersonOnly = false } = {}) {
  for (let i = canonical.isos.length - 1; i >= 0; i--) {
    if (hasInPersonCounts(canonical, i)) return i;
    if (!inPersonOnly && isAtHome(canonical.isos[i], cfg)) return i;
  }
  return canonical.isos.length - 1;
}

module.exports = {
  isAtHome,
  missingKidsServices,
  countsForSunday,
  hasInPersonCounts,
  previousInPerson,
  latestSundayIndex,
};

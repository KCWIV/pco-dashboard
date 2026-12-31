// Shared formatting, escaping, PCO deep-link, and CSV utilities

export const $ = id => document.getElementById(id);

export function esc(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function fmt(n) {
  return n == null || isNaN(Number(n)) ? "—" : Number(n).toLocaleString("en-US");
}

export function pct(a, b) {
  return b ? Math.round((a / b) * 100) : 0;
}

export function signed(d) {
  if (d == null) return "—";
  return (d > 0 ? "+" : d < 0 ? "−" : "") + fmt(Math.abs(d));
}

export function deltaHTML(delta, suffix = "") {
  if (delta == null) return "";
  const c = delta > 0 ? "var(--green)" : delta < 0 ? "var(--red)" : "var(--muted)";
  const arrow = delta > 0 ? "▲" : delta < 0 ? "▼" : "•";
  return `<span style="color:${c};font-weight:700">${arrow} ${fmt(Math.abs(delta))}${suffix ? " " + esc(suffix) : ""}</span>`;
}

const AVATAR_COLORS = ["#d5f2ea", "#e6dafb", "#fde0cf", "#d6e4fc", "#fbdbe8", "#f6eac4"];
export function avatarColor(name) {
  let h = 0;
  for (let i = 0; i < (name || "").length; i++) h = (h * 31 + name.charCodeAt(i)) & 0xffff;
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
}

export function initials(name) {
  return (name || "?").trim().split(/\s+/).map(w => w[0] || "").join("").slice(0, 2).toUpperCase();
}

export function avatarHTML(name, size = "") {
  return `<span class="av${size ? " " + size : ""}" style="background:${avatarColor(name)}">${esc(initials(name))}</span>`;
}

export function stPill(kind, label) {
  return `<span class="st ${kind}">${esc(label)}</span>`;
}

export function healthColor(h) {
  return h >= 75 ? "var(--green)" : h >= 50 ? "var(--amber)" : "var(--red)";
}

export function healthKind(h) {
  return h >= 75 ? "go" : h >= 50 ? "wait" : "danger";
}

export function healthLabel(h) {
  return h >= 75 ? "Healthy" : h >= 50 ? "Fair" : "Needs Attention";
}

export function rateColor(p) {
  return p >= 85 ? "var(--green)" : p >= 70 ? "var(--amber)" : "var(--red)";
}

export function participationRate(v) {
  let active = 0, confirmed = 0;
  const sch = v.scheduledByWeek || [];
  const conf = v.confirmedByWeek || [];
  const dec = v.declinedByWeek || [];
  for (let i = 0; i < sch.length; i++) {
    if (Math.max(0, sch[i] - (dec[i] || 0)) > 0) {
      active++;
      if ((conf[i] || 0) > 0) confirmed++;
    }
  }
  return active > 0 ? Math.round((confirmed / active) * 100) : 0;
}

export const CHART_COLOR = "#a9a4ee";
export const CHART_COLOR_2 = "#8fd0c0";
const SERVICE_COLORS = {
  "8:30 AM": "#9cc3f5",
  "10:00 AM": "#b3a5f0",
  "11:30 AM": "#f2a8ce",
  "1:00 PM": "#f5c79a",
  "9:00 AM": "#9cc3f5",
  "10:30 AM": "#b3a5f0",
  "12:30 PM": "#f2a8ce",
};
export function getServiceColor(label) {
  return SERVICE_COLORS[label] || "#c9c9d2";
}

export function sortServiceTimes(keys) {
  return keys.slice().sort((a, b) => {
    const pa = Date.parse("2000-01-01 " + a);
    const pb = Date.parse("2000-01-01 " + b);
    return (isNaN(pa) ? 9e12 : pa) - (isNaN(pb) ? 9e12 : pb);
  });
}

export function timeAgo(ts) {
  const min = Math.max(0, Math.round((Date.now() - new Date(ts).getTime()) / 60000));
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const hrs = Math.round(min / 60);
  if (hrs < 24) return `${hrs} ${hrs === 1 ? "hour" : "hours"} ago`;
  const days = Math.round(hrs / 24);
  return `${days} ${days === 1 ? "day" : "days"} ago`;
}

// Direct Planning Center deep links
export function pcoPersonUrl(pid) {
  return pid && /^\d+$/.test(String(pid))
    ? `https://people.planningcenteronline.com/people/AC${pid}`
    : null;
}
export function pcoGroupUrl(gid) {
  return gid && /^\d+$/.test(String(gid))
    ? `https://groups.planningcenteronline.com/groups/${gid}`
    : null;
}
export function pcoCheckinsUrl(eventId) {
  return `https://check-ins.planningcenteronline.com/events/${eventId}`;
}

export function pcoLinkBtn(url, label = "PCO ↗") {
  if (!url) return "";
  return `<a class="btn-pco" href="${esc(url)}" target="_blank" rel="noopener" onclick="event.stopPropagation()">${esc(label)}</a>`;
}

export function downloadCSV(filename, rows) {
  const csv = rows
    .map(r => r.map(v => '"' + String(v == null ? "" : v).replace(/"/g, '""') + '"').join(","))
    .join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export function showToast(msg) {
  const el = $("toast");
  if (!el) return;
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(window._toastTimer);
  window._toastTimer = setTimeout(() => el.classList.remove("show"), 2600);
}

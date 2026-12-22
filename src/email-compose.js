// ── "Email" button on Slack form cards ───────────────────────────────────────
// Looks up the submitter's email in Planning Center (GET only) and builds the
// Slack blocks for it. The button opens /email-compose on this server, which
// hands off to the Gmail app on phones or a Gmail draft on computers.

const EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;

// Returns the person's primary email, or null. Never throws: a failed lookup
// must not stop the card from reaching Slack.
async function lookupSubmitterEmail(full, fetcher) {
  try {
    const rel = full.data && full.data.relationships && full.data.relationships.person;
    const person = (full.included || []).find(i => i.type === "Person");
    const personId = (rel && rel.data && rel.data.id) || (person && person.id);
    if (!personId) return null;
    const r = await fetcher("/people/v2/people/" + encodeURIComponent(personId) + "/emails?per_page=100", 1);
    if (r.status !== 200) throw new Error("PCO returned HTTP " + r.status);
    const emails = (Array.isArray(r.body.data) ? r.body.data : []).map(e => e.attributes || {})
      .filter(e => EMAIL_RE.test(String(e.address || "").trim()));
    const best = emails.find(e => e.primary) || emails[0];
    return best ? best.address.trim() : null;
  } catch (e) {
    console.log("⚠ Could not look up submitter email: " + e.message);
    return null;
  }
}

// The address goes after "#", which browsers never send to the server, so it
// stays out of request logs. RENDER_EXTERNAL_URL is set automatically by Render.
function composeUrl(email, baseUrl = process.env.RENDER_EXTERNAL_URL) {
  const to = encodeURIComponent(email);
  return baseUrl
    ? baseUrl.replace(/\/+$/, "") + "/email-compose#" + to
    : "https://mail.google.com/mail/?view=cm&fs=1&to=" + to;
}

function emailBlocks(email, baseUrl) {
  if (!email) return [];
  return [
    { type: "section", text: { type: "plain_text", text: "✉️ " + email, emoji: true } },
    { type: "actions", elements: [{
      type: "button",
      action_id: "email_submitter",
      text: { type: "plain_text", text: "Email in Gmail" },
      url: composeUrl(email, baseUrl),
    }] },
  ];
}

// Public page (Slack users may not be signed in to the dashboard). It holds no
// data: everything it uses comes from the link that opened it.
const COMPOSE_PAGE = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>Open Gmail</title>
<style>body{font:17px system-ui,sans-serif;max-width:420px;margin:15vh auto;padding:0 20px;text-align:center;color:#222}
a{display:block;margin:14px 0;padding:14px;border-radius:10px;color:#222;border:1px solid #bbb;text-decoration:none}
a.main{background:#222;color:#fff}p{overflow-wrap:anywhere}</style></head>
<body><p id="msg">Opening Gmail…</p><div id="links"></div>
<script>
(function () {
  var email = "";
  try { email = decodeURIComponent(location.hash.slice(1)); } catch (e) {}
  var msg = document.getElementById("msg");
  if (!/^[^\\s@<>"]+@[^\\s@<>"]+\\.[^\\s@<>"]+$/.test(email)) { msg.textContent = "This link has no valid email address."; return; }
  var to = encodeURIComponent(email), ua = navigator.userAgent;
  var web = "https://mail.google.com/mail/?view=cm&fs=1&to=" + to;
  var ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  var app = ios ? "googlegmail:///co?to=" + to
    : /Android/.test(ua) ? "intent:" + to + "#Intent;scheme=mailto;action=android.intent.action.SENDTO;package=com.google.android.gm;end"
    : null;
  if (!app) { location.replace(web); return; }
  function add(label, href, cls) {
    var a = document.createElement("a");
    a.textContent = label; a.href = href; a.className = cls || "";
    document.getElementById("links").appendChild(a);
  }
  msg.textContent = "Email " + email;
  add("Open in Gmail app", app, "main");
  add("Use another mail app", "mailto:" + to);
  location.href = app;
})();
</script></body></html>`;

function serveComposePage(res) {
  res.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
  });
  res.end(COMPOSE_PAGE);
}

module.exports = { lookupSubmitterEmail, composeUrl, emailBlocks, serveComposePage };

const crypto = require("crypto");
const http = require("http");
const https = require("https");
const { PRAYER_FORMS, PRAYER_FORM_IDS, LG_REPORT_FORMS, getEnv } = require("./config");
const { pcoFetch, getCreds } = require("./pco");
const { lookupSubmitterEmail, emailBlocks } = require("./email-compose");

// ── Prayer requests → Slack (PCO webhook receiver) ───────────────────────────
// Hosted on Render as middleware catching PCO form_submission.created webhooks
// and forwarding non-empty "Ask God" / "Thank God" cards to Slack, and Life
// Group Pastoral Reports to their own channel.
// Strictly read-only against Planning Center (GET only).

function verifyPcoSignature(rawBody, signature, secretOverride) {
  const secret = secretOverride !== undefined ? secretOverride : getEnv("PCO_WEBHOOK_SECRET");
  if (!secret || !signature) return false;
  const expected = Buffer.from(crypto.createHmac("sha256", secret).update(rawBody).digest("hex"));
  const given = Buffer.from(String(signature).trim());
  return expected.length === given.length && crypto.timingSafeEqual(expected, given);
}

function slackEscape(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function slackQuote(s) {
  let t = slackEscape(String(s).trim());
  if (t.length > 2800) t = t.slice(0, 2800) + "…";
  return t.split("\n").map(l => "> " + l).join("\n");
}

function postToSlack(webhookUrl, message) {
  return new Promise((resolve, reject) => {
    const u = new URL(webhookUrl);
    const body = JSON.stringify(message);
    const req = (u.protocol === "http:" ? http : https).request(
      {
        hostname: u.hostname,
        port: u.port || undefined,
        path: u.pathname + u.search,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(body),
        },
      },
      res => {
        let d = "";
        res.on("data", c => (d += c));
        res.on("end", () =>
          res.statusCode >= 200 && res.statusCode < 300
            ? resolve()
            : reject(new Error("Slack returned HTTP " + res.statusCode + ": " + d.slice(0, 200)))
        );
      }
    );
    req.setTimeout(10000, () => req.destroy(new Error("Slack request timed out")));
    req.on("error", reject);
    req.end(body);
  });
}

// Handles one webhook delivery. Returns a short status string; throws if the
// submission could not be read or Slack refused it (so PCO retries later).
async function handlePrayerDelivery(delivery, deps = {}) {
  const store = deps.store;
  const fetcher = deps.pcoFetch || pcoFetch;
  const slackPoster = deps.postToSlack || postToSlack;
  const slackUrl = deps.slackWebhookUrl !== undefined ? deps.slackWebhookUrl : getEnv("SLACK_PRAYER_WEBHOOK_URL");
  const lgSlackUrl = deps.lgSlackWebhookUrl !== undefined ? deps.lgSlackWebhookUrl : getEnv("SLACK_LG_REPORTS_WEBHOOK_URL");
  // Only forms whose Slack channel is set up are forwarded
  const formIds = (slackUrl ? deps.prayerFormIds || PRAYER_FORM_IDS : [])
    .concat(lgSlackUrl ? Object.keys(LG_REPORT_FORMS) : []);

  const attrs = (delivery && delivery.attributes) || {};
  if (attrs.name !== "people.v2.events.form_submission.created") return "ignored-event";
  const payload = typeof attrs.payload === "string" ? JSON.parse(attrs.payload) : (attrs.payload || {});
  const sub = payload.data || {};
  const subId = String(sub.id || "");
  if (!/^\d+$/.test(subId)) return "no-submission-id";
  if (store && store.hasPrayerSeen(subId)) return "duplicate";

  const rel = sub.relationships && sub.relationships.form && sub.relationships.form.data;
  const payloadFormId = rel && rel.id ? String(rel.id) : null;
  if (payloadFormId && !formIds.includes(payloadFormId)) return "other-form";
  const candidates = payloadFormId ? [payloadFormId] : formIds;

  let formId = null, full = null;
  for (const fid of candidates) {
    const r = await fetcher("/people/v2/forms/" + fid + "/form_submissions/" + subId + "?include=form_submission_values,person");
    if (r.status === 200) { formId = fid; full = r.body; break; }
    if (r.status !== 404) throw new Error("PCO returned HTTP " + r.status + " reading submission " + subId);
  }
  if (!full) return "other-form";

  if (LG_REPORT_FORMS[formId]) {
    return postLgReport(subId, LG_REPORT_FORMS[formId], full, { store, fetcher, slackPoster, slackUrl: lgSlackUrl });
  }

  const cfg = PRAYER_FORMS[formId];
  const answers = { ask: [], thank: [] };
  let personName = null;
  for (const inc of full.included || []) {
    if (inc.type === "Person") personName = (inc.attributes && inc.attributes.name) || personName;
    if (inc.type !== "FormSubmissionValue") continue;
    const fieldRel = inc.relationships && inc.relationships.form_field && inc.relationships.form_field.data;
    const value = ((inc.attributes && inc.attributes.display_value) || "").trim();
    if (!fieldRel || !value) continue;
    if (fieldRel.id === cfg.ask) answers.ask.push(value);
    if (fieldRel.id === cfg.thank) answers.thank.push(value);
  }

  if (store) store.markPrayerSeen(subId);
  if (!answers.ask.length && !answers.thank.length) return "no-prayer-content";

  const when = new Date((full.data.attributes && full.data.attributes.created_at) || Date.now())
    .toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const header = "*" + slackEscape(personName || "Someone") + "* · " + cfg.name + " · " + when;
  const parts = [];
  if (answers.ask.length) parts.push("🙏 *Ask God*\n" + slackQuote(answers.ask.join("\n")));
  if (answers.thank.length) parts.push("🙌 *Thank God*\n" + slackQuote(answers.thank.join("\n")));

  const email = await lookupSubmitterEmail(full, fetcher);
  try {
    await slackPoster(slackUrl, {
      text: "New prayer card from " + (personName || "someone"),
      blocks: [{ type: "section", text: { type: "mrkdwn", text: header } }]
        .concat(parts.map(t => ({ type: "section", text: { type: "mrkdwn", text: t } })))
        .concat(emailBlocks(email))
        .concat([{ type: "divider" }]),
    });
  } catch (e) {
    if (store) store.unmarkPrayerSeen(subId); // let PCO's retry try again
    throw e;
  }
  return "posted";
}

// Posts one Life Group Pastoral Report: the leader's name, then each answer.
async function postLgReport(subId, cfg, full, { store, fetcher, slackPoster, slackUrl }) {
  const byField = {};
  let personName = null;
  for (const inc of full.included || []) {
    if (inc.type === "Person") personName = (inc.attributes && inc.attributes.name) || personName;
    if (inc.type !== "FormSubmissionValue") continue;
    const fieldRel = inc.relationships && inc.relationships.form_field && inc.relationships.form_field.data;
    const value = ((inc.attributes && inc.attributes.display_value) || "").trim();
    if (fieldRel && value) (byField[fieldRel.id] = byField[fieldRel.id] || []).push(value);
  }

  if (store) store.markPrayerSeen(subId);
  const parts = cfg.fields
    .filter(([id]) => byField[id])
    .map(([id, label]) => label + "\n" + slackQuote(byField[id].join("\n")));
  if (!parts.length) return "no-report-content";

  const when = new Date((full.data.attributes && full.data.attributes.created_at) || Date.now())
    .toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const header = "*" + slackEscape(personName || "A leader") + "* · " + cfg.name + " · " + when;
  const email = await lookupSubmitterEmail(full, fetcher);
  try {
    await slackPoster(slackUrl, {
      text: "New pastoral report from " + (personName || "a Life Group leader"),
      blocks: [header, ...parts]
        .map(t => ({ type: "section", text: { type: "mrkdwn", text: t } }))
        .concat(emailBlocks(email))
        .concat([{ type: "divider" }]),
    });
  } catch (e) {
    if (store) store.unmarkPrayerSeen(subId); // let PCO's retry try again
    throw e;
  }
  return "posted-lg-report";
}

function handlePcoFormWebhook(req, res, { store, onPosted }) {
  const chunks = [];
  let size = 0, tooBig = false;
  req.on("data", c => {
    size += c.length;
    if (size > 1e6) tooBig = true;
    else chunks.push(c);
  });
  req.on("end", async () => {
    const reply = (code, obj) => {
      res.writeHead(code, { "Content-Type": "application/json" });
      res.end(JSON.stringify(obj));
    };
    if (tooBig) return reply(413, { error: "Payload too large" });
    const secret = getEnv("PCO_WEBHOOK_SECRET");
    const slackUrl = getEnv("SLACK_PRAYER_WEBHOOK_URL") || getEnv("SLACK_LG_REPORTS_WEBHOOK_URL");
    if (!secret || !slackUrl || !getCreds()) {
      console.log("⚠ Form webhook called but PCO_WEBHOOK_SECRET / a Slack webhook URL / PCO credentials are not all set");
      return reply(503, { error: "Prayer webhook is not configured" });
    }
    const raw = Buffer.concat(chunks);
    if (!verifyPcoSignature(raw, req.headers["x-pco-webhooks-authenticity"], secret)) {
      return reply(401, { error: "Bad signature" });
    }
    try {
      const body = JSON.parse(raw.toString("utf8"));
      const results = [];
      for (const delivery of [].concat(body.data || [])) {
        results.push(await handlePrayerDelivery(delivery, { store }));
      }
      if (results.includes("posted") && typeof onPosted === "function") onPosted();
      console.log("🙏 Prayer webhook: " + (results.join(", ") || "empty"));
      return reply(200, { ok: true, results });
    } catch (e) {
      console.log("⚠ Prayer webhook failed: " + e.message);
      return reply(500, { error: "Processing failed" }); // PCO will retry
    }
  });
}

module.exports = {
  verifyPcoSignature,
  slackEscape,
  slackQuote,
  postToSlack,
  handlePrayerDelivery,
  handlePcoFormWebhook,
};

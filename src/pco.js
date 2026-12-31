const https = require("https");
const { PCO_BASE, getEnv } = require("./config");

// ── READ-ONLY GUARD ──────────────────────────────────────────────────────────
// This dashboard must NEVER modify Planning Center data. Every request to PCO
// goes through assertPcoReadOnly(); anything other than GET throws before a
// socket is opened.
const PCO_ALLOWED_METHODS = new Set(["GET"]);

function assertPcoReadOnly(method, apiPath) {
  if (!PCO_ALLOWED_METHODS.has(String(method).toUpperCase())) {
    throw new Error("PCO read-only policy: refused " + method + " " + apiPath);
  }
}

// Safely normalize either a relative path ("/people/v2/people") or a full PCO URL
// ("https://api.planningcenteronline.com/people/v2/people?offset=100") to a path+query.
function normalizePcoPath(input) {
  if (!input || typeof input !== "string") {
    throw new Error("Invalid PCO path");
  }
  if (input.startsWith("http://") || input.startsWith("https://")) {
    const u = new URL(input);
    if (u.hostname !== PCO_BASE) {
      throw new Error("Refused non-PCO hostname: " + u.hostname);
    }
    return u.pathname + u.search;
  }
  return input.startsWith("/") ? input : "/" + input;
}

let savedCreds = null;
const envAppId = getEnv("PCO_APP_ID");
const envSecret = getEnv("PCO_SECRET");
if (envAppId && envSecret) {
  savedCreds = { appId: envAppId, secret: envSecret };
  console.log("✅ Loaded PCO credentials from environment");
}

let apiCallCount = 0;

// Global request pacer: smooth bursts so we stay fast while minimizing 429s.
let nextSlotMs = 0;
async function waitRateSlot() {
  const now = Date.now();
  const wait = Math.max(0, nextSlotMs - now);
  nextSlotMs = Math.max(now, nextSlotMs) + 120;
  if (wait > 0) await new Promise(r => setTimeout(r, wait));
}

function getCreds() {
  return savedCreds;
}

function setCreds(creds) {
  savedCreds = creds;
}

function resetApiCallCount() {
  apiCallCount = 0;
}

function getApiCallCount() {
  return apiCallCount;
}

function pcoFetchOnce(rawPath, credsOverride) {
  const creds = credsOverride || savedCreds;
  const apiPath = normalizePcoPath(rawPath);
  return new Promise((resolve, reject) => {
    assertPcoReadOnly("GET", apiPath);
    if (!creds || !creds.appId || !creds.secret) {
      return reject(new Error("No PCO credentials configured"));
    }
    const auth = Buffer.from(creds.appId + ":" + creds.secret).toString("base64");
    const req = https.request(
      {
        hostname: PCO_BASE,
        path: apiPath,
        method: "GET",
        headers: {
          Authorization: "Basic " + auth,
          "Content-Type": "application/json",
          "User-Agent": "PCO-Dashboard/2.0",
        },
      },
      res => {
        let d = "";
        res.on("data", c => (d += c));
        res.on("end", () => {
          try {
            resolve({ status: res.statusCode, body: JSON.parse(d), retryAfter: res.headers["retry-after"] });
          } catch (e) {
            resolve({ status: res.statusCode, body: d, retryAfter: res.headers["retry-after"] });
          }
        });
      }
    );
    req.setTimeout(25000, () => req.destroy(new Error("PCO request timed out: " + apiPath.slice(0, 80))));
    req.on("error", reject);
    req.end();
  });
}

async function pcoFetch(rawPath, maxRetries = 5, credsOverride = null) {
  apiCallCount++;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    await waitRateSlot();
    let result;
    try {
      result = await pcoFetchOnce(rawPath, credsOverride);
    } catch (err) {
      if (attempt < maxRetries) {
        const delay = Math.min(2000 * Math.pow(2, attempt), 20000);
        await new Promise(r => setTimeout(r, delay));
        continue;
      }
      throw err;
    }
    if (result.status >= 200 && result.status < 300) return result;
    if (result.status === 429 || result.status >= 500) {
      const retryDelay = result.retryAfter
        ? Math.max(1, parseInt(result.retryAfter, 10)) * 1000
        : Math.min(2000 * Math.pow(2, attempt), 30000);
      if (attempt < maxRetries) {
        console.log(
          "⚠ PCO rate limit/error (HTTP " + result.status + ") on " +
          String(rawPath).slice(0, 80) + " — retrying in " + (retryDelay / 1000) + "s (attempt " + (attempt + 1) + "/" + maxRetries + ")"
        );
        await new Promise(r => setTimeout(r, retryDelay));
        continue;
      }
    }
    if (result.status !== 200 && result.status !== 404 && result.status !== 429) {
      console.log("⚠ PCO returned HTTP " + result.status + " for " + String(rawPath).slice(0, 80));
    }
    return result;
  }
}

// Clean pagination helper replacing repeated while-loops across the codebase
async function pcoPaginate(initialPath, opts = {}) {
  const maxPages = opts.maxPages || 100;
  const maxItems = opts.maxItems || 10000;
  const onPage = opts.onPage || null;
  const stopWhen = opts.stopWhen || null;
  const fetcher = opts.fetcher || pcoFetch;

  let nextUrl = initialPath;
  let pages = 0;
  const data = [];
  const included = [];
  let lastMeta = null;

  while (nextUrl && pages < maxPages && data.length < maxItems) {
    const res = await fetcher(nextUrl);
    if (!res || res.status !== 200 || !res.body) break;
    pages++;
    const pageData = Array.isArray(res.body.data) ? res.body.data : [];
    const pageIncl = Array.isArray(res.body.included) ? res.body.included : [];
    lastMeta = res.body.meta || lastMeta;

    if (onPage) onPage(pageData, pageIncl, res.body);
    data.push(...pageData);
    included.push(...pageIncl);

    if (stopWhen && stopWhen(pageData, res.body)) break;

    const next = res.body.links && res.body.links.next;
    nextUrl = next ? normalizePcoPath(next) : null;
  }

  return { data, included, meta: lastMeta, pages };
}

async function testCreds(appId, secret) {
  const res = await pcoFetchOnce("/services/v2/service_types?per_page=1", { appId, secret });
  if (res.status === 401 || res.status === 403) {
    throw new Error("Invalid credentials — PCO returned HTTP " + res.status);
  }
  if (res.status >= 500) {
    throw new Error("PCO API error (HTTP " + res.status + ") — try again shortly");
  }
  return true;
}

// Concurrency-limited parallel runner with gentle inter-request pacing
async function pLimit(tasks, limit = 6) {
  const results = new Array(tasks.length);
  let idx = 0;
  async function worker() {
    while (idx < tasks.length) {
      const i = idx++;
      try {
        results[i] = await tasks[i]();
      } catch (e) {
        results[i] = null;
      }
      if (idx < tasks.length) await new Promise(r => setTimeout(r, 50));
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker));
  return results;
}

module.exports = {
  assertPcoReadOnly,
  normalizePcoPath,
  getCreds,
  setCreds,
  resetApiCallCount,
  getApiCallCount,
  pcoFetchOnce,
  pcoFetch,
  pcoPaginate,
  testCreds,
  pLimit,
};

const crypto = require("crypto");
const { getEnv } = require("./config");

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const RATE_WINDOW_MS = 10 * 60 * 1000;          // 10 minutes
const MAX_LOGIN_ATTEMPTS = 12;

const loginAttempts = new Map(); // ip -> { count, resetAt }

function parseStaffUsers() {
  const raw = getEnv("STAFF_USERS");
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed
        .filter(u => u && u.email && u.password)
        .map(u => ({
          email: String(u.email).trim().toLowerCase(),
          password: String(u.password),
          name: String(u.name || u.email.split("@")[0]),
          role: ["admin", "ministry_lead", "staff"].includes(u.role) ? u.role : "staff",
          ministry: u.ministry ? String(u.ministry) : null,
        }));
    }
  } catch (e) {
    // Support compact format: email:password:role:name:ministry;...
    return raw
      .split(";")
      .map(s => s.trim())
      .filter(Boolean)
      .map(entry => {
        const [email, password, role, name, ministry] = entry.split(":");
        if (!email || !password) return null;
        return {
          email: email.trim().toLowerCase(),
          password: password.trim(),
          role: ["admin", "ministry_lead", "staff"].includes((role || "").trim()) ? role.trim() : "staff",
          name: (name || email.split("@")[0]).trim(),
          ministry: ministry ? ministry.trim() : null,
        };
      })
      .filter(Boolean);
  }
  return [];
}

function getAuthConfig() {
  const password = getEnv("DASHBOARD_PASSWORD");
  const staffUsers = parseStaffUsers();
  const mode = staffUsers.length > 0 ? "multi" : password ? "shared" : "open";
  return { mode, password, staffUsers };
}

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a || ""));
  const bufB = Buffer.from(String(b || ""));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function parseCookies(req) {
  const out = {};
  const raw = (req.headers && req.headers.cookie) || "";
  for (const part of raw.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = v;
  }
  return out;
}

function getClientIp(req) {
  const fwd = req.headers && req.headers["x-forwarded-for"];
  if (fwd) return String(fwd).split(",")[0].trim();
  return (req.socket && req.socket.remoteAddress) || "unknown";
}

function checkRateLimit(ip) {
  const now = Date.now();
  const rec = loginAttempts.get(ip);
  if (!rec || rec.resetAt < now) {
    loginAttempts.set(ip, { count: 1, resetAt: now + RATE_WINDOW_MS });
    return { allowed: true };
  }
  if (rec.count >= MAX_LOGIN_ATTEMPTS) {
    return { allowed: false, retryAfterSec: Math.ceil((rec.resetAt - now) / 1000) };
  }
  rec.count++;
  return { allowed: true };
}

function clearRateLimit(ip) {
  loginAttempts.delete(ip);
}

function generateToken() {
  return crypto.randomBytes(32).toString("hex");
}

function isSecureRequest(req) {
  const proto = req.headers && req.headers["x-forwarded-proto"];
  if (proto && String(proto).split(",")[0].trim().toLowerCase() === "https") return true;
  return !!(req.socket && req.socket.encrypted);
}

// Strict same-origin CORS guard (fixes arbitrary origin reflection vulnerability)
function applyCorsHeaders(req, res) {
  const origin = req.headers && req.headers.origin;
  if (!origin) return;
  const host = req.headers && req.headers.host;
  const allowedEnv = (getEnv("ALLOWED_ORIGINS") || "")
    .split(",")
    .map(s => s.trim())
    .filter(Boolean);

  let allowed = false;
  try {
    const u = new URL(origin);
    if (host && u.host === host) allowed = true;
    if (allowedEnv.includes(origin)) allowed = true;
  } catch (e) {
    allowed = false;
  }
  if (allowed) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  }
}

function getAuthenticatedUser(req, store) {
  const cfg = getAuthConfig();
  if (cfg.mode === "open") {
    return { name: "City Church Staff", email: "local", role: "admin", ministry: null, authMode: "open" };
  }
  const cookies = parseCookies(req);
  if (!cookies.session) return null;
  const user = store.getSession(cookies.session);
  return user ? { ...user, authMode: cfg.mode } : null;
}

function authenticateCredentials({ email, password }) {
  const cfg = getAuthConfig();
  if (cfg.mode === "open") {
    return { name: "City Church Staff", email: "local", role: "admin", ministry: null };
  }
  if (cfg.mode === "multi") {
    const normEmail = String(email || "").trim().toLowerCase();
    const user = cfg.staffUsers.find(u => u.email === normEmail);
    if (user && safeEqual(password, user.password)) {
      return { name: user.name, email: user.email, role: user.role, ministry: user.ministry };
    }
    // Optional fallback: if DASHBOARD_PASSWORD is also set and no email was given
    if (!normEmail && cfg.password && safeEqual(password, cfg.password)) {
      return { name: "City Church Staff", email: "staff", role: "staff", ministry: null };
    }
    return null;
  }
  if (cfg.password && safeEqual(password, cfg.password)) {
    return { name: "City Church Staff", email: "staff", role: "admin", ministry: null };
  }
  return null;
}

function buildSessionCookie(token, req) {
  const parts = [
    "session=" + token,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=" + Math.floor(SESSION_TTL_MS / 1000),
  ];
  if (isSecureRequest(req)) parts.push("Secure");
  return parts.join("; ");
}

function buildClearSessionCookie(req) {
  const parts = ["session=", "Path=/", "HttpOnly", "SameSite=Lax", "Max-Age=0"];
  if (isSecureRequest(req)) parts.push("Secure");
  return parts.join("; ");
}

function renderLoginPage(churchName = "City Church Chicago") {
  const cfg = getAuthConfig();
  const isMulti = cfg.mode === "multi";
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${churchName} — Sign In</title>
<link href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600;700&display=swap" rel="stylesheet">
<style>
*{margin:0;padding:0;box-sizing:border-box}
body{font-family:"Geist",system-ui,sans-serif;background:#ebebef;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:20px}
.login-card{background:#fff;border-radius:28px;box-shadow:0 12px 44px rgba(70,80,130,.12);padding:44px 36px;width:100%;max-width:400px;text-align:center}
.login-logo{width:56px;height:56px;margin:0 auto 14px;border-radius:14px;object-fit:contain}
.login-title{font-size:22px;font-weight:750;color:#15151a;margin-bottom:4px;letter-spacing:-.03em}
.login-sub{font-size:13.5px;color:#656571;margin-bottom:26px}
.login-input{width:100%;padding:12px 16px;border:1.5px solid #ECEEF5;border-radius:12px;font-size:15px;font-family:inherit;outline:none;transition:border-color .15s;margin-bottom:12px;background:#F9FAFD}
.login-input:focus{border-color:#15151a;background:#fff}
.login-btn{width:100%;padding:13px;background:#15151a;color:#fff;border:none;border-radius:999px;font-size:15px;font-weight:650;font-family:inherit;cursor:pointer;margin-top:6px;transition:opacity .15s}
.login-btn:hover{opacity:.88}
.login-error{color:#E25555;font-size:13px;margin-top:12px;display:none;background:#FFF5F5;padding:9px 12px;border-radius:10px}
</style></head><body>
<div class="login-card">
  <img src="/logo.png" class="login-logo" alt="Logo" onerror="this.style.display='none'">
  <div class="login-title">${churchName}</div>
  <div class="login-sub">${isMulti ? "Sign in with your staff account" : "Enter the staff dashboard password"}</div>
  <form id="lf" onsubmit="return doLogin(event)">
    ${isMulti ? '<input type="email" class="login-input" id="email" placeholder="Staff email" autocomplete="username" autofocus required>' : ""}
    <input type="password" class="login-input" id="pw" placeholder="Password" autocomplete="current-password" ${isMulti ? "" : "autofocus"} required>
    <button type="submit" class="login-btn">Sign In</button>
    <div class="login-error" id="err"></div>
  </form>
</div>
<script>
function doLogin(e){
  e.preventDefault();
  var emailEl=document.getElementById("email");
  var email=emailEl?emailEl.value:"";
  var pw=document.getElementById("pw").value;
  var err=document.getElementById("err");
  err.style.display="none";
  fetch("/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({email:email,password:pw})})
    .then(function(r){return r.json().then(function(d){return{ok:r.ok,data:d}})})
    .then(function(r){
      if(r.ok){window.location.reload();}
      else{err.textContent=r.data.error||"Sign-in failed";err.style.display="block";}
    }).catch(function(){err.textContent="Connection error";err.style.display="block";});
  return false;
}
</script></body></html>`;
}

module.exports = {
  SESSION_TTL_MS,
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
};

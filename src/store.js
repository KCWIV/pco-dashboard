const fs = require("fs");
const path = require("path");
const { DATA_DIR, ROOT_DIR } = require("./config");

// Persistent storage layer:
// Uses Node's built-in `node:sqlite` (DatabaseSync, Node 22.5+) when available,
// with a seamless JSON-file fallback for older Node runtimes (e.g. Render Node 18/20).

let DatabaseSync = null;
try {
  ({ DatabaseSync } = require("node:sqlite"));
} catch (e) {
  DatabaseSync = null;
}

function createStore(options = {}) {
  const dataDir = options.dataDir || DATA_DIR;
  const useMemory = options.memory === true;
  const legacyFTFile = options.legacyFTFile !== undefined
    ? options.legacyFTFile
    : path.join(ROOT_DIR, ".ft-assignments.json");

  if (!useMemory) {
    fs.mkdirSync(dataDir, { recursive: true });
  }

  let db = null;
  let backend = "json";
  const jsonFile = path.join(dataDir, "store.json");
  let memState = {
    kv_cache: {},
    ft_assignments: {},
    followup_actions: {},
    settings: {},
    sessions: {},
    prayer_seen: {},
    audit_log: [],
  };

  if (DatabaseSync && options.forceJson !== true) {
    const dbPath = useMemory ? ":memory:" : path.join(dataDir, "dashboard.sqlite");
    db = new DatabaseSync(dbPath);
    backend = "sqlite";
    db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS kv_cache (
        key TEXT PRIMARY KEY,
        ts INTEGER NOT NULL,
        payload TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS ft_assignments (
        item_key TEXT PRIMARY KEY,
        team TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS followup_actions (
        item_key TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        note TEXT,
        actor TEXT,
        snooze_until INTEGER,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sessions (
        token TEXT PRIMARY KEY,
        user_json TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS prayer_seen (
        submission_id TEXT PRIMARY KEY,
        seen_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS audit_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        actor TEXT,
        role TEXT,
        action TEXT NOT NULL,
        detail TEXT
      );
    `);
  } else if (!useMemory) {
    try {
      const raw = JSON.parse(fs.readFileSync(jsonFile, "utf8"));
      memState = { ...memState, ...raw };
    } catch (e) {
      // fresh store
    }
  }

  function persistJson() {
    if (backend !== "json" || useMemory) return;
    try {
      const tmp = jsonFile + ".tmp";
      fs.writeFileSync(tmp, JSON.stringify(memState, null, 2));
      fs.renameSync(tmp, jsonFile);
    } catch (e) {
      console.log("⚠ Failed to persist JSON store:", e.message);
    }
  }

  const store = {
    backend,

    // ── KV Cache ──────────────────────────────────────────────────────────
    getCache(key) {
      if (db) {
        const row = db.prepare("SELECT ts, payload FROM kv_cache WHERE key = ?").get(key);
        if (!row) return null;
        try { return { ts: row.ts, payload: JSON.parse(row.payload) }; }
        catch (e) { return null; }
      }
      return memState.kv_cache[key] || null;
    },

    setCache(key, payload) {
      const ts = Date.now();
      if (db) {
        db.prepare("INSERT OR REPLACE INTO kv_cache (key, ts, payload) VALUES (?, ?, ?)").run(
          key, ts, JSON.stringify(payload)
        );
      } else {
        memState.kv_cache[key] = { ts, payload };
        persistJson();
      }
      return ts;
    },

    clearCache(key) {
      if (db) {
        if (key) db.prepare("DELETE FROM kv_cache WHERE key = ?").run(key);
        else db.prepare("DELETE FROM kv_cache").run();
      } else {
        if (key) delete memState.kv_cache[key];
        else memState.kv_cache = {};
        persistJson();
      }
    },

    // ── First-timer shadow team assignments ──────────────────────────────
    getFTAssignments() {
      if (db) {
        const rows = db.prepare("SELECT item_key, team FROM ft_assignments").all();
        const out = {};
        for (const r of rows) out[r.item_key] = r.team;
        return out;
      }
      return { ...memState.ft_assignments };
    },

    setFTAssignment(key, team) {
      if (db) {
        if (team) {
          db.prepare("INSERT OR REPLACE INTO ft_assignments (item_key, team, updated_at) VALUES (?, ?, ?)").run(
            key, String(team), Date.now()
          );
        } else {
          db.prepare("DELETE FROM ft_assignments WHERE item_key = ?").run(key);
        }
      } else {
        if (team) memState.ft_assignments[key] = String(team);
        else delete memState.ft_assignments[key];
        persistJson();
      }
    },

    // ── Follow-up care inbox state (done / snoozed) ──────────────────────
    getFollowUpActions() {
      const now = Date.now();
      if (db) {
        const rows = db.prepare("SELECT item_key, status, note, actor, snooze_until, updated_at FROM followup_actions").all();
        const out = {};
        for (const r of rows) {
          // Auto-expire snoozes whose deadline passed
          if (r.status === "snoozed" && r.snooze_until && r.snooze_until < now) continue;
          out[r.item_key] = {
            status: r.status,
            note: r.note || "",
            actor: r.actor || "Staff",
            snoozeUntil: r.snooze_until || null,
            updatedAt: r.updated_at,
          };
        }
        return out;
      }
      const out = {};
      for (const [k, v] of Object.entries(memState.followup_actions || {})) {
        if (v.status === "snoozed" && v.snoozeUntil && v.snoozeUntil < now) continue;
        out[k] = v;
      }
      return out;
    },

    setFollowUpAction(itemKey, { status, note = "", actor = "Staff", snoozeDays = 30 }) {
      const updatedAt = Date.now();
      const snoozeUntil = status === "snoozed" ? updatedAt + snoozeDays * 86400000 : null;
      if (db) {
        if (!status || status === "open") {
          db.prepare("DELETE FROM followup_actions WHERE item_key = ?").run(itemKey);
        } else {
          db.prepare(
            "INSERT OR REPLACE INTO followup_actions (item_key, status, note, actor, snooze_until, updated_at) VALUES (?, ?, ?, ?, ?, ?)"
          ).run(itemKey, status, String(note || ""), String(actor || "Staff"), snoozeUntil, updatedAt);
        }
      } else {
        if (!status || status === "open") delete memState.followup_actions[itemKey];
        else memState.followup_actions[itemKey] = { status, note: String(note || ""), actor: String(actor || "Staff"), snoozeUntil, updatedAt };
        persistJson();
      }
    },

    // ── Admin settings overrides ─────────────────────────────────────────
    getSettings() {
      if (db) {
        const row = db.prepare("SELECT value FROM settings WHERE key = 'church_config'").get();
        if (!row) return {};
        try { return JSON.parse(row.value); } catch (e) { return {}; }
      }
      return { ...(memState.settings.church_config || {}) };
    },

    saveSettings(partial) {
      const current = store.getSettings();
      const merged = { ...current, ...partial };
      if (db) {
        db.prepare("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('church_config', ?, ?)").run(
          JSON.stringify(merged), Date.now()
        );
      } else {
        memState.settings.church_config = merged;
        persistJson();
      }
      return merged;
    },

    // ── Persistent staff sessions ────────────────────────────────────────
    createSession(token, user, ttlMs = 7 * 24 * 60 * 60 * 1000) {
      const now = Date.now();
      const expiresAt = now + ttlMs;
      if (db) {
        db.prepare("INSERT OR REPLACE INTO sessions (token, user_json, expires_at, created_at) VALUES (?, ?, ?, ?)").run(
          token, JSON.stringify(user), expiresAt, now
        );
      } else {
        memState.sessions[token] = { user, expiresAt, createdAt: now };
        persistJson();
      }
    },

    getSession(token) {
      if (!token) return null;
      const now = Date.now();
      if (db) {
        const row = db.prepare("SELECT user_json, expires_at FROM sessions WHERE token = ?").get(token);
        if (!row) return null;
        if (row.expires_at < now) {
          db.prepare("DELETE FROM sessions WHERE token = ?").run(token);
          return null;
        }
        try { return JSON.parse(row.user_json); } catch (e) { return null; }
      }
      const s = memState.sessions[token];
      if (!s) return null;
      if (s.expiresAt < now) {
        delete memState.sessions[token];
        persistJson();
        return null;
      }
      return s.user;
    },

    deleteSession(token) {
      if (!token) return;
      if (db) {
        db.prepare("DELETE FROM sessions WHERE token = ?").run(token);
      } else {
        delete memState.sessions[token];
        persistJson();
      }
    },

    pruneSessions() {
      const now = Date.now();
      if (db) {
        db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(now);
      } else {
        let changed = false;
        for (const [t, s] of Object.entries(memState.sessions)) {
          if (s.expiresAt < now) { delete memState.sessions[t]; changed = true; }
        }
        if (changed) persistJson();
      }
    },

    // ── Prayer webhook deduplication (survives Render restarts!) ─────────
    hasPrayerSeen(subId) {
      if (db) {
        return !!db.prepare("SELECT 1 FROM prayer_seen WHERE submission_id = ?").get(String(subId));
      }
      return !!memState.prayer_seen[String(subId)];
    },

    markPrayerSeen(subId) {
      const now = Date.now();
      if (db) {
        db.prepare("INSERT OR REPLACE INTO prayer_seen (submission_id, seen_at) VALUES (?, ?)").run(String(subId), now);
        // Keep last 5,000 entries
        db.prepare(
          "DELETE FROM prayer_seen WHERE submission_id NOT IN (SELECT submission_id FROM prayer_seen ORDER BY seen_at DESC LIMIT 5000)"
        ).run();
      } else {
        memState.prayer_seen[String(subId)] = now;
        const keys = Object.keys(memState.prayer_seen);
        if (keys.length > 5000) delete memState.prayer_seen[keys[0]];
        persistJson();
      }
    },

    unmarkPrayerSeen(subId) {
      if (db) {
        db.prepare("DELETE FROM prayer_seen WHERE submission_id = ?").run(String(subId));
      } else {
        delete memState.prayer_seen[String(subId)];
        persistJson();
      }
    },

    // ── Audit log ────────────────────────────────────────────────────────
    logAudit({ actor = "Staff", role = "staff", action, detail = "" }) {
      const ts = Date.now();
      if (db) {
        db.prepare("INSERT INTO audit_log (ts, actor, role, action, detail) VALUES (?, ?, ?, ?, ?)").run(
          ts, String(actor), String(role), String(action), String(detail).slice(0, 1000)
        );
      } else {
        memState.audit_log.unshift({ ts, actor, role, action, detail: String(detail).slice(0, 1000) });
        if (memState.audit_log.length > 500) memState.audit_log.length = 500;
        persistJson();
      }
    },

    getAuditLog(limit = 50) {
      if (db) {
        return db.prepare("SELECT ts, actor, role, action, detail FROM audit_log ORDER BY ts DESC LIMIT ?").all(limit);
      }
      return (memState.audit_log || []).slice(0, limit);
    },

    close() {
      if (db) db.close();
    },
  };

  // Auto-migrate legacy .ft-assignments.json on first boot if store is empty
  if (legacyFTFile && Object.keys(store.getFTAssignments()).length === 0) {
    try {
      if (fs.existsSync(legacyFTFile)) {
        const legacy = JSON.parse(fs.readFileSync(legacyFTFile, "utf8"));
        if (legacy && typeof legacy === "object") {
          for (const [k, v] of Object.entries(legacy)) {
            if (k && v) store.setFTAssignment(k, v);
          }
        }
      }
    } catch (e) {
      // ignore invalid legacy file
    }
  }

  return store;
}

module.exports = { createStore };

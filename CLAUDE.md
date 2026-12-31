# PCO Church Health Dashboard v2 — Project Context

## Project Overview

A web dashboard and Planning Center webhook middleware for **City Church Chicago**, tracking Sunday attendance, City Kids, volunteer & serve team health, Life Groups, birthdays, and pastoral care follow-ups. All Planning Center data is fetched **strictly read-only (`GET`)** and cached in a local SQLite database (`node:sqlite`, with JSON fallback on Node <22.5).

**Run it:** `node server.js` → http://localhost:3000  
**Test it:** `npm test` (`node --test tests/*.test.js`)

## Tech Stack & Architecture

- **Runtime:** Node.js v18+ (zero external npm dependencies; native `node:sqlite` + `node:test` on Node 22.5+)
- **Persistence:** SQLite (`data/dashboard.sqlite`, configurable via `DATA_DIR` for Render Persistent Disk) with automatic JSON fallback (`data/store.json`). Auto-migrates legacy `.ft-assignments.json`.
- **Canonical Sync:** Fetches 52 weeks of weekly Sunday data **once** every 30 minutes (`canonical_52`) and slices any view (`4w / 8w / 12w / 6mo Avg / 1yr Avg` or any individual Sunday) in <10ms.
- **Frontend:** Modular vanilla ES modules (`public/js/...`) + pearl design system (grey ground, white cards, black controls, Geist) (`public/css/app.css`), mobile-responsive sidebar drawer, and global `⌘K` search.

## File Structure

```
pco-dashboard/
├── server.js                   # Clean HTTP router & background cache warmer
├── src/
│   ├── config.js               # Env loader, defaults, church config merger
│   ├── dates.js                # America/Chicago timezone-safe date & birthday math
│   ├── counts.js               # Counting rules: total, kids, adults, at-home Sundays
│   ├── store.js                # SQLite (node:sqlite) + JSON fallback persistence
│   ├── pco.js                  # Read-only PCO client, global rate pacer, pagination
│   ├── sync.js                 # Canonical 52-week sync, view slicer, LG/People/Birthdays
│   ├── auth.js                 # Same-origin CORS, shared/multi-user staff login, rate limit
│   ├── webhooks.js             # Render prayer-card webhook receiver → Slack (SQLite dedup)
│   ├── reports.js              # Unified XSS-safe printable HTML/PDF reports
│   └── assistant.js            # Role-gated, audited "Ask the Dashboard" data agent
├── public/
│   ├── index.html              # Semantic app shell
│   ├── css/app.css             # Pearl design system (desktop + mobile)
│   └── js/
│       ├── app.js              # Router, tab-aware topbar, context CSV export
│       ├── api.js              # API client & v2 demo generator
│       ├── utils.js            # Escaping, formatting, PCO deep links
│       ├── charts.js           # SVG area, stacked/grouped bar, sparkbars
│       ├── drawers.js          # Volunteer, Team, Life Group, Person & Cmd+K drawers
│       └── views/              # pulse, inbox, attendance, citykids, volunteers,
│                               # lifegroups, birthdays, reports, assistant, settings
└── tests/
    └── dashboard.test.js       # Unit tests for read-only guard, dates, store, sync,
                                # webhooks, CORS/XSS, reports, and assistant tiers
```

## Counting Rules (`src/counts.js`)

- **Total** = Sunday Attendance headcounts. Its "CK Main Lvl" area is kids plus teachers, counted by the lobby team, so never add kids on top and never use it as the kids number.
- **Kids** = City Kids room headcounts, never check-ins. No room counts means "not entered" (`null`), not 0, and that Sunday is left out of kids averages.
- **Adults** = total minus kids, only when every service's room counts are in.
- **At-home Sundays** (`atHomeSundays`, editable in Settings; 2026-12-27) show nobody in person, raise no missing-data warning, and are left out of averages and comparisons.
- **Exception:** the 2026-12-23 City Kids Christmas Service has no headcounts, so its room counts come from check-ins (`specialKidsServices`). It is never part of a Sunday total.
- Volunteer numbers cover Sunday to Saturday, so midweek services count.

## Navigation & Views

1. **Home** (`pulse`) — In-the-building total, three follow-ups to start with, last eight Sundays, the rest of Sunday.
2. **Follow-ups** (`inbox`, `birthdays`) — People and Birthdays under one switch. New families and first-time volunteers stay for four in-person Sundays; 15 missing kids are open at a time and refill as they are done.
3. **Attendance** — By service, decisions, new profiles, week by week (or average Sunday per month).
4. **City Kids** — Room capacities, room-count trend, new families, missing kids, room tables. `KUEST Team` is not counted as kids.
5. **Volunteers** — Overview, Teams, Directory.
6. **Life Groups** — Seasons, continuity, group directory.
7. **Search or ask** (`⌘K`) — Finds people, teams and groups, or sends the question to the assistant (`assistant` tab).
8. **Reports & exports**, **Settings** — At the bottom of the sidebar.

## Read-Only Policy (Planning Center)

**This project must never modify Planning Center data.**
- Every PCO request routes through `assertPcoReadOnly()` in `src/pco.js`, throwing before a socket opens on any method other than `GET`.
- `.claude/hooks/pco_readonly_guard.py` blocks write shell commands against `planningcenteronline.com`.
- The prayer-card webhook (`POST /webhooks/pco/form-submission`) sits before staff login, verifies HMAC-SHA256, reads submissions via `GET` only, deduplicates in SQLite, and posts only outbound to Slack.

## Environment Variables (.env)

```
PCO_APP_ID=                 # Planning Center PAT App ID (Viewer-only user recommended)
PCO_SECRET=                 # Planning Center PAT Secret
SKIP_TLS_VERIFY=1           # Local dev ONLY — never set in production
DASHBOARD_PASSWORD=         # Shared staff password (if STAFF_USERS not set)
STAFF_USERS=                # Optional JSON array or email:pw:role:name:ministry;...
DATA_DIR=                   # Optional persistent disk path on Render (default: ./data)
SLACK_PRAYER_WEBHOOK_URL=   # Slack incoming webhook for private prayer channel
PCO_WEBHOOK_SECRET=         # Authenticity Secret of the PCO webhook subscription
PRAYER_FORM_IDS=534490      # Comma-separated form IDs to forward
SLACK_LG_REPORTS_WEBHOOK_URL=   # Optional: Slack webhook for #lg-pastoral-reports (forms in LG_REPORT_FORMS, src/config.js)
ANTHROPIC_API_KEY=          # Optional: enables Claude synthesis in Ask Dashboard
```

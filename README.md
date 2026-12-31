# City Church Chicago — Planning Center Health Dashboard

A church health dashboard and Planning Center → Slack prayer webhook middleware built on zero-dependency Node.js (with native SQLite caching on Node 22.5+).

## Quick Start

```bash
node server.js
```

Open **http://localhost:3000**.

Run automated tests:

```bash
npm test
```

## Key Views

- **Home** — Who was in the building on any Sunday, three follow-ups to start with, the last eight Sundays, and the rest of that Sunday.
- **Follow-ups** — New families, first-time volunteers, volunteers gone quiet, missing kids and birthdays, with `Done` / `Snooze`.
- **Attendance & Growth** — Weekly and normalized **Monthly Avg-per-Sunday** trends, Decisions, and PCO People congregation growth.
- **City Kids** — Room headcounts (never check-ins), room capacity, new families, and missing kids. `KUEST Team` is not counted as kids.
- **Volunteers & Teams** — Confirmed-only volunteer metrics, Position Fill Rate vs Declines/Unanswered, Burnout Watch, Serve Team Health with Team Leaders, and Volunteer Directory.
- **Life Groups** — Year-aware seasons, Connection Rate, year-scoped Active DNR, PCO Group Tag filtering, and group attendance drawers.
- **Birthdays** — Filtered to Core Community (Volunteers & Life Group members) by default with accurate ages and PCO links.
- **Reports Hub** — Print/PDF Leadership Report for any Sunday in the past 52 weeks (including Easter), City Kids YTD Report, New Profiles Report, and CSV exports.
- **Search or ask (`⌘K`)** — Finds people, teams and groups, or asks the role-gated plain-English assistant over the synced cache with audit logging.
- **Settings** — Edit City Kids room capacities, shadow teams, team categories, and view system/audit logs.

## Prayer Requests to Slack (Render Middleware)

`POST /webhooks/pco/form-submission` stays hosted on Render ahead of staff authentication. Every Connect Card submission is HMAC-verified, read back from Planning Center (`GET` only), deduplicated in SQLite so retries never double-post, and forwarded to Slack if "Ask God" or "Thank God" has content.

Each card also shows the submitter's primary email from their Planning Center profile. Tapping the address opens a new message in the device's default mail app.

Required Render environment variables:

```
PCO_APP_ID=...
PCO_SECRET=...
DASHBOARD_PASSWORD=...        # or STAFF_USERS for per-staff roles (admin / ministry_lead / staff)
SLACK_PRAYER_WEBHOOK_URL=...
PCO_WEBHOOK_SECRET=...
PRAYER_FORM_IDS=534490
SLACK_LG_REPORTS_WEBHOOK_URL=...   # optional: forwards Life Group Pastoral Reports to their own channel
DATA_DIR=/var/data            # optional: attach a Render Persistent Disk to preserve SQLite across deploys
```

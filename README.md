# Church Health Dashboard — Planning Center

A local dashboard for tracking volunteer health and attendance from Planning Center.

## Setup (2 minutes)

### Requirements
- [Node.js](https://nodejs.org/) (v14 or newer — most Macs/PCs already have it)

### Run it

1. Unzip this folder somewhere on your computer
2. Open Terminal (Mac) or Command Prompt (Windows)
3. Navigate to the folder:
   ```
   cd pco-dashboard
   ```
4. Start the server:
   ```
   node server.js
   ```
5. Open your browser to: **http://localhost:3000**

### Connect Planning Center

1. Go to https://api.planningcenteronline.com/oauth/applications
2. Scroll to **Personal Access Tokens** → click **Create one now**
3. Give it a name (e.g. "Health Dashboard") and copy the **Application ID** and **Secret**
4. Paste both into the dashboard's connect modal

Your credentials are stored only in memory and are never written to disk.

## Stopping the server
Press `Ctrl+C` in the terminal window.

## Tabs
- **Overview** — at-a-glance stats + 8-week attendance & volunteer charts
- **Volunteers** — show-up rate, declines, blockouts, first-timers, multi-service volunteers
- **Attendance** — weekly breakdown table + trend chart
- **Teams** — per-team coverage cards with color-coded health indicators

## Prayer requests to Slack

Every time someone submits the **Connect Card** in Planning Center, the server posts their "ASK God" and "Thank God" answers to a private Slack channel. Cards with neither answer filled in are skipped.

This needs the deployed (public) copy of the dashboard — Planning Center can't reach `localhost`.

1. **Slack:** go to https://api.slack.com/apps → Create New App → From scratch → **Incoming Webhooks** → turn on → **Add New Webhook to Workspace** → pick the private prayer channel. Copy the webhook URL.
2. **Planning Center:** go to https://api.planningcenteronline.com/webhooks → add a subscription with URL `https://<your-dashboard-host>/webhooks/pco/form-submission` and tick only **people.v2.events.form_submission.created**. Open the new subscription and copy its **Authenticity Secret**.
3. **Hosting (Render → Environment):** add
   ```
   SLACK_PRAYER_WEBHOOK_URL=<the Slack webhook URL>
   PCO_WEBHOOK_SECRET=<the Authenticity Secret>
   ```
   and redeploy.
4. Submit a test Connect Card with something in "ASK God". It should appear in Slack within a few seconds.

To also forward the standalone "Ask God / Thank God" form, add `PRAYER_FORM_IDS=534490,503695`.

Each card also shows the submitter's primary email from their Planning Center profile, with an **Email in Gmail** button. It opens a new draft to that person: in the Gmail app on phones, or in Gmail on the web on computers. The button uses Render's automatic `RENDER_EXTERNAL_URL`; without it, it links straight to Gmail on the web.

Treat the Slack webhook URL like a password: anyone who has it can post to the channel.

### Life Group Pastoral Reports

The same webhook also forwards every **Life Group Pastoral Report - 2027** submission (form `1155111`) to its own channel, with the leader's name and all four answers. To turn it on:

1. **Slack:** in the same Slack app → **Incoming Webhooks** → **Add New Webhook to Workspace** → pick `#lg-pastoral-reports`. Copy that new URL (each channel has its own).
2. **Render → Environment:** add `SLACK_LG_REPORTS_WEBHOOK_URL=<that URL>` and redeploy.

No Planning Center change is needed: the existing subscription already fires for every form. For a new season's form, add its form and field IDs to `LG_REPORT_FORMS` in server.js.

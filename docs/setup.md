# Setup Guide

## Prerequisites

- Node.js 18 or newer
- MySQL 8 (running locally or reachable over the network)
- npm (comes with Node.js)

## 1. Get the code

```bash
git clone https://github.com/martino49/EduLMS.git
cd EduLMS
npm install
```

## 2. Configure the environment

```bash
cp .env.example .env
```

Edit `.env` and set at least:

| Variable | Purpose |
| --- | --- |
| `SESSION_SECRET` | Session signing secret — use a long random string |
| `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` | MySQL connection |
| `PORT` | HTTP port (default `3000`) |
| `APP_URL` | Base URL of the app (used in links and emails) |

Optional integrations (the app runs without them):

- `EMAIL_*` — email delivery (optional). If missing, the app logs
  "Email credentials missing. Email service will be disabled." and continues
  (verification/reset codes are printed to the console instead).
- `MPESA_*` — M-Pesa STK Push (see [M-Pesa Integration](mpesa-integration.md)).
- `SMS_*`, `TWILIO_*` — SMS provider credentials.
- `FILE_DOWNLOAD_SECRET` — signing secret for protected file downloads.

## 3. Create the database

```sql
CREATE DATABASE edulms CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
```

## 4. Create the schema

```bash
npm run migrate
```

> **WARNING — fresh installs only.** `scripts/migrate.js` DROPS 33 existing
> tables and recreates the full 36-table schema (`users`, `roles`, `courses`,
> `enrollments`, `assignments`, `submissions`, `grades`, `payments`,
> `fee_structures`, `notifications`, `audit_logs`, `attendance`,
> `announcements`, `system_settings`, `course_materials`, `students`,
> `mpesa_errors`, `mpesa_callbacks`, `sms_logs`, ...). Running it against a
> database that contains data you care about will destroy that data. On an
> existing database, apply schema changes manually instead (`CREATE TABLE IF
> NOT EXISTS` / `ALTER TABLE` statements).

## 5. Seed default accounts

```bash
npm run seed
```

Creates the four role accounts (all passwords `password123` — change them
immediately in any real environment):

| Role | Email |
| --- | --- |
| Admin | admin@edulms.com |
| Instructor | instructor@edulms.com |
| Student | student@edulms.com |
| Finance Officer | finance@edulms.com |

## 6. Run

```bash
npm run dev     # development (nodemon, view auto-reload)
npm start       # plain node
```

Notes:

- If port `3000` is busy the server automatically tries the next port (`3001`).
- Sessions are stored in MySQL (`express-mysql-session`); the `sessions` table
  is created automatically on first use.
- Uploads (course materials, submissions) are stored under `public/uploads/`
  in local development; on Vercel they go to a Vercel Blob store instead
  (README → "File Uploads & Storage").
- Views are re-read on every request in development; controllers and routes
  require a restart (or nodemon reload).

## 7. Verify

| Check | Expected |
| --- | --- |
| `GET /` | Landing page (200) |
| `GET /status` | JSON `{ status: "operational", ... }` |
| `GET /health` | JSON `{ status: "OK", database: "Connected", ... }` |
| `GET /auth/login` | Login page |
| Log in as each seeded account | Redirects to the role dashboard |
| Admin: `/system/system-health` | Live counts, database status, uptime |

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `ECONNREFUSED 127.0.0.1:3306` | MySQL not running or wrong `DB_*` values |
| `Access denied for user` | Wrong `DB_USER`/`DB_PASSWORD`; note the app reads `.env` from the project root |
| Port already in use | Change `PORT`, or find the holder: `Get-NetTCPConnection -LocalPort 3000` (Windows) / `lsof -i :3000` (macOS/Linux) |
| Emails not sending | Set the `EMAIL_*` credentials; the "Email service will be disabled" log line is informational (the app runs fine without email) |
| M-Pesa prompts never arrive | Check `MPESA_CALLBACK_URL` points at a publicly reachable `{APP_URL}/payments/mpesa-callback` (use a tunnel such as ngrok in development) |
| Blank page after a code change | Views reload per request; controllers/routes need a server restart |

## Useful scripts

| Script | Purpose |
| --- | --- |
| `npm run lint` | ESLint over the codebase |
| `npm test` | Jest unit tests (no database needed) |
| `npm run test:smoke` | Module-contract checks (every module loads and exports what routes call) |
| `npm run test:routes` | Endpoint availability check (needs a running server) |
| `npm run test:auth` | Registration / login / password-reset flow check (needs a running server) |
| `npm run test:attendance` | Attendance flow check (needs a running server) |
| `npm run migrate` | Schema creation — **destructive on existing data** |
| `npm run seed` | Default accounts and baseline data |
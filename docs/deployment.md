# Deployment Guide

The production site runs on **Vercel** (Node serverless) with a managed MySQL
database (e.g. AlwaysData) and a **Vercel Blob** store for uploads:
`https://edulms-iota.vercel.app` — every push to `master` redeploys
automatically from GitHub.

A traditional VM/container deployment is also supported (last section).

## Production checklist (Vercel)

### Environment variables

Set in Vercel → Project → Settings → Environment Variables (Production +
Preview):

1. `SESSION_SECRET` — a long random string (sessions persist in MySQL via
   `express-mysql-session`; a leaked secret allows session forgery).
2. `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` — MySQL
   credentials with a dedicated user (not root). The database must be
   reachable from Vercel's network.
3. `APP_URL` — the public origin (used in generated links and emails).
4. `MPESA_ENVIRONMENT`, `MPESA_CONSUMER_KEY`, `MPESA_CONSUMER_SECRET`,
   `MPESA_BUSINESS_SHORTCODE`, `MPESA_PASSKEY` — Daraja credentials, plus a
   publicly reachable HTTPS `MPESA_CALLBACK_URL` of
   `{APP_URL}/payments/mpesa-callback`.
5. `BLOB_READ_WRITE_TOKEN` — **required for uploads**. Added automatically
   when a Vercel Blob store is linked to the project (Storage → create/connect
   store). Without it the app runs, but uploads show a clear
   "storage not configured" message.
6. `EMAIL_USER` / `EMAIL_PASSWORD` (optional) — leave unset to run without
   email; verification/reset codes are logged to the runtime console.
7. `FILE_DOWNLOAD_SECRET` — random value signing protected download tokens.

`NODE_ENV=production` and `VERCEL=1` are set by the platform automatically.

### Database

- Fresh database: run `npm run migrate` once from a local checkout pointed at
  it (destructive — see the warning in [Setup](setup.md)).
- `npm run seed` is optional in production; if used, change all default
  passwords immediately. The production admin account can also be created
  through registration or directly in the `users` table (bcrypt-hashed
  password).
- Schedule regular MySQL backups (hosting panel or `mysqldump`). The admin
  **System → Backup** page (`/admin/system/backup`) documents the operational
  procedure.

### Serverless constraints (handled in code — do not regress)

- The filesystem is read-only except `/tmp`: no log files or upload
  directories are created at boot when `VERCEL` is set (see `app.js` logging
  setup, `app/middleware/upload.js`, `app/services/fileService.js`). A
  load-time `mkdirSync` on the read-only path once crashed every invocation
  with `FUNCTION_INVOCATION_FAILED` — that is the failure mode to avoid.
- Uploads stage in `/tmp`, are auto-compressed (images), and go to the Blob
  store (`app/services/storageService.js`). Downloads stream through
  authorized app routes — never direct blob links (some ISP DNS resolvers
  route blob CDNs to unreachable edges).
- `server.js` is the Vercel entry point: it wraps the app load and reports
  boot failures as JSON instead of an opaque `FUNCTION_INVOCATION_FAILED`.
- Vercel rejects request bodies larger than ~4.5 MB before the application
  runs, so uploads on serverless are effectively capped there.

### Security posture (built in)

- `helmet` with a Content-Security-Policy (CDN allowlist for Bootstrap,
  jQuery, DataTables, Chart.js, Font Awesome).
- `express-rate-limit` on authentication submissions (login/register/reset);
  GET requests are exempt so page loads are never throttled.
- bcrypt password hashing; role-based middleware on every portal mount
  (`/admin`, `/student`, `/instructor`, `/finance`).
- File downloads enforce authorization: materials → course instructor,
  enrolled students, admin; submission files → owning instructor only.
- Note: the app does not currently use CSRF tokens on form POSTs — acceptable
  for same-origin use; add a CSRF layer if you expose the app more widely.

## Post-deploy verification

| Endpoint | Expect |
| --- | --- |
| `GET /` | Landing page 200 |
| `GET /health` | `{"status":"OK","database":"Connected",...}` JSON |
| `GET /status` | `{"status":"operational",...}` JSON |
| `GET /auth/login` | Login page 200 |
| Instructor → course → Materials | upload a file; the DB row gets a `*.blob.vercel-storage.com` URL |
| Student → assignment → submit | file submission stores a blob URL; instructor can download it |
| Admin login → `/admin/system/system-health` | Live counts, `Healthy` database status |
| Admin login → `/admin/system/audit-logs` | Audit rows render, Export CSV works |

## CI

`.github/workflows/ci.yml` runs ESLint, Jest unit tests and the module smoke
check on every push to `master`. All three pass without a database.

## Alternative: VM / container deployment

Run the app under a supervisor so it restarts on crash:

```bash
# pm2
pm2 start app.js --name edulms
pm2 save

# or a systemd unit
# ExecStart=/usr/bin/node /opt/EduLMS/app.js
# WorkingDirectory=/opt/EduLMS
# Restart=always
# Environment=NODE_ENV=production
```

The app registers graceful shutdown handlers (SIGINT/SIGTERM) that close the
MySQL pool cleanly. Without `VERCEL` set:

- Uploads are stored on local disk under `public/uploads/` — persist and back
  up that directory; it is not recreated by migrate.
- Morgan access/error logs are written to `storage/logs/`.
- Terminate HTTPS at your proxy (nginx/Caddy/cloud load balancer) and forward
  to `PORT` (default 3000; the server tries the next port if busy — pin
  `PORT` explicitly in production). `trust proxy` is set so rate limiting
  sees real client IPs.
# Deployment Guide

## Production checklist

### Environment

1. `NODE_ENV=production`
2. A long random `SESSION_SECRET` (sessions persist in MySQL via
   `express-mysql-session`, so a leaked secret allows session forgery).
3. Real database credentials with a dedicated MySQL user (not root).
4. Real `MPESA_ENVIRONMENT=production`, production Daraja credentials
   (shortcode, passkey) and a publicly reachable HTTPS `MPESA_CALLBACK_URL`
   of `{APP_URL}/payments/mpesa-callback`.
5. SMTP credentials for email; SMS provider keys if SMS is used.
6. `FILE_DOWNLOAD_SECRET` set to a random value.
7. `APP_URL` set to the public origin (used in generated links and emails).

### Database

- Create the schema on a **fresh** database only via `npm run migrate`
  (it drops and recreates 19 tables — see the warning in
  [Setup](setup.md)). For upgrades to an existing database, apply
  `CREATE TABLE IF NOT EXISTS` / `ALTER TABLE` statements by hand.
- Schedule regular MySQL backups. The admin **System → Backup** page
  (`/admin/system/backup`) documents the operational procedure.
- `npm run seed` is optional in production; if used, change all default
  passwords immediately.

### Process management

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

The app registers graceful shutdown handlers (SIGINT/SIGTERM/SIGUSR2) that
close the MySQL pool cleanly.

### Reverse proxy / TLS

- Terminate HTTPS at your proxy (nginx/Caddy/cloud load balancer) and forward
  to `PORT` (default 3000). If the port is busy at boot the server falls back
  to `30001` — pin `PORT` explicitly in production to avoid surprises.
- Set `trust proxy` at the app/proxy level so rate limiting sees real client
  IPs.

### Security posture (built in)

- `helmet` with a Content-Security-Policy (CDN allowlist for Bootstrap,
  jQuery, DataTables, Chart.js, Font Awesome).
- `express-rate-limit` on authentication routes (login/register/forgot);
  GET requests are exempt so page loads are never throttled.
- bcrypt password hashing, role-based middleware on every mount
  (`/admin`, `/student`, `/instructor`, `/finance`, `/system`).
- Note: the app does not currently use CSRF tokens on form POSTs — acceptable
  for same-origin use; add a CSRF layer if you expose the app more widely.

### Uploads

- Course materials and submission files are stored on local disk (multer).
  Persist and back up the uploads directory; it is not recreated by migrate.

## Post-deploy verification

| Endpoint | Expect |
| --- | --- |
| `GET /` | Landing page 200 |
| `GET /status` | `{"status":"operational",...}` JSON |
| `GET /auth/login` | Login page 200 |
| Admin login → `/system/system-health` | Live counts, `Healthy` database status |
| Admin login → `/admin/system/audit-logs` | Audit rows render, Export CSV works |
| Finance login → `/finance/dashboard` | Dashboard renders with live figures |
| Student login → `/student/dashboard` | Dashboard renders |

## CI

`.github/workflows/ci.yml` runs ESLint, Jest unit tests and the module smoke
check on every push to `master`. All three pass without a database.

## Serverless (Vercel) note

`vercel.json` targets the Node serverless function. Constraints:

- Do not write local files when `VERCEL` is set (see logging setup in
  `app.js`) — uploads and sessions require stateful infrastructure.
- Provide `DB_*` variables plus a managed MySQL instance reachable from
  Vercel.
- A traditional VM/container deployment (as above) is the recommended path
  for full functionality (uploads, STK callbacks, cron jobs).
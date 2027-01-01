# EduLMS - Learning Management System

A comprehensive Learning Management System with M-Pesa payment integration,
built for educational institutions.

## Features

- **Multi-role system**: Admin, Instructor, Student, Finance Officer
- **Course management**: create, manage, and enroll in courses
- **Course materials & assignment submissions**: file uploads with automatic
  image compression, stored in Vercel Blob (serverless) or on local disk, and
  served through access-controlled download routes
- **Assignments**: file/text submissions with grading
- **Attendance tracking** and grade management
- **M-Pesa payments**: fee structures, STK push, payment reports
- **Invoicing**: generate, send, and print student invoices
- **PDF reports**: academic and financial reports (CSV/Excel/PDF export)
- **Notifications**: notification center with bulk actions and per-user inboxes
- **Weekly timetable & cohorts**: instructor-managed class schedules, course
  sections/intake groups, and cohort-aware student enrolment
- **Role calendars**: students and instructors see classes, deadlines, and
  cohort dates in one place
- **Certificates**: course completion certificates
- **Audit logging** of user activity with CSV export
- **System health**: live database and usage dashboard (`GET /health`)
- **Email and SMS notifications** — email flows use 6-digit verification and
  reset codes (no links). Email is optional: with no mail credentials
  configured the app runs normally and codes are printed to the server console

## Screenshots

Scroll sideways — one screen at a time:

<table>
  <tr>
    <td align="center"><img src="docs/screenshots/01-landing.png" width="880" alt="Landing page"><br><em>01 · Landing page</em></td>
    <td align="center"><img src="docs/screenshots/02-login.png" width="880" alt="Login"><br><em>02 · Login</em></td>
    <td align="center"><img src="docs/screenshots/03-admin-dashboard.png" width="880" alt="Admin dashboard"><br><em>03 · Admin dashboard</em></td>
    <td align="center"><img src="docs/screenshots/04-admin-users.png" width="880" alt="Users"><br><em>04 · Users</em></td>
    <td align="center"><img src="docs/screenshots/05-admin-courses.png" width="880" alt="Courses"><br><em>05 · Courses</em></td>
    <td align="center"><img src="docs/screenshots/06-admin-enrollments.png" width="880" alt="Enrollments"><br><em>06 · Enrollments</em></td>
    <td align="center"><img src="docs/screenshots/07-admin-finance.png" width="880" alt="Finance overview"><br><em>07 · Finance overview</em></td>
    <td align="center"><img src="docs/screenshots/08-admin-grades.png" width="880" alt="Grades"><br><em>08 · Grades</em></td>
    <td align="center"><img src="docs/screenshots/09-admin-health.png" width="880" alt="System health"><br><em>09 · System health</em></td>
  </tr>
</table>

Captured against the seeded development database with `npm run screenshots`
(playwright-core + the system Edge browser — no browser download required).

## Tech Stack

- **Backend**: Node.js, Express.js
- **Database**: MySQL (mysql2, connection pool)
- **Template engine**: EJS (express-ejs-layouts)
- **Auth**: Passport.js (local strategy), express-session, role-based middleware
- **Payments**: M-Pesa STK Push (Daraja)
- **File storage**: Vercel Blob on serverless, local disk in development
- **Image optimization**: sharp (automatic resize + compression on upload)
- **PDF**: PDFKit
- **Security**: helmet CSP, express-rate-limit, bcrypt password hashing

## Requirements

- Node.js 18+
- MySQL 8

## Installation

```bash
# Clone the repository
git clone https://github.com/martino49/EduLMS.git
cd EduLMS

# Install dependencies
npm install

# Configure environment variables
cp .env.example .env
# Edit .env with your database and service credentials (never commit .env)

# Create the schema and seed the database
# WARNING: npm run migrate is for FRESH installs only — it drops and
# recreates 36 tables (users, roles, courses, payments, ...).
# Never run it against a database that holds real data. See docs/setup.md.
npm run migrate
npm run seed
```

## Running

```bash
# Development (with nodemon)
npm run dev

# Production
NODE_ENV=production npm start
```

The server runs on `PORT` (default 3000; it tries the next port if busy).
`GET /health` reports database health as JSON.

## Default Accounts

Created by `npm run seed` (development only — change the passwords immediately):

| Role            | Email                  | Password    |
| --------------- | ---------------------- | ----------- |
| Admin           | admin@edulms.com       | password123 |
| Instructor      | instructor@edulms.com  | password123 |
| Student         | student@edulms.com     | password123 |
| Finance Officer | finance@edulms.com     | password123 |

The login page lists these test accounts only when `NODE_ENV=development`;
they are hidden in production deployments.

## File Uploads & Storage

Uploads (course materials, assignment submissions) work in two modes, chosen
automatically by `app/services/storageService.js`:

- **Serverless (Vercel)**: multer stages files in `/tmp`, then they are stored
  in a **Vercel Blob** store. The store is linked to the project in the Vercel
  dashboard, which injects `BLOB_READ_WRITE_TOKEN` — no manual key handling.
- **Local development**: files are stored under `public/uploads/` as before.

Every uploaded image is optimized automatically
(`app/services/compressionService.js`): dimensions capped at 1920px, JPEG/WebP
re-encoded at quality 80, PNG at maximum lossless effort. Non-image files
(PDF, DOC, ZIP, text) pass through untouched — they are already-compressed
formats. The optimizer never fails an upload, and the smaller of
original/optimized is always kept.

Downloads always stream through authorized app routes rather than direct blob
links (some ISP DNS resolvers route blob CDNs to unreachable edges, and the
app routes add access control):

- `/courses/materials/:id/download` — course instructor, enrolled students, admin
- `/instructor/submissions/:id/download` — owning instructor (original filename preserved)

> **Platform limit**: Vercel rejects request bodies larger than ~4.5 MB before
> the application runs, so uploads on serverless are effectively capped there.

## Tests & Quality

```bash
npm run lint             # ESLint
npm test                 # Jest unit tests (utils, validators, report/security guards) — no DB needed
npm run test:smoke       # module-contract checks (every module loads + exports what routes call)
npm run test:all         # Jest + smoke together
npm run test:routes      # endpoint availability check (needs a running server)
npm run test:auth        # registration, login, password reset flows (needs a running server)
npm run test:attendance  # attendance flow check (needs a running server)
```

Unit tests and smoke checks run **without a database or hardware** (pure logic +
module contracts). CI (`.github/workflows/ci.yml`) runs lint + Jest + smoke on
every push to `master`.

## Project Structure

```
app.js                 Express app (local server; module export for serverless)
server.js              Vercel entry: loads the app, reports boot failures clearly
app/
  controllers/         Route handlers (auth, users, academic, finance, system)
  middleware/          Auth, roles, layout locals, error handling, uploads
  models/              Data access layer
  routes/              Express routers (auth, admin, student, instructor, ...)
  services/            Email, SMS, M-Pesa, PDF, notifications, storage, compression
  utils/               Formatters, generators, validators
  validators/          express-validator rules per domain
config/                Database pool, passport, constants
scripts/               Migration, seeding, and check scripts
tests/                 Jest tests and fixtures
views/                 EJS templates
public/                Static assets
```

## Documentation

| Doc | Contents |
| --- | --- |
| [docs/setup.md](docs/setup.md) | Full installation, configuration, troubleshooting |
| [docs/deployment.md](docs/deployment.md) | Production checklist, process management, security |
| [docs/mpesa-integration.md](docs/mpesa-integration.md) | Daraja STK Push setup, callback contract, testing |
| [docs/api/auth.md](docs/api/auth.md) | Authentication routes |
| [docs/api/users.md](docs/api/users.md) | User management and profiles |
| [docs/api/finance.md](docs/api/finance.md) | Finance portal: payments, fees, invoices, reports |
| [docs/api/payments.md](docs/api/payments.md) | Payment API, M-Pesa callback, receipts |
| [docs/api/academic.md](docs/api/academic.md) | Courses, assignments, submissions, grades, enrollments, notifications, system, timetable |
| [docs/user-guides/](docs/user-guides/) | Role walkthroughs: student, instructor, finance, admin |

## Deployment (Vercel)

The app runs as a Node serverless function: `server.js` is the entry point
(wired in `vercel.json`), and every push to `master` redeploys from GitHub.
Production: https://edulms-iota.vercel.app

Required project environment variables (Vercel → Project → Settings →
Environment Variables):

| Variable | Purpose |
| --- | --- |
| `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` | MySQL database (e.g. AlwaysData) |
| `SESSION_SECRET` | Session cookie signing — any long random string |
| `APP_URL` | Public site URL (used in emails and links) |
| `MPESA_ENVIRONMENT`, `MPESA_CONSUMER_KEY`, `MPESA_CONSUMER_SECRET`, `MPESA_BUSINESS_SHORTCODE`, `MPESA_PASSKEY`, `MPESA_CALLBACK_URL` | Daraja credentials (sandbox or production) |
| `BLOB_READ_WRITE_TOKEN` | File storage — added automatically when a Vercel Blob store is linked to the project |
| `EMAIL_USER`, `EMAIL_PASSWORD` (+ optional `EMAIL_HOST/PORT/SECURE`) | Optional; leave unset to run without email |

Serverless constraints the code already handles:

- The filesystem is read-only except `/tmp`: uploads stage there, and no log
  files or upload directories are created at boot on Vercel.
- `server.js` wraps the app load and reports boot failures as JSON instead of
  an opaque `FUNCTION_INVOCATION_FAILED`.
- Requests larger than ~4.5 MB are rejected by the platform before the app runs.

For a fresh production database run `npm run migrate` once (fresh installs
only — it drops and recreates all tables), then create accounts via
registration or the seed script.

## License

MIT
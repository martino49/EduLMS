# EduLMS - Learning Management System

A comprehensive Learning Management System with M-Pesa payment integration,
built for educational institutions.

## Features

- **Multi-role system**: Admin, Instructor, Student, Finance Officer
- **Course management**: create, manage, and enroll in courses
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
- **System health**: live database and usage dashboard
- **Email and SMS notifications**

## Tech Stack

- **Backend**: Node.js, Express.js
- **Database**: MySQL (mysql2, connection pool)
- **Template engine**: EJS (express-ejs-layouts)
- **Auth**: Passport.js (local strategy), express-session, role-based middleware
- **Payments**: M-Pesa STK Push (Daraja)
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
# recreates 19 tables (users, roles, courses, payments, ...).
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

The server runs on `PORT` (default 3000; it falls back to `30001` if the port
is busy). `GET /status` reports database health as JSON.

## Default Accounts

Created by `npm run seed` (change the passwords immediately):

| Role           | Email                     | Password    |
| -------------- | ------------------------- | ----------- |
| Admin          | admin@edulms.com          | password123 |
| Instructor     | instructor@edulms.com     | password123 |
| Student        | student@edulms.com        | password123 |
| Finance Officer | finance@edulms.com       | password123 |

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
app.js                 Application entry point
app/
  controllers/         Route handlers (auth, users, academic, finance, system)
  middleware/          Auth, roles, layout locals, error handling, uploads
  models/              Data access layer
  routes/              Express routers (auth, admin, student, instructor, ...)
  services/            Email, SMS, M-Pesa, PDF, notifications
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

## Deployment

`vercel.json` targets the Node serverless function. Note the serverless
constraints: write local files only when `VERCEL` is not set (see the logging
setup in `app.js`), and provide `DB_*` variables plus a managed MySQL database.

## License

MIT
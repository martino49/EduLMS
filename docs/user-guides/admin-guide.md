# Admin Guide

Your walkthrough of the EduLMS admin console. Sign in at `/auth/login` with
an admin account — you land on `/admin/dashboard`.

## Dashboard

Platform-wide stats and quick actions across users, courses, finance, and
system areas.

## Users

- **All Users / Students / Instructors / Finance Officers** — role-filtered
  lists.
- **Create** (`/admin/users/create`) — name, email, role, department, phone;
  passwords are hashed with bcrypt.
- **Edit / View / Delete** per user.
- **Status toggle** — activate/deactivate an account (deactivated users
  cannot log in and disappear from role-restricted queries).
- **Reset password** (`/admin/users/:id/change-password`) — set a new password
  (min. 8 characters, confirmation required).

## Courses

- **List / Create / Edit / Delete** — course code, title, instructor
  (dropdown lists actual instructor-role accounts), credits, fee, capacity,
  dates, department.
- **Course detail** (`/admin/courses/:id`) — live enrollment count, enrolled
  students with grades, assignment list with submission counts.
- **Manage** (`/admin/courses/:id/manage`) — per-course management hub with
  real stats (enrollments, assignments, submissions, materials count) and a
  combined activity feed.

## Academics

- **Enrollments** (`/admin/enrollments`) — every enrollment with student,
  course, status, grade.
- **Assignments** (`/admin/assignments`) — all assignments with submission
  counts.
- **Submissions** (`/admin/submissions`) — all submissions across courses.
- **Grades** (`/admin/grades`) — inline grade editing (points update letter
  grade and GPA automatically).

## Timetable

`/admin/timetable` — the full weekly class schedule. Add entries for any
active course (the course's instructor is attached automatically), optionally
attaching a slot to a specific cohort/group, or remove any entry. Instructors
manage their own at `/instructor/timetable`.

## Cohorts & Groups

`/admin/cohorts` — course sections and intake periods. Create a cohort by
picking a course, naming the group (e.g. "Group A", "Morning Batch"), and
setting an intake period ("January 2027") with start/end dates. One course can
run for several cohorts across several periods — students then enrol into a
specific group, and timetable slots can be attached to a cohort. Deleting a
cohort is blocked while students are enrolled in it; otherwise its timetable
and assignment references fall back to course level.

## Finance

- **Overview** (`/admin/finance/overview`) — revenue stats, six-month chart,
  recent payments, this-month summary.
- **Payments** (`/admin/finance/payments`) — full transaction list with
  receipt downloads; "Record Manual Payment" opens the finance portal's
  manual entry (admins have access to `/finance`).
- **Fee Structure** (`/admin/finance/fee-structure`) — full CRUD for fees
  (create form, per-row edit, delete with confirmation).
- **Revenue Reports** (`/admin/finance/revenue-reports`) — daily revenue
  table.

## Reports

- **Report Builder** (`/admin/reports/generate`), **Student Reports**,
  **Academic Reports**, **Financial Reports** — live data views with export
  options. The finance portal additionally generates PDF/Excel/CSV financial
  reports.

## Notifications

`/notifications/` — the notification center: compose to all users, students,
instructors, or selected users; view details; bulk actions; delete.

## System

- **Settings** (`/admin/system/settings`) — platform settings form.
- **Audit Logs** (`/admin/system/audit-logs`) — every recorded action with
  user, IP, and JSON details; **Export CSV** and **Clear Logs** (confirm
  protected).
- **System Health** (`/admin/system/system-health`) — live user/course/
  payment/assignment counts, database status, server uptime.
- **Backup** (`/admin/system/backup`) — backup procedure guidance.

## Tips

- The public site (`/`, `/courses`, `/calendar`, `/programs`, `/library`)
  renders live data — the catalog, calendar deadlines, and program links all
  come from the database.
- `npm run migrate` is destructive (drops 33 tables and recreates the full
  36-table schema) — never run it against a database with real data. See
  docs/setup.md.
- Admins can enter the finance portal (`/finance`) directly for officer-level
  operations.
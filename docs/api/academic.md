# Academic API & Routes

> **Structure note:** the old flat routers (`/assignments`, `/submissions`,
> `/grades`, `/enrollments` at the site root) were removed — every workflow
> now lives under the role portals (`/student`, `/instructor`, `/admin`),
> each mounted with authentication + role middleware. This document maps the
> current academic routes. Auth is in [auth.md](auth.md), user management in
> [users.md](users.md), payments in [payments.md](payments.md) and
> [finance.md](finance.md).

## Public pages & catalog

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/courses` | Public course catalog |
| GET | `/programs`, `/library`, `/calendar`, `/about`, `/contact`, `/features`, `/privacy`, `/terms`, `/help` | Public info pages |
| GET | `/status` | JSON `{ status: "operational", ... }` |
| GET | `/health` | JSON `{ status: "OK", database: "Connected", ... }` (app-level) |
| GET | `/dashboard` | Redirects to the caller's role dashboard (auth required) |

## Shared material download

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/courses/materials/:materialId/download` | Authorized, app-proxied download. Access: course instructor, enrolled student, or admin (403 otherwise; login redirect for anonymous). Streams from the Blob store on serverless or disk locally; opens **inline** with the material title as the filename. |

## Student portal (`/student`)

### Courses & enrolment

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/student/courses` | Enrolled courses |
| GET | `/student/courses/enroll` | Available courses to enrol in |
| GET | `/student/courses/:courseId` | Course view: materials, announcements |
| POST | `/student/courses/:courseId/enroll` | Enrol (enrollment enforcement) |
| POST | `/student/programs/:programId/enroll` | Enrol in a program |
| GET | `/student/courses/:courseId/certificate` | Completion certificate page |
| POST | `/student/courses/:courseId/evaluate` | Course evaluation/rating |

### Assignments & submissions

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/student/assignments` | Assignment list |
| GET | `/student/assignments/:assignmentId` | Detail + own submission state |
| POST | `/student/assignments/:assignmentId/submit` | Submit work: multipart file field `file` + `submission_text`; `save_draft=1` stores a draft. Enforces published status, active enrolment, cohort restriction, the one-submission rule, per-assignment `max_file_size` and `allowed_extensions`. Files are auto-compressed (images) and stored via the storage service (Blob on serverless, disk locally). |

### Grades & records

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/student/grades` | Grades overview |
| GET | `/student/grades/transcript` | Full transcript |
| GET | `/student/grades/progress` | Progress summary |
| GET | `/student/grades/course-grades` | Per-course grades |
| GET | `/student/certificates` | Issued certificates |
| GET | `/student/profile/academic-record` | Academic record page |
| GET | `/student/id-card` | Printable ID card |
| GET | `/student/attendance`, `/student/attendance/checkin` | Attendance + check-in |
| GET | `/student/timetable`, `/student/calendar` | Schedule views |

## Instructor portal (`/instructor`)

### Courses

| Method | Path | Notes |
| --- | --- | --- |
| GET/POST | `/instructor/courses/create` | Create course |
| GET/POST | `/instructor/courses/:courseId/edit` | Edit course |
| POST | `/instructor/courses/:courseId/status` | Activate/deactivate |
| GET | `/instructor/courses/:courseId/students` | Enrolled students |
| POST | `/instructor/courses/:courseId/students/:studentId/notes` | Save student note |
| POST | `/instructor/courses/:courseId/certificates/issue` | Issue certificates (admin approves) |
| GET | `/instructor/courses/:courseId/progress` | Course progress |
| GET | `/instructor/courses/:courseId/ratings` | Rating trends |

### Course materials (uploads)

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/instructor/courses/:courseId/materials` | Materials list (with download + delete) |
| POST | `/instructor/courses/:courseId/materials` | Single upload — field `material_file`, ≤ 25 MB; images auto-compressed; stored via the storage service |
| POST | `/instructor/courses/:courseId/materials/bulk` | Bulk upload — field `material_files`, up to 10 files |
| POST | `/instructor/courses/:courseId/materials/:materialId/delete` | Delete material + its stored file/blob |

Students download materials through `/courses/materials/:id/download` (see
above) — there is no separate student-side file route.

### Announcements

| Method | Path | Notes |
| --- | --- | --- |
| GET/POST | `/instructor/courses/:courseId/announcements` | List/create |
| POST | `/instructor/courses/:courseId/announcements/:announcementId/delete` | Delete |

### Assignments

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/instructor/assignments` | List (filters: course/status) |
| GET/POST | `/instructor/assignments/create` | Create — sets `submission_type` (`text`/`file`/`both`), `max_file_size`, `allowed_extensions`, due date |
| GET/POST | `/instructor/assignments/:assignmentId/edit` | Edit |
| POST | `/instructor/assignments/:assignmentId/status` | Publish/unpublish |
| POST | `/instructor/assignments/:assignmentId/delete` | Delete |
| POST | `/instructor/assignments/:assignmentId/duplicate` | Duplicate for another course/cohort |

### Submissions & grading

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/instructor/submissions` | All submissions (filters) |
| GET | `/instructor/submissions/assignment/:assignmentId` | Submissions for one assignment |
| GET | `/instructor/submissions/:submissionId` | View one (text + attachment link) |
| GET/POST | `/instructor/submissions/:submissionId/grade` | Grade one |
| POST | `/instructor/submissions/bulk-grade` | Grade many at once |
| GET | `/instructor/submissions/:submissionId/download` | Download the student's file — app-proxied (Blob on serverless), original filename preserved |
| POST | `/instructor/upload/grades` | CSV grade import |
| GET | `/instructor/download/template/:templateType` | CSV import templates |

### Gradebook & reports

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/instructor/gradebook` | Gradebook home |
| GET | `/instructor/grades/gradebook/:courseId` | Per-course gradebook |
| GET | `/instructor/grades/manage`, `/grades/entry`, POST `/grades/entry` | Manage/enter grades |
| GET | `/instructor/grades/report`, `/grades/generate-pdf` | Reports (PDF export) |

### Rubrics

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/instructor/rubrics` | List |
| POST | `/instructor/rubrics/create` | Create |
| POST | `/instructor/rubrics/:id/delete` | Delete |

### Attendance

| Method | Path | Notes |
| --- | --- | --- |
| GET/POST | `/instructor/attendance/take` | Take attendance (manual/QR) |
| GET | `/instructor/attendance/view`, `/attendance/reports` | View/report |
| GET | `/instructor/attendance/qr` | QR for check-in |
| GET | `/instructor/attendance/export.csv` | CSV export |

### Analytics & communication

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/instructor/analytics` (+ `/analytics/courses`, `/analytics/students`, `/analytics/performance`) | Analytics dashboards |
| GET | `/instructor/api/courses/stats`, `/api/assignments/stats`, `/api/students/performance`, `/api/submissions/pending` | JSON stats for the dashboards |
| GET | `/instructor/communication/students` | Student contact list |
| POST | `/instructor/communication/send-message` | Send message/announcement |

### Schedule

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/instructor/schedule`, `/instructor/timetable`, `/instructor/calendar` | Schedule views |
| POST | `/instructor/timetable/create`, `/timetable/delete/:id` | Manage entries |
| GET | `/instructor/calendar/export.ics` | Calendar export |

## Admin portal (`/admin`) — academic oversight

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/admin/enrollments`, `/admin/assignments`, `/admin/grades`, `/admin/submissions` | Oversight lists |
| GET | `/admin/academic/assignments`, `/academic/enrollments`, `/academic/submissions` | Academic views |
| GET | `/admin/academic/grades-overview` | Grade overview |
| POST | `/admin/academic/grades/update/:gradeId` | Correct a grade |
| — | `/admin/users`, `/admin/courses`, `/admin/cohorts`, `/admin/departments`, `/admin/programs`, `/admin/timetable`, `/admin/certificates` (approve/decline), `/admin/announcements`, `/admin/export/*.csv`, `/admin/waivers` | Full CRUD/exports — see [users.md](users.md) and the admin guide |

## Notifications (shared mount)

Mounted at `/notifications` (any authenticated user):

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/notifications` | Inbox |
| GET/POST | `/notifications/create` | Compose |
| GET/DELETE | `/notifications/:id` | View/delete |

Role portals also expose their own notification views (`/student/notifications`,
`/instructor/notifications`, ...) built on the same data.
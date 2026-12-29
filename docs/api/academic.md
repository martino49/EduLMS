# Academic API

The academic mounts are JSON APIs that power the role portals and the public
catalog. All authenticated mounts require a session; role rules are noted per
route group. Responses use the envelope `{ success: true, data: ... }` (or
`{ success: false, message }` on errors).

## `/courses` — public catalog + course operations

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/courses/public` | Active courses (JSON list) |
| GET | `/courses/public/:courseId` | One active course |
| GET | `/courses/` | Course list with filters (`category`, `instructor`, `level`, `search`) |
| GET | `/courses/available` | Courses available to the caller |
| GET | `/courses/:courseId` | Course detail |
| POST | `/courses/:courseId/enroll` | Enroll the caller (student) |
| POST | `/courses/:courseId/drop` | Drop enrollment |
| GET/POST | `/courses/:courseId/materials` | List / upload materials (instructor/admin) |
| GET | `/courses/:courseId/materials/:materialId` | Download a material |
| DELETE | `/courses/:courseId/materials/:materialId` | Delete a material |
| GET/POST | `/courses/:courseId/reviews` | Reviews |
| POST | `/courses/create` | Create course (admin) |
| PUT/DELETE | `/courses/:courseId` | Update / delete course |
| GET/POST | `/courses/:courseId/announcements` | Announcements |
| GET/POST | `/courses/:courseId/progress` | Course progress |
| GET | `/courses/search/:query` | Search courses |
| GET | `/courses/category/:categoryId` | By category |
| GET | `/courses/instructor/:instructorId` | By instructor |
| POST | `/courses/:courseId/complete` | Mark the caller's enrollment complete (sets `completion_date`) |
| GET | `/courses/:courseId/certificate` | Certificate JSON for a completed enrollment: `{certificate_code: "CERT-<course>-<student>-<ts36>", student_name, course_title, final_grade, ...}`. Business errors (not enrolled / not complete) return 400 |

## `/assignments` — assignment lifecycle (instructor/admin)

List, detail, create, update, delete, publish/unpublish, per-course listing,
submission listing, submission view/update/delete, grading
(`POST /assignments/submissions/:submissionId/grade`), file downloads,
analytics and statistics endpoints.

## `/submissions` — submission operations

| Method | Path | Notes |
| --- | --- | --- |
| POST | `/submissions/:assignmentId/submit` | Submit work (multipart for file assignments; JSON falls through to text). Enforces published status, enrollment, and one-submission rule |
| GET/PUT/DELETE | `/submissions/:submissionId` | View / update / delete own submission |
| GET | `/submissions/history/:assignmentId/:studentId?` | Submission history |
| GET | `/submissions/:submissionId/download/:fileId` | Download attached file |
| GET | `/submissions/assignment/:assignmentId` | All submissions for an assignment |
| POST | `/submissions/:submissionId/grade` | Grade a submission |
| GET | `/submissions/course/:courseId` | Course submissions |
| GET | `/submissions/my-submissions` | Caller's submissions |

## `/grades`

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/grades/student-gradebook/:studentId?` | Gradebook (defaults to caller) |
| GET | `/grades/course/:courseId` | Course grades |
| POST | `/grades/submission/:submissionId/grade` | Grade one submission |
| POST | `/grades/assignment/:assignmentId/bulk-grade` | Bulk grade |
| PUT | `/grades/:gradeId/assignment/:assignmentId` | Update a grade |
| GET | `/grades/stats/course/:courseId` | Grade statistics |
| GET | `/grades/export/course/:courseId/:format?` | Export grades (csv/excel) |

Admin inline editing lives at `POST /admin/academic/grades/update/:gradeId`
(see [Users API](users.md) for admin routes).

## `/enrollments`

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/enrollments/my-enrollments` | Caller's enrollments |
| POST | `/enrollments/self-enroll` | Self-enroll |
| PUT | `/enrollments/:enrollmentId/drop` | Drop |
| PUT | `/enrollments/:enrollmentId/status` | Change status (admin/instructor) |
| GET | `/enrollments/course/:courseId` | Course roster |
| POST | `/enrollments/enroll-student` | Enroll a specific student (admin) |
| POST | `/enrollments/bulk-enroll` | Bulk enroll (admin) |
| GET | `/enrollments/stats` | Enrollment statistics |

## `/notifications` — notification center (admin, finance_officer)

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/notifications/` | Center list (pagination, filters: type, search) |
| GET/POST | `/notifications/create` | Compose form / send (audience: `all`, `students`, `instructors`, or specific user ids) |
| GET | `/notifications/:id` | Notification detail |
| DELETE | `/notifications/:id` | Delete |
| POST | `/notifications/bulk-action` | Bulk operations |
| POST | `/notifications/:id/read` | Mark the caller's notification read (JSON) |

Per-role inboxes: `/student/notifications`, `/instructor/notifications`.

## `/system` — system administration (admin only)

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/system/settings` | System settings page |
| GET | `/system/audit-logs` | Audit log viewer (JSON `details` render safely) |
| POST | `/system/audit-logs/clear` | Clear all audit logs (confirm-protected in UI) |
| GET | `/system/audit-logs/export` | Download all logs as CSV (max 5000 rows) |
| GET | `/system/backup` | Backup guidance page |
| GET | `/system/system-health` | Live health: user/course/payment/assignment counts, database status, uptime |

The admin console mirrors these at `/admin/system/*` (same views, admin
layout).

## Timetable & Cohorts

Weekly class schedule per course — `timetable_entries` table
(`course_id`, `teacher_id`, `day_of_week` 1-7, `start_time`, `end_time`,
`room`, `cohort_id` nullable).

Cohorts (`cohorts` table: `course_id`, `teacher_id`, `name`,
`intake_period`, `start_date`, `end_date`, `status` open|active|completed|
archived) model course sections / intake groups — one course can run for
several groups across several enrolment periods (after-school style).
`enrollments.cohort_id` links a student to a specific group; the unique key
is `(student_id, course_id, cohort_id)`, so the same course can be taken in
multiple periods.

| Method | Path | Roles |
| --- | --- | --- |
| GET | `/admin/cohorts` | admin — cohort list + create form |
| POST | `/admin/cohorts/create` | admin — teacher attached from the course |
| POST | `/admin/cohorts/:id/edit` | admin |
| POST | `/admin/cohorts/:id/delete` | admin — blocked while students are enrolled; otherwise detaches timetable/assignment references |
| GET | `/instructor/timetable` | instructor — own courses' entries + add form (optional cohort) |
| POST | `/instructor/timetable/create` | instructor — own courses only; cohort must belong to the course |
| POST | `/instructor/timetable/delete/:id` | instructor — own entries only |
| GET | `/admin/timetable` | admin — all entries + add form (any active course, optional cohort) |
| POST | `/admin/timetable/create` | admin |
| POST | `/admin/timetable/delete/:id` | admin |
| GET | `/student/timetable` | student — read-only; shows course-level entries plus entries for the student's enrolled cohorts |

## Calendars (role portals)

| Method | Path | Roles | Behavior |
| --- | --- | --- | --- |
| GET | `/student/calendar` | student | This week's class occurrences (cohort-aware), published assignment deadlines for enrolled courses (last 7 days + upcoming), and the student's cohort start/end dates |
| GET | `/instructor/calendar` | instructor | Same class/deadline events for their own courses, plus their cohorts with live enrollment counts |

Both pages share `partials/calendar-events.ejs` (grouped day list with
Class/Deadline/Cohort badges, overdue highlighting) and embed the weekly
timetable grid.
# Instructor Guide

Your walkthrough of the EduLMS instructor portal. Sign in at `/auth/login` —
you land on the instructor dashboard.

## Dashboard

Recent submissions awaiting review, your courses, and quick links.

## Courses

- **My Courses** (`/instructor/courses`) — all courses you teach, with
  enrollment counts.
- **Create** (`/instructor/courses/create`) — course code, title, description,
  credits, fee, dates, capacity.
- **Course page** (`/instructor/courses/:id`) — detail, roster, and links to
  materials/assignments.
- **Edit / Status** — update details or publish/unpublish.

## Materials

`/instructor/courses/:id/materials` — upload course materials (files up to
25 MB), download, or delete them. Students see uploads on the course page.

## Students

`/instructor/courses/:id/students` — roster with enrollment dates and grade
averages (GPA bar per student).

## Assignments

- **List** (`/instructor/assignments`) — all your assignments with submission
  counts; filter by course/status.
- **Create/Edit** — title, course, description, due date, points, submission
  type (file/text), allowed extensions, max file size.
- **Publish/Unpublish** — students only see published assignments.
- **Submissions** (`/instructor/submissions/assignment/:id`) — every
  submission for an assignment; open one to **grade** (points + feedback) or
  **bulk-grade** the whole set.
- **Grade report** (`/instructor/grades/report`) and **PDF export**
  (`/instructor/grades/generate-pdf?assignmentId=N`) — class performance
  report as a downloadable PDF.

## Gradebook

- **Gradebook** (`/instructor/gradebook`) — per-course grade matrix.
- **Entry** (`/instructor/grades/entry`) — record points per student.
- **Manage / Report** — adjust and review.

## Attendance

- **Take attendance** (`/instructor/attendance/take`) — pick course/date,
  mark students present/late/absent.
- **View / Reports** — history and coverage per course.

## Timetable & Calendar

- `/instructor/timetable` — your weekly class schedule. Add entries (course,
  day, start/end time, room) for your own courses; optionally attach a slot
  to one of your cohorts so only that group's students see it. Students
  enrolled in those courses see the entries on their timetable.
- `/instructor/calendar` — this week's teaching occurrences, your assignment
  deadlines, cohort dates, and a card listing your cohorts with live
  enrollment counts.

## Analytics

`/instructor/analytics` — course, student, and performance analytics with
JSON endpoints behind the charts (`/instructor/api/*`).

## Communication

`/instructor/communication/students` — message students;
`/instructor/notifications/create` — send notifications to your students.

## Profile

`/instructor/profile` and `/instructor/profile/edit`.

## Tips

- Only published assignments accept submissions.
- Grading computes letter grade and GPA points automatically from
  `points_earned / max_points`.
- Timetable entries are scoped to courses you teach — ownership is enforced
  server-side.
# Student Guide

Your walkthrough of the EduLMS student portal. Sign in at `/auth/login` with
your account — you land on the student dashboard.

## Dashboard

Live snapshot: enrolled courses, pending assignments, recent grades, fee
balance, and quick links into every area below.

## Courses

- **My Courses** (`/student/courses`) — everything you're enrolled in, with
  progress and a dropdown to open the course page.
- **Enroll** (`/student/courses/enroll`) — browse available courses and
  enroll. Capacity and fee are shown per course.
- **Course page** (`/student/courses/:id`) — description, instructor,
  materials, and assignments for that course.
- Completing a course unlocks a **certificate** (JSON/API flow; your
  enrollment must be marked complete).

## Assignments

- **Assignments** (`/student/assignments`) — all published assignments with
  due dates and status (not submitted / submitted / graded, late flag).
- Open an assignment to see instructions and **submit**: file upload for
  file-based assignments, text for text-based ones. One submission per
  assignment (instructors may re-open if needed).

## Grades

- **Grades** (`/student/grades`) — overview across courses.
- **Course grades**, **progress** (academic progress view), and
  **transcript** (`/student/grades/transcript`) — full record per course.

## Timetable & Calendar

- `/student/timetable` — your weekly class schedule, built from the entries
  instructors set for the courses you are actively enrolled in (including
  slots attached to your cohort). Read-only.
- `/student/calendar` — everything in one view: this week's classes,
  assignment deadlines (overdue items flagged red), and your cohort start/end
  dates, plus your weekly grid and enrolled cohorts.

## Cohorts

Some courses run as cohorts (groups/intakes) — e.g. "Group A · January 2027".
When enrolling, pick your group from the dropdown on the course card. Your
timetable and calendar then show the classes scheduled for your group.

## Payments

- **Fees & Payments** (`/student/payments`) — fee balance and payment history.
- **Make a Payment** (`/student/payments/make`) — pick a fee structure, enter
  your M-Pesa phone number, and confirm the STK push prompt on your phone.
  You land on a success page when the callback confirms.
- **Fee statement** and per-payment **invoice** views are printable.
- Finance officers can also record offline payments (bank/cash) against your
  account; those appear in your history.

## Attendance

`/student/attendance` — per-course attendance recorded by instructors.

## Notifications

`/student/notifications` — announcements and personal messages (invoices,
grade releases). Mark as read inline.

## Profile

- **Profile** (`/student/profile`) and **Edit** (`/student/profile/edit`).
- **Academic record** (`/student/profile/academic-record`) — enrollment and
  grade history.

## Tips

- Password resets: `/auth/forgot-password`.
- Keep your M-Pesa number current — STK prompts go there.
- Courses with a `completed` enrollment no longer appear on your timetable.
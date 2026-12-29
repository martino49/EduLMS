# Users API

User management (admin) and self-service profiles (all roles).

## Roles

Four roles exist in the `roles` table: `admin` (1), `student` (2),
`instructor` (3), `finance_officer` (4). Every authenticated mount checks the
role via middleware (`app/middleware/roleCheck.js`).

## Admin user management (`/admin`, role: admin)

| Method | Path | Behavior |
| --- | --- | --- |
| GET | `/admin/users` | All users list (paginated table) |
| GET | `/admin/users/students` | Students-only list |
| GET | `/admin/users/instructors` | Instructors-only list |
| GET | `/admin/users/finance-officers` | Finance officers list |
| GET | `/admin/users/create` | Create-user form |
| POST | `/admin/users/create` | Creates the user, flashes result, redirects |
| GET | `/admin/users/:id` | User detail view |
| GET | `/admin/users/:id/edit` | Edit form |
| POST | `/admin/users/:id/edit` | Updates the user |
| POST | `/admin/users/:id/delete` | Deletes the user |
| GET | `/admin/users/:id/change-password` | Admin password-reset form |
| POST | `/admin/users/:id/change-password` | Sets a new password (min 8 chars, must match confirmation) |
| POST | `/admin/users/:id/status` | Toggles active/inactive (JSON response) |
| GET | `/admin/system/health-check` | JSON health probe |

User fields: `name`, `email` (unique), `password` (bcrypt), `role_id`,
`student_id` / `teacher_id` / `employee_id` (per role), `department`,
`phone`, `is_active`, timestamps.

## Self-service profiles

| Method | Path | Role | Behavior |
| --- | --- | --- | --- |
| GET | `/student/profile` | student | Profile page |
| GET/POST | `/student/profile/edit` | student | Edit own profile |
| GET | `/student/profile/academic-record` | student | Academic record summary |
| GET | `/instructor/profile` | instructor | Profile page |
| GET/POST | `/instructor/profile/edit` | instructor | Edit own profile |
| GET | `/admin/profile` | admin | Profile page (`admin/profile/view`) |
| GET | `/finance/profile` | finance officer | Profile page |

`GET /profile` is a role-aware redirector to the current user's profile page.

## Notes

- Admin user mutations use form POSTs with flash-message redirects; only the
  status toggle and health check return JSON.
- Deactivating a user (`is_active = 0`) blocks login and hides them from
  role-restricted queries (e.g. the finance student autocomplete filters on
  `is_active = 1`).
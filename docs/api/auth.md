# Auth API

Session-based authentication (Passport local strategy + `express-session`
stored in MySQL). All routes live on the `/auth` mount. Authentication
routes are rate-limited (`express-rate-limit`); GET requests are exempt from
the limiter so page loads are never throttled. Failed attempts surface as
flash messages on the re-rendered form.

## Routes

| Method | Path | View / behavior |
| --- | --- | --- |
| GET | `/auth/login` | Login page (`auth/login`) |
| POST | `/auth/login` | Validates credentials (bcrypt), creates session, redirects by role |
| GET | `/auth/logout` | Destroys the session, redirects to home |
| GET | `/auth/register` | Registration page (`auth/register`) |
| POST | `/auth/register` | Creates a student account; express-validator rules from `app/validators/` |
| GET | `/auth/verify-email` | Email verification landing (`auth/verify-email`) |
| POST | `/auth/resend-verification` | Resends the verification email |
| GET | `/auth/forgot-password` | Forgot-password form |
| POST | `/auth/forgot-password` | Issues a reset token and emails the link |
| GET | `/auth/reset-password` | Reset form (token in query string) |
| POST | `/auth/reset-password` | Validates token, sets the new password |
| GET | `/auth/test` | JSON endpoint check |
| GET | `/auth/health` | JSON health info |

## Role redirect after login

`GET /dashboard` (and `/profile`, `/settings`) are role-aware redirectors:

| Role | Redirect target |
| --- | --- |
| admin | `/admin/dashboard` |
| instructor | `/instructor/dashboard` |
| student | `/student/dashboard` |
| finance officer | `/finance/dashboard` |

## Password rules

- New passwords must be at least 8 characters (enforced on reset and on
  admin-initiated resets).
- Admins can reset any user's password from
  `/admin/users/:id/change-password` (see [Users API](users.md)).
- Passwords are hashed with bcrypt (10 rounds).

## Notes

- The session cookie is HTTP-only; the session store table is created by
  `npm run migrate`.
- Email delivery requires SMTP credentials in `.env`; without them the app
  runs with email disabled (reset/verification emails are logged instead of
  sent).
- The app does not use CSRF tokens; see the security note in
  [Deployment](../deployment.md).
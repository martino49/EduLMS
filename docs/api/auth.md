# Auth API

Session-based authentication (Passport local strategy + `express-session`
stored in MySQL). All routes live on the `/auth` mount. Authentication
**submissions** are rate-limited (`express-rate-limit`); GET requests are
exempt so page loads are never throttled. Failed attempts surface as flash
messages on the re-rendered form.

Email flows use **6-digit codes** (no clickable links), so they survive
link-mangling email clients. With no mail credentials configured the app runs
normally and the codes are logged to the server console instead of emailed.

## Routes

| Method | Path | View / behavior |
| --- | --- | --- |
| GET | `/auth/login` | Login page (`auth/login`) |
| POST | `/auth/login` | Validates credentials (bcrypt), creates session, redirects by role |
| GET | `/auth/logout` | Destroys the session, redirects to home |
| GET | `/auth/register` | Registration page (`auth/register`) |
| POST | `/auth/register` | Creates a student account; express-validator rules from `app/validators/`; optional welcome email carrying a 24h verification code |
| GET/POST | `/auth/verify-email` | Enter the 6-digit verification code (24h TTL). Verification is optional — accounts can sign in unverified |
| POST | `/auth/resend-verification` | Issues a fresh verification code |
| GET | `/auth/forgot-password` | Reset page: email + 6-digit code + new password |
| POST | `/auth/forgot-password` | Always returns the same generic response (no account enumeration); for a known email, sends a 6-digit reset code — 15-minute TTL, attempt-capped |
| GET | `/auth/reset-password` | Reset form (email + code + new password) |
| POST | `/auth/reset-password` | Validates the code (kept in an httpOnly cookie per user, 15-min TTL; wrong attempts burn it), then sets the new password |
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
- Passwords are hashed with bcrypt (rounds configurable via `BCRYPT_ROUNDS`,
  default 10).

## Notes

- The session cookie is HTTP-only; the `sessions` table is created
  automatically on first use by `express-mysql-session` (not by `migrate`).
- Email is optional: set the `EMAIL_*` variables in `.env` (see
  `.env.example`). Without them the "Email service will be disabled" log line
  is informational and codes go to the console.
- The app does not use CSRF tokens; see the security note in
  [Deployment](../deployment.md).
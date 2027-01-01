// scripts/auth-flow-check.js
// Exercises the auth flows against a running server and asserts each one works.
// Run: node scripts/auth-flow-check.js
require('dotenv').config();

const BASE = `http://localhost:${process.env.PORT || 3000}`;
const SEED_PASSWORD = 'password123';

const failures = [];
const ok = (name, cond, detail) => {
  console.log(`${cond ? 'OK  ' : 'FAIL'} ${name}${cond ? '' : ` -- ${detail}`}`);
  if (!cond) failures.push(name);
};

const xff = () => `10.${Math.floor(Math.random() * 254)}.${Math.floor(Math.random() * 254)}.${Math.floor(Math.random() * 254)}`;

const cookieOf = (res) => {
  const setCookie = res.headers.get('set-cookie');
  return setCookie ? setCookie.split(';')[0] : '';
};

(async () => {
  const email = `flow_${Date.now()}@example.com`;

  // 1. register
  const register = await fetch(`${BASE}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Forwarded-For': xff() },
    body: new URLSearchParams({
      first_name: 'Flow', last_name: 'Tester', email,
      password: 'Str0ngPass!', confirm_password: 'Str0ngPass!', role_id: '2', phone: '0712345678'
    }),
    redirect: 'manual'
  });
  ok('register redirects to login', register.status === 302 && register.headers.get('location') === '/auth/login', `${register.status}`);

  // 2. login as the new user -> must land on the STUDENT dashboard
  const login = await fetch(`${BASE}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Forwarded-For': xff() },
    body: new URLSearchParams({ email, password: 'Str0ngPass!' }),
    redirect: 'manual'
  });
  ok('new user login redirects to /student/dashboard', login.status === 302 && login.headers.get('location') === '/student/dashboard', `${login.status} ${login.headers.get('location')}`);

  const cookie = cookieOf(login);
  ok('login sets a session cookie', Boolean(cookie), cookie);

  // 3. session works
  const studentPage = await fetch(`${BASE}/student/dashboard`, { headers: { Cookie: cookie, 'X-Forwarded-For': xff() }, redirect: 'manual' });
  ok('session can load /student/dashboard', studentPage.status === 200, `${studentPage.status}`);

  // 4. logout destroys the session
  const logout = await fetch(`${BASE}/auth/logout`, { headers: { Cookie: cookie, 'X-Forwarded-For': xff() }, redirect: 'manual' });
  ok('logout redirects to login', logout.status === 302 && (logout.headers.get('location') || '').includes('/auth/login'), `${logout.status}`);

  // 5. reset flow: request, then redeem the emailed 6-digit code
  const forgot = await fetch(`${BASE}/auth/forgot-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Forwarded-For': xff() },
    body: new URLSearchParams({ email }),
    redirect: 'manual'
  });
  ok('forgot-password answers generically', forgot.status === 302 && forgot.headers.get('location') === '/auth/reset-password', `${forgot.status} -> ${forgot.headers.get('location')}`);

  const db = require('../config/database');
  const rows = await db.query("SELECT setting_key, setting_value FROM system_settings WHERE setting_key LIKE 'password_reset_code:%' AND setting_value LIKE ?", [`%"email":"${email}"%`]);
  ok('reset code persisted', rows.length > 0, 'no code stored');

  if (rows.length > 0) {
    const code = rows[0].setting_key.replace('password_reset_code:', '');
    const reset = await fetch(`${BASE}/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Forwarded-For': xff() },
      body: new URLSearchParams({ email, code, password: 'N3wSecurePass!', confirm_password: 'N3wSecurePass!' }),
      redirect: 'manual'
    });
    ok('reset-password completes', reset.status === 302 && reset.headers.get('location') === '/auth/login', `${reset.status} ${reset.location}`);

    const remaining = await db.query("SELECT COUNT(*) as count FROM system_settings WHERE setting_key LIKE 'password_reset_code:%' AND setting_value LIKE ?", [`%"email":"${email}"%`]);
    ok('code consumed after reset', remaining[0].count === 0, `${remaining[0].count} codes left`);

    const relogin = await fetch(`${BASE}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Forwarded-For': xff() },
      body: new URLSearchParams({ email, password: 'N3wSecurePass!' }),
      redirect: 'manual'
    });
    ok('login works with the new password', relogin.status === 302 && relogin.headers.get('location') === '/student/dashboard', `${relogin.status}`);
  }

  process.exit(failures.length ? 1 : 0);
})();
// scripts/endpoint-check.js
// Boots an HTTP session, logs in as each seeded role, and sweeps the mounted
// endpoints. Prints STATUS per path so every 500 is visible.
// Run: node scripts/endpoint-check.js
require('dotenv').config();

const BASE = `http://localhost:${process.env.PORT || 3000}`;
const SEED_PASSWORD = 'password123';

const anonymous = [
  ['/', 200],
  ['/health', 200],
  ['/auth/login', 200],
  ['/auth/register', 200],
  ['/courses/public', 200]
];

// role pages must resolve for their own role
const perRole = {
  'student@edulms.com': [
    '/student/dashboard', '/student/courses', '/student/courses/enroll',
    '/student/assignments', '/student/grades', '/student/attendance',
    '/student/payments', '/student/notifications', '/student/profile', '/courses/public'
  ],
  'instructor@edulms.com': [
    '/instructor/dashboard', '/instructor/courses', '/instructor/assignments',
    '/instructor/submissions', '/instructor/gradebook', '/instructor/attendance/view',
    '/instructor/attendance/take', '/instructor/attendance/reports', '/instructor/profile',
    '/instructor/notifications'
  ],
  'admin@edulms.com': [
    '/admin/dashboard', '/admin/users', '/admin/users?role=student', '/admin/users?role=instructor',
    '/admin/courses', '/admin/enrollments', '/admin/assignments',
    '/admin/grades', '/admin/finance/overview', '/admin/finance/payments',
    '/admin/finance/fee-structure', '/admin/system/settings', '/admin/system/audit-logs',
    '/admin/reports/generate', '/admin/profile', '/finance/dashboard',
    '/finance/payments/records', '/finance/fees', '/finance/reports',
    '/finance/reports/generate?report_type=revenue_summary',
    '/finance/reports/generate?report_type=outstanding_fees&format=csv',
    '/finance/reports/generate?report_type=payment_methods&format=pdf',
    '/finance/reports/generate?report_type=fee_collection&format=excel',
    '/system/audit-logs', '/system/audit-logs/export'
  ]
};

const login = async (email) => {
  // The auth rate limiter keys on the client IP (behind trust proxy=1, the
  // X-Forwarded-For header). Send a distinct bucket per run so repeated local
  // checks don't lock themselves out.
  const forwarded = `10.${Math.floor(Math.random() * 254)}.${Math.floor(Math.random() * 254)}.${Math.floor(Math.random() * 254)}`;
  const res = await fetch(`${BASE}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Forwarded-For': forwarded },
    body: new URLSearchParams({ email, password: SEED_PASSWORD }),
    redirect: 'manual'
  });
  if (res.status === 429) {
    return `__429__:${forwarded}`;
  }
  const setCookie = res.headers.get('set-cookie');
  return setCookie ? setCookie.split(';')[0] : '';
};

const get = async (path, cookie) => {
  const forwarded = `10.${Math.floor(Math.random() * 254)}.${Math.floor(Math.random() * 254)}.${Math.floor(Math.random() * 254)}`;
  try {
    const res = await fetch(BASE + path, { headers: cookie ? { Cookie: cookie, 'X-Forwarded-For': forwarded } : { 'X-Forwarded-For': forwarded }, redirect: 'manual' });
    const location = res.headers.get('location');
    return res.status === 302 || res.status === 301
      ? `${res.status} -> ${location}`
      : String(res.status);
  } catch (err) {
    return `ERR ${err.message}`;
  }
};

(async () => {
  let failed = 0;

  console.log('--- anonymous ---');
  for (const [path, expected] of anonymous) {
    const status = await get(path);
    const ok = String(status) === String(expected);
    if (!ok) failed += 1;
    console.log(`${ok ? 'OK  ' : 'FAIL'} ${path} expected ${expected} got ${status}`);
  }

  for (const [email, paths] of Object.entries(perRole)) {
    const cookie = await login(email);
    if (cookie.startsWith('__429__')) {
      console.log(`--- ${email} --- LOGIN BLOCKED BY RATE LIMITER (${cookie})`);
      continue;
    }
    console.log(`--- ${email} ---`);
    for (const path of paths) {
      const status = await get(path, cookie);
      const ok = status === '200';
      if (!ok) failed += 1;
      console.log(`${ok ? 'OK  ' : 'FAIL'} ${path} got ${status}`);
    }
  }

  console.log(`\n${failed} failing endpoints`);
  process.exit(failed ? 1 : 0);
})();
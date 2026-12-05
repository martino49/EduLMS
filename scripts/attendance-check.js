// scripts/attendance-check.js
// Exercises the attendance feature against a running server: instructor takes
// attendance, the student sees it, re-taking a session upserts instead of
// duplicating. Run: node scripts/attendance-check.js
require('dotenv').config();

const BASE = `http://localhost:${process.env.PORT || 3000}`;
const PASSWORD = 'password123';

const failures = [];
const ok = (name, cond, detail) => {
  console.log(`${cond ? 'OK  ' : 'FAIL'} ${name}${cond ? '' : ` -- ${detail}`}`);
  if (!cond) failures.push(name);
};

const login = async (email, forwarded) => {
  const res = await fetch(`${BASE}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Forwarded-For': forwarded },
    body: new URLSearchParams({ email, password: PASSWORD }),
    redirect: 'manual'
  });
  const setCookie = res.headers.get('set-cookie');
  return setCookie ? setCookie.split(';')[0] : '';
};

(async () => {
  const db = require('../config/database');

  const instructorCookie = await login('instructor@edulms.com', '10.11.11.11');
  const studentCookie = await login('student@edulms.com', '10.12.12.12');
  ok('instructor can log in', Boolean(instructorCookie) && !instructorCookie.includes('__429'), instructorCookie);
  ok('student can log in', Boolean(studentCookie) && !studentCookie.includes('__429'), studentCookie);

  // make sure two students are enrolled in the instructor's first course
  const courses = await db.query('SELECT id FROM courses LIMIT 1');
  if (courses.length === 0) {
    console.log('SKIP: no courses in the database (run npm run seed)');
    process.exit(1);
  }
  const courseId = courses[0].id;
  const students = await db.query("SELECT id FROM users WHERE role_id = 2 AND is_active = 1 ORDER BY id LIMIT 1");
  if (students.length === 0) {
    console.log('SKIP: no student users in the database (run npm run seed)');
    process.exit(1);
  }
  const studentId = students[0].id;

  // a second student so the session has more than one row
  const second = await db.query(
    "SELECT id FROM users WHERE role_id = 2 AND is_active = 1 AND id <> ? ORDER BY id LIMIT 1",
    [studentId]
  );
  let secondStudentId = second.length > 0 ? second[0].id : null;
  if (!secondStudentId) {
    const bcrypt = require('bcryptjs');
    const hash = await bcrypt.hash(PASSWORD, 10);
    const result = await db.query(
      `INSERT INTO users (name, email, password, role_id, student_id, is_active, email_verified)
       VALUES (?, ?, ?, 2, ?, 1, 1)`,
      ['Check Student', `attendance_check_${Date.now()}@example.com`, hash, `STU-ATT-${Date.now()}`]
    );
    secondStudentId = result.insertId;
  }

  for (const id of [studentId, secondStudentId]) {
    await db.query('INSERT IGNORE INTO enrollments (student_id, course_id, status) VALUES (?, ?, ?)', [id, courseId, 'active']);
  }

  const sessionDate = new Date().toISOString().slice(0, 10);

  const take = await fetch(`${BASE}/instructor/attendance/take`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: instructorCookie, 'X-Forwarded-For': '10.11.11.12' },
    body: JSON.stringify({
      courseId,
      sessionDate,
      records: [{ student_id: studentId, status: 'present' }, { student_id: secondStudentId, status: 'late', remarks: 'Arrived late' }]
    })
  });
  const takeBody = await take.json();
  ok('instructor records attendance', take.status === 200 && takeBody.success === true, JSON.stringify(takeBody));

  const rows = await db.query(
    'SELECT student_id, status FROM attendance WHERE course_id = ? AND session_date = ?',
    [courseId, sessionDate]
  );
  ok('rows persisted for the session', rows.length === 2, `${rows.length} rows`);

  const studentPage = await fetch(`${BASE}/student/attendance`, {
    headers: { Cookie: studentCookie, 'X-Forwarded-For': '10.12.12.13' },
    redirect: 'manual'
  });
  const html = await studentPage.text();
  ok('student sees their attendance', studentPage.status === 200 && /Attendance rate/.test(html), `${studentPage.status}`);

  const instructorView = await fetch(`${BASE}/instructor/attendance/view`, {
    headers: { Cookie: instructorCookie, 'X-Forwarded-For': '10.11.11.14' },
    redirect: 'manual'
  });
  ok('instructor records page renders', instructorView.status === 200, `${instructorView.status}`);

  const reportsPage = await fetch(`${BASE}/instructor/attendance/reports`, {
    headers: { Cookie: instructorCookie, 'X-Forwarded-For': '10.11.11.15' },
    redirect: 'manual'
  });
  ok('attendance reports page renders', reportsPage.status === 200, `${reportsPage.status}`);

  // re-taking the same session updates (no duplicates)
  await fetch(`${BASE}/instructor/attendance/take`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: instructorCookie, 'X-Forwarded-For': '10.11.11.16' },
    body: JSON.stringify({ courseId, sessionDate, records: [{ student_id: studentId, status: 'absent', remarks: 'Changed' }] })
  });
  const after = await db.query(
    'SELECT COUNT(*) as count, MAX(status) as status, MAX(remarks) as remarks FROM attendance WHERE course_id = ? AND student_id = ? AND session_date = ?',
    [courseId, studentId, sessionDate]
  );
  ok('re-taking a session upserts', after[0].count === 1 && after[0].status === 'absent' && after[0].remarks === 'Changed', JSON.stringify(after[0]));

  // a student cannot take attendance
  const forbidden = await fetch(`${BASE}/instructor/attendance/take`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: studentCookie, 'X-Forwarded-For': '10.12.12.17' },
    body: JSON.stringify({ courseId, sessionDate, records: [{ student_id: studentId, status: 'present' }] }),
    redirect: 'manual'
  });
  const forbiddenText = await forbidden.text();
  ok('student is blocked from taking attendance', forbidden.status === 302 || forbidden.status === 403, `${forbidden.status} ${forbiddenText}`);

  // clean the test rows
  await db.query('DELETE FROM attendance WHERE session_date = ?', [sessionDate]);

  process.exit(failures.length ? 1 : 0);
})().catch((err) => {
  console.error('attendance check failed:', err);
  process.exit(1);
});
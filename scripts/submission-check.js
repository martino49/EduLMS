// scripts/submission-check.js
// Exercises assignment file submissions against a running server: a multipart
// upload lands on disk + in the DB, downloads back, and bad type/oversize/duplicate
// submissions are rejected. Run: node scripts/submission-check.js
require('dotenv').config();

const BASE = `http://localhost:${process.env.PORT || 3000}`;
const PASSWORD = 'password123';
const fs = require('fs');
const path = require('path');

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

const postMultipart = async (url, cookie, fields, forwarded) => {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    if (key === '__file__') {
      form.append('file', new Blob([value.buffer], { type: value.type }), value.name);
    } else {
      form.append(key, value);
    }
  }
  return fetch(url, {
    method: 'POST',
    headers: { Cookie: cookie, 'X-Forwarded-For': forwarded },
    body: form,
    redirect: 'manual'
  });
};

(async () => {
  const db = require('../config/database');
  const studentCookie = await login('student@edulms.com', '10.101.101.101');
  ok('student can log in', Boolean(studentCookie) && !studentCookie.includes('__429'), studentCookie);

  // A fresh published assignment the student has not submitted to yet
  const created = await db.query(`
    INSERT INTO assignments (course_id, teacher_id, title, description, max_points, status, submission_type, allowed_extensions, max_file_size, due_date)
    SELECT c.id, c.teacher_id, 'Upload Test Assignment', 'Submit your work', 50, 'published', 'both',
           '.pdf,.doc,.docx,.txt', 5242880, DATE_ADD(NOW(), INTERVAL 7 DAY)
    FROM courses c
    JOIN enrollments e ON e.course_id = c.id
    WHERE e.student_id = 2 AND e.status = 'active'
    LIMIT 1
  `);
  const assignmentId = created.insertId;
  ok('test assignment created', Boolean(assignmentId), String(assignmentId));

  // 1. a small valid PDF upload
  const pdfBytes = Buffer.from('%PDF-1.4\n% minimal test pdf\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');
  const upload = await postMultipart(
    `${BASE}/student/assignments/${assignmentId}/submit`,
    studentCookie,
    { submission_text: 'My answer text', __file__: { buffer: pdfBytes, type: 'application/pdf', name: 'answer.pdf' } },
    '10.101.101.102'
  );
  ok('upload redirects back to the assignment', upload.status === 302, `${upload.status}`);

  const rows = await db.query('SELECT * FROM submissions WHERE assignment_id = ? AND student_id = ?', [assignmentId, 2]);
  ok('submission row saved', rows.length === 1, `${rows.length} rows`);
  const row = rows[0] || {};
  ok('file metadata stored', Boolean(row.file_name) && Number(row.file_size) > 0, `name=${row.file_name} size=${row.file_size}`);
  ok('file exists on disk', Boolean(row.file_path) && fs.existsSync(path.join(process.cwd(), 'public', 'uploads', row.file_path)), row.file_path);

  // 2. the submission page shows the file
  const page = await fetch(`${BASE}/student/assignments/${assignmentId}`, { headers: { Cookie: studentCookie, 'X-Forwarded-For': '10.101.101.103' }, redirect: 'manual' });
  const html = await page.text();
  ok('submitted file shown on the page', page.status === 200 && /answer\.pdf/.test(html), `${page.status}`);

  // 3. duplicate submission is refused
  const duplicate = await postMultipart(
    `${BASE}/student/assignments/${assignmentId}/submit`,
    studentCookie,
    { submission_text: 'again', __file__: { buffer: pdfBytes, type: 'application/pdf', name: 'again.pdf' } },
    '10.101.101.104'
  );
  ok('duplicate submission refused', duplicate.status === 302, `${duplicate.status}`);
  const stillOne = await db.query('SELECT COUNT(*) as count FROM submissions WHERE assignment_id = ? AND student_id = ?', [assignmentId, 2]);
  ok('still one submission row', stillOne[0].count === 1, `${stillOne[0].count}`);

  // 4. disallowed extension is refused
  const bad = await postMultipart(
    `${BASE}/student/assignments/${assignmentId}/submit`,
    studentCookie,
    { submission_text: 'x', __file__: { buffer: Buffer.from('MZ'), type: 'application/octet-stream', name: 'evil.exe' } },
    '10.101.101.105'
  );
  ok('exe upload refused', bad.status === 302, `${bad.status}`);

  // 5. oversized file is refused (create a 100-byte assignment, send 200KB)
  const tiny = await db.query(`
    INSERT INTO assignments (course_id, teacher_id, title, max_points, status, submission_type, max_file_size, due_date)
    SELECT c.id, c.teacher_id, 'Tiny Limit Assignment', 10, 'published', 'file', 100, DATE_ADD(NOW(), INTERVAL 7 DAY)
    FROM courses c JOIN enrollments e ON e.course_id = c.id
    WHERE e.student_id = 2 AND e.status = 'active' LIMIT 1
  `);
  const tinyId = tiny.insertId;
  const big = await postMultipart(
    `${BASE}/student/assignments/${tinyId}/submit`,
    studentCookie,
    { __file__: { buffer: Buffer.alloc(200 * 1024, 0x41), type: 'application/pdf', name: 'big.pdf' } },
    '10.101.101.106'
  );
  ok('oversized upload refused', big.status === 302, `${big.status}`);
  const tinyRows = await db.query('SELECT COUNT(*) as count FROM submissions WHERE assignment_id = ?', [tinyId]);
  ok('oversized upload not stored', tinyRows[0].count === 0, `${tinyRows[0].count}`);
  await db.query('DELETE FROM submissions WHERE assignment_id = ?', [tinyId]);
  await db.query('DELETE FROM assignments WHERE id = ?', [tinyId]);

  // 6. the instructor can download the submitted file
  const instructorCookie = await login('instructor@edulms.com', '10.101.101.107');
  const download = await fetch(`${BASE}/submissions/${row.id}/download/1`, { headers: { Cookie: instructorCookie, 'X-Forwarded-For': '10.101.101.108' }, redirect: 'manual' });
  ok('instructor can download the file', download.status === 200, `${download.status}`);

  // cleanup
  await db.query('DELETE FROM submissions WHERE assignment_id = ?', [assignmentId]);
  await db.query('DELETE FROM assignments WHERE id = ?', [assignmentId]);
  if (row.file_path) {
    const full = path.join(process.cwd(), 'public', 'uploads', row.file_path);
    if (fs.existsSync(full)) fs.unlinkSync(full);
  }

  process.exit(failures.length ? 1 : 0);
})().catch((err) => {
  console.error('submission check failed:', err);
  process.exit(1);
});
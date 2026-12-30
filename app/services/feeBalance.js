// Unified fee-balance rules shared by the student portal, the finance aging
// report, payment reminders and the finance outstanding report.
//
// Charges:
//   - active fee_structures: global (department NULL/empty) or department-matched
//     to any course the student is enrolled in
//   - per-course fees: courses.fee_amount > 0 on courses with an active/completed
//     enrolment (one charge per student+course)
// Credits:
//   - completed payments: fee-allocated, course-allocated (payments.course_id)
//     and unallocated (pool-level)
//   - active waivers
const { pool: db } = require('../../config/database');

const FEE_SQL = `
  SELECT u.id as user_id, u.name, u.student_id, u.email, u.phone,
         fs.id as fee_id, fs.name as fee_name, fs.fee_type, fs.department,
         fs.amount, fs.due_date, fs.academic_year, fs.semester,
         COALESCE(pay.paid_total, 0) as paid_total,
         (SELECT COALESCE(SUM(p2.amount), 0) FROM payments p2
           WHERE p2.student_id = u.id AND p2.status = 'completed' AND p2.fee_structure_id IS NULL) as unallocated,
         (SELECT COALESCE(SUM(w.amount), 0) FROM waivers w
           WHERE w.student_id = u.id AND w.status = 'active') as waivers
  FROM users u
  JOIN fee_structures fs
    ON fs.is_active = 1
   AND (fs.department IS NULL OR fs.department = '' OR EXISTS (
         SELECT 1 FROM enrollments e2
         JOIN courses c2 ON e2.course_id = c2.id
         WHERE e2.student_id = u.id AND c2.department = fs.department))
  LEFT JOIN (
    SELECT student_id, fee_structure_id, SUM(amount) as paid_total
    FROM payments
    WHERE status = 'completed' AND fee_structure_id IS NOT NULL
    GROUP BY student_id, fee_structure_id
  ) pay ON pay.student_id = u.id AND pay.fee_structure_id = fs.id
  WHERE u.role_id = 2 AND u.is_active = 1
`;

const COURSE_FEE_SQL = `
  SELECT u.id as user_id, u.name, u.student_id, u.email, u.phone,
         c.id as course_id, c.title as course_title, c.course_code, c.fee_amount,
         MIN(e.enrolled_at) as enrolled_at,
         COALESCE(MAX(cp.paid_total), 0) as paid_total,
         (SELECT COALESCE(SUM(p2.amount), 0) FROM payments p2
           WHERE p2.student_id = u.id AND p2.status = 'completed' AND p2.fee_structure_id IS NULL) as unallocated,
         (SELECT COALESCE(SUM(w.amount), 0) FROM waivers w
           WHERE w.student_id = u.id AND w.status = 'active') as waivers
  FROM users u
  JOIN enrollments e ON e.student_id = u.id AND e.status IN ('active', 'completed')
  JOIN courses c ON e.course_id = c.id AND c.fee_amount > 0
  LEFT JOIN (
    SELECT student_id, course_id, SUM(amount) as paid_total
    FROM payments
    WHERE status = 'completed' AND course_id IS NOT NULL
    GROUP BY student_id, course_id
  ) cp ON cp.student_id = u.id AND cp.course_id = c.id
  WHERE u.role_id = 2 AND u.is_active = 1
`;

// Per-student display rows (fee structures + course charges)
async function getStudentRows(studentId) {
  const [feeRes, courseRes] = await Promise.all([
    db.query(FEE_SQL + ' AND u.id = ? ORDER BY fs.due_date, fs.name', [studentId]),
    db.query(COURSE_FEE_SQL + ' AND u.id = ? GROUP BY u.id, c.id ORDER BY c.title', [studentId])
  ]);
  const feeRows = feeRes[0] || [];
  const courseRows = courseRes[0] || [];
  const fees = (feeRows || []).map(r => ({
    id: r.fee_id,
    name: r.fee_name,
    fee_type: r.fee_type,
    department: r.department,
    amount: Number(r.amount || 0),
    due_date: r.due_date,
    academic_year: r.academic_year,
    semester: r.semester,
    paid_total: Number(r.paid_total || 0),
    balance: Number(r.amount || 0) - Number(r.paid_total || 0),
    unallocated: Number(r.unallocated || 0),
    waivers: Number(r.waivers || 0),
    kind: 'fee'
  }));
  const courseFees = (courseRows || []).map(r => ({
    id: `course-${r.course_id}`,
    name: r.course_title,
    fee_type: 'course',
    department: null,
    amount: Number(r.fee_amount || 0),
    due_date: r.enrolled_at,
    academic_year: null,
    semester: null,
    paid_total: Number(r.paid_total || 0),
    balance: Number(r.fee_amount || 0) - Number(r.paid_total || 0),
    unallocated: Number(r.unallocated || 0),
    waivers: Number(r.waivers || 0),
    kind: 'course',
    course_code: r.course_code
  }));
  return { fees: fees.concat(courseFees), first: (feeRows || [])[0] || (courseRows || [])[0] || null };
}

// Student-portal shape: { fees, summary }
async function computeStudentBalance(studentId) {
  const { fees, first } = await getStudentRows(studentId);
  const unallocated = first ? Number(first.unallocated || 0) : 0;
  const waivers = first ? Number(first.waivers || 0) : 0;
  const summary = fees.reduce((acc, f) => {
    acc.totalDue += f.amount;
    acc.totalPaid += f.paid_total;
    return acc;
  }, { totalDue: 0, totalPaid: 0 });
  summary.totalPaid += unallocated;
  summary.unallocated = unallocated;
  summary.waivers = waivers;
  summary.outstanding = Math.max(0, summary.totalDue - summary.totalPaid - waivers);
  return { fees, summary };
}

// All-students outstanding (finance aging, reminders, outstanding report)
async function computeAllOutstanding() {
  const [feeRes, courseRes] = await Promise.all([
    db.query(FEE_SQL),
    db.query(COURSE_FEE_SQL + ' GROUP BY u.id, c.id')
  ]);
  const feeRows = feeRes[0] || [];
  const courseRows = courseRes[0] || [];
  const byStudent = new Map();
  const ensure = (r) => {
    if (!byStudent.has(r.user_id)) {
      byStudent.set(r.user_id, {
        id: r.user_id, name: r.name, student_id: r.student_id, email: r.email,
        totalDue: 0, paidAllocated: 0,
        unallocated: Number(r.unallocated || 0),
        waivers: Number(r.waivers || 0),
        feeCount: 0, latestDueDate: null, oldestAgeDays: null
      });
    }
    return byStudent.get(r.user_id);
  };
  const ageOf = (d) => (d ? Math.floor((Date.now() - new Date(d).getTime()) / 86400000) : null);

  for (const r of feeRows || []) {
    const s = ensure(r);
    const amount = Number(r.amount || 0);
    const paid = Number(r.paid_total || 0);
    s.totalDue += amount;
    s.paidAllocated += paid;
    s.feeCount += 1;
    if (r.due_date) {
      if (!s.latestDueDate || new Date(r.due_date) > new Date(s.latestDueDate)) s.latestDueDate = r.due_date;
      if (amount - paid > 0) {
        const age = ageOf(r.due_date);
        if (age !== null && (s.oldestAgeDays === null || age > s.oldestAgeDays)) s.oldestAgeDays = age;
      }
    }
  }
  for (const r of courseRows || []) {
    const s = ensure(r);
    const amount = Number(r.fee_amount || 0);
    const paid = Number(r.paid_total || 0);
    s.totalDue += amount;
    s.paidAllocated += paid;
    s.feeCount += 1;
    if (r.enrolled_at) {
      if (!s.latestDueDate || new Date(r.enrolled_at) > new Date(s.latestDueDate)) s.latestDueDate = r.enrolled_at;
      if (amount - paid > 0) {
        const age = ageOf(r.enrolled_at);
        if (age !== null && (s.oldestAgeDays === null || age > s.oldestAgeDays)) s.oldestAgeDays = age;
      }
    }
  }

  const result = [];
  for (const s of byStudent.values()) {
    const balance = Math.max(0, s.totalDue - s.paidAllocated - s.unallocated - s.waivers);
    if (balance <= 0) continue;
    result.push({ ...s, balance, ageDays: s.oldestAgeDays });
  }
  return result.sort((a, b) => b.balance - a.balance);
}

module.exports = { computeStudentBalance, computeAllOutstanding, getStudentRows };
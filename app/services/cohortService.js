// Cohort auto-assignment: students created while a cohort's open window
// is live (status 'open', today within start/end) are enrolled into that
// cohort's course automatically. Never throws — best-effort by design.
const { pool: db } = require('../../config/database');

const OPEN_COHORT_SQL = `
  SELECT id, course_id, name
  FROM cohorts
  WHERE status = 'open'
    AND (start_date IS NULL OR start_date <= CURDATE())
    AND (end_date IS NULL OR end_date >= CURDATE())
  ORDER BY (start_date IS NULL), start_date DESC, id DESC
  LIMIT 1
`;

async function getOpenCohort() {
  const [rows] = await db.query(OPEN_COHORT_SQL);
  return rows[0] || null;
}

// Places a newly created student into the currently open cohort.
// Returns the cohort when placed, null otherwise.
async function assignOpenCohort(userId) {
  try {
    const cohort = await getOpenCohort();
    if (!cohort) return null;
    const [existing] = await db.query(
      "SELECT id FROM enrollments WHERE student_id = ? AND course_id = ? AND status IN ('active', 'completed')",
      [userId, cohort.course_id]
    );
    if (existing.length) return null;
    await db.query(
      "INSERT INTO enrollments (student_id, course_id, cohort_id, status) VALUES (?, ?, ?, 'active')",
      [userId, cohort.course_id, cohort.id]
    );
    return cohort;
  } catch (e) {
    console.error('Cohort auto-assign error:', e.message);
    return null;
  }
}

module.exports = { getOpenCohort, assignOpenCohort };
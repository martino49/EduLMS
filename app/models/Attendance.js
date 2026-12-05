const db = require('../../config/database');

const VALID_STATUSES = ['present', 'absent', 'late', 'excused'];

class Attendance {
  // Upsert one student's attendance for a session date
  static async record(courseId, studentId, sessionDate, status, remarks = null, recordedBy = null) {
    const safeStatus = VALID_STATUSES.includes(status) ? status : 'present';

    await db.query(`
      INSERT INTO attendance (course_id, student_id, session_date, status, remarks, recorded_by)
      VALUES (?, ?, ?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE
        status = VALUES(status),
        remarks = VALUES(remarks),
        recorded_by = VALUES(recorded_by)
    `, [courseId, studentId, sessionDate, safeStatus, remarks, recordedBy]);

    return { success: true };
  }

  // Record a whole session: [{ student_id, status, remarks }]
  static async recordSession(courseId, sessionDate, records = [], recordedBy = null) {
    if (!Array.isArray(records) || records.length === 0) {
      throw new Error('No attendance records provided');
    }

    for (const record of records) {
      if (!record.student_id) continue;
      await Attendance.record(
        courseId,
        record.student_id,
        sessionDate,
        record.status,
        record.remarks || null,
        recordedBy
      );
    }

    return { success: true, recorded: records.length };
  }

  // Every enrolled student with their status for one session date
  static async getSession(courseId, sessionDate) {
    return await db.query(`
      SELECT
        u.id as student_id,
        u.name as student_name,
        u.student_id as student_number,
        a.status,
        a.remarks,
        a.recorded_by,
        a.updated_at
      FROM enrollments e
      JOIN users u ON e.student_id = u.id
      LEFT JOIN attendance a
        ON a.course_id = e.course_id AND a.student_id = e.student_id AND a.session_date = ?
      WHERE e.course_id = ? AND e.status = 'active'
      ORDER BY u.name
    `, [sessionDate, courseId]);
  }

  // All attendance rows for a course within a date range
  static async getByCourse(courseId, from = null, to = null) {
    const params = [courseId];
    let where = 'a.course_id = ?';

    if (from) {
      where += ' AND a.session_date >= ?';
      params.push(from);
    }
    if (to) {
      where += ' AND a.session_date <= ?';
      params.push(to);
    }

    return await db.query(`
      SELECT a.*, u.name as student_name, u.student_id as student_number
      FROM attendance a
      JOIN users u ON a.student_id = u.id
      WHERE ${where}
      ORDER BY a.session_date DESC, u.name
    `, params);
  }

  // One student's attendance (optionally for one course)
  static async getByStudent(studentId, courseId = null) {
    const params = [studentId];
    let where = 'a.student_id = ?';

    if (courseId) {
      where += ' AND a.course_id = ?';
      params.push(courseId);
    }

    return await db.query(`
      SELECT a.*, c.title as course_title, c.course_code
      FROM attendance a
      JOIN courses c ON a.course_id = c.id
      WHERE ${where}
      ORDER BY a.session_date DESC
    `, params);
  }

  // Per-student attendance rate for a course over a date range
  static async getCourseSummary(courseId, from = null, to = null) {
    const params = [courseId];
    let where = 'a.course_id = ?';

    if (from) {
      where += ' AND a.session_date >= ?';
      params.push(from);
    }
    if (to) {
      where += ' AND a.session_date <= ?';
      params.push(to);
    }

    return await db.query(`
      SELECT
        a.student_id,
        u.name as student_name,
        u.student_id as student_number,
        COUNT(*) as total_sessions,
        SUM(CASE WHEN a.status = 'present' THEN 1 ELSE 0 END) as present,
        SUM(CASE WHEN a.status = 'late' THEN 1 ELSE 0 END) as late,
        SUM(CASE WHEN a.status = 'excused' THEN 1 ELSE 0 END) as excused,
        SUM(CASE WHEN a.status = 'absent' THEN 1 ELSE 0 END) as absent,
        ROUND(
          SUM(CASE WHEN a.status IN ('present', 'late') THEN 1 ELSE 0 END) * 100.0 / COUNT(*),
          1
        ) as attendance_rate
      FROM attendance a
      JOIN users u ON a.student_id = u.id
      WHERE ${where}
      GROUP BY a.student_id, u.name, u.student_id
      ORDER BY attendance_rate ASC, u.name
    `, params);
  }

  // A student's own rate (all courses, or one)
  static async getStudentSummary(studentId, courseId = null) {
    const params = [studentId];
    let where = 'a.student_id = ?';

    if (courseId) {
      where += ' AND a.course_id = ?';
      params.push(courseId);
    }

    return await db.query(`
      SELECT
        COUNT(*) as total_sessions,
        SUM(CASE WHEN a.status = 'present' THEN 1 ELSE 0 END) as present,
        SUM(CASE WHEN a.status = 'late' THEN 1 ELSE 0 END) as late,
        SUM(CASE WHEN a.status = 'excused' THEN 1 ELSE 0 END) as excused,
        SUM(CASE WHEN a.status = 'absent' THEN 1 ELSE 0 END) as absent,
        ROUND(
          SUM(CASE WHEN a.status IN ('present', 'late') THEN 1 ELSE 0 END) * 100.0 / COUNT(*),
          1
        ) as attendance_rate
      FROM attendance a
      WHERE ${where}
      GROUP BY a.student_id
    `, params);
  }

  // Distinct session dates recorded for a course (sessions list)
  static async getSessions(courseId) {
    return await db.query(`
      SELECT
        a.session_date,
        COUNT(*) as recorded,
        SUM(CASE WHEN a.status = 'present' THEN 1 ELSE 0 END) as present,
        SUM(CASE WHEN a.status = 'absent' THEN 1 ELSE 0 END) as absent,
        SUM(CASE WHEN a.status = 'late' THEN 1 ELSE 0 END) as late,
        SUM(CASE WHEN a.status = 'excused' THEN 1 ELSE 0 END) as excused
      FROM attendance a
      WHERE a.course_id = ?
      GROUP BY a.session_date
      ORDER BY a.session_date DESC
    `, [courseId]);
  }

  // Remove one session (undo a mistake)
  static async deleteSession(courseId, sessionDate) {
    await db.query(
      'DELETE FROM attendance WHERE course_id = ? AND session_date = ?',
      [courseId, sessionDate]
    );
    return { success: true };
  }
}

module.exports = Attendance;
module.exports.VALID_STATUSES = VALID_STATUSES;
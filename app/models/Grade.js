const db = require('../../config/database');

class Grade {
  // Record a grade for a submission
  static async create(gradeData) {
    const {
      submission_id = null,
      assignment_id,
      student_id,
      teacher_id,
      points_earned,
      max_points,
      grade = null,
      feedback = null,
      grade_points = null
    } = gradeData;

    const result = await db.query(`
      INSERT INTO grades (
        submission_id, assignment_id, student_id, teacher_id,
        points_earned, max_points, grade, feedback, grade_points
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [
      submission_id, assignment_id, student_id, teacher_id,
      points_earned, max_points, grade, feedback, grade_points
    ]);

    return result.insertId;
  }

  // Grade by ID with context
  static async findById(id) {
    const grades = await db.query(`
      SELECT
        g.*,
        u.name as student_name,
        a.title as assignment_title,
        c.title as course_title,
        a.max_points as assignment_max_points
      FROM grades g
      JOIN users u ON g.student_id = u.id
      JOIN assignments a ON g.assignment_id = a.id
      JOIN courses c ON a.course_id = c.id
      WHERE g.id = ?
    `, [id]);

    return grades[0] || null;
  }

  // Grade for a submission (the same submission is graded once)
  static async findBySubmissionId(submissionId) {
    const grades = await db.query(`
      SELECT * FROM grades WHERE submission_id = ?
    `, [submissionId]);

    return grades[0] || null;
  }

  // The student's grade for a course (averaged across assignments)
  static async findByStudentAndCourse(studentId, courseId) {
    const grades = await db.query(`
      SELECT
        AVG(g.points_earned) as average_points,
        COUNT(*) as graded_count
      FROM grades g
      JOIN assignments a ON g.assignment_id = a.id
      WHERE g.student_id = ? AND a.course_id = ?
    `, [studentId, courseId]);

    return grades[0] || null;
  }

  // All grades for a course (gradebook rows)
  static async findByCourse(courseId) {
    return await db.query(`
      SELECT
        g.*,
        u.name as student_name,
        u.student_id as student_number,
        a.title as assignment_title,
        a.max_points
      FROM grades g
      JOIN users u ON g.student_id = u.id
      JOIN assignments a ON g.assignment_id = a.id
      WHERE a.course_id = ?
      ORDER BY u.name, a.due_date
    `, [courseId]);
  }

  // All grades for a student
  static async findByStudent(studentId) {
    return await db.query(`
      SELECT
        g.*,
        a.title as assignment_title,
        a.max_points,
        c.title as course_title,
        c.course_code,
        c.id as course_id
      FROM grades g
      JOIN assignments a ON g.assignment_id = a.id
      JOIN courses c ON a.course_id = c.id
      WHERE g.student_id = ?
      ORDER BY g.graded_at DESC
    `, [studentId]);
  }

  // Update a grade
  static async update(id, updateData) {
    const allowed = ['points_earned', 'max_points', 'grade', 'feedback', 'grade_points', 'submission_id'];
    const updates = {};
    for (const field of allowed) {
      if (updateData[field] !== undefined) updates[field] = updateData[field];
    }

    if (Object.keys(updates).length === 0) throw new Error('No valid fields to update');

    const setClause = Object.keys(updates).map((field) => `${field} = ?`).join(', ');
    await db.query(
      `UPDATE grades SET ${setClause} WHERE id = ?`,
      [...Object.values(updates), id]
    );

    return { success: true };
  }

  // Delete a grade
  static async delete(id) {
    await db.query('DELETE FROM grades WHERE id = ?', [id]);
    return { success: true };
  }

  // Course-level grade statistics
  static async getStatistics(courseId) {
    return await db.query(`
      SELECT
        COUNT(*) as graded_count,
        COALESCE(AVG(g.points_earned), 0) as average_points,
        MIN(g.points_earned) as lowest,
        MAX(g.points_earned) as highest,
        SUM(CASE WHEN g.grade = 'A' THEN 1 ELSE 0 END) as grade_a,
        SUM(CASE WHEN g.grade = 'B' THEN 1 ELSE 0 END) as grade_b,
        SUM(CASE WHEN g.grade = 'C' THEN 1 ELSE 0 END) as grade_c,
        SUM(CASE WHEN g.grade = 'D' THEN 1 ELSE 0 END) as grade_d,
        SUM(CASE WHEN g.grade = 'F' OR g.grade IS NULL THEN 1 ELSE 0 END) as grade_f
      FROM grades g
      JOIN assignments a ON g.assignment_id = a.id
      WHERE a.course_id = ?
    `, [courseId]);
  }
}

module.exports = Grade;
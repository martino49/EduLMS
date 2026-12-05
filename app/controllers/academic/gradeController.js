const db = require('../../../config/database');
const Grade = require('../../models/Grade');
const Submission = require('../../models/Submission');
const Assignment = require('../../models/Assignment');
const Course = require('../../models/Course');
const { validationResult } = require('express-validator');
const { Helpers } = require('../../utils');

const gradeController = {
  // Grade submission
  gradeSubmission: async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          success: false,
          message: 'Validation errors',
          errors: errors.array()
        });
      }

      const { submissionId } = req.params;
      const { points, feedback, comments } = req.body;

      const submission = await Submission.findById(submissionId);
      if (!submission) {
        return res.status(404).json({
          success: false,
          message: 'Submission not found'
        });
      }

      // The assignment's course decides who may grade: courses.teacher_id === req.user.id
      const course = await getCourseForAssignment(submission.assignment_id);
      if (!course) {
        return res.status(404).json({
          success: false,
          message: 'Course not found'
        });
      }

      if (!canManageCourse(course, req.user)) {
        return res.status(403).json({
          success: false,
          message: 'Access denied. Only course instructor can grade submissions.'
        });
      }

      const maxPoints = Number(submission.max_points);
      const pointsEarned = Number(points);

      if (!Number.isFinite(pointsEarned) || pointsEarned < 0) {
        return res.status(400).json({
          success: false,
          message: 'Points must be a number of 0 or more'
        });
      }

      if (pointsEarned > maxPoints) {
        return res.status(400).json({
          success: false,
          message: `Points cannot exceed maximum points (${maxPoints})`
        });
      }

      const percentage = percentageOf(pointsEarned, maxPoints);

      const gradeData = {
        submission_id: submissionId,
        assignment_id: submission.assignment_id,
        student_id: submission.student_id,
        teacher_id: req.user.id,
        points_earned: pointsEarned,
        max_points: maxPoints,
        grade: percentage === null ? null : Helpers.getGradeFromPercentage(percentage),
        feedback: feedback || comments || null,
        grade_points: gradePointsFromPercentage(percentage)
      };

      // One grade row per submission
      const existing = await db.query('SELECT id FROM grades WHERE submission_id = ?', [submissionId]);

      let gradeId;
      if (existing.length > 0) {
        gradeId = existing[0].id;
        await Grade.update(gradeId, gradeData);
      } else {
        gradeId = await Grade.create(gradeData);
      }

      if (!gradeId) {
        throw new Error('Grade could not be saved');
      }

      const updatedSubmission = await Submission.update(submissionId, { status: 'graded' });

      res.status(200).json({
        success: true,
        message: 'Submission graded successfully',
        data: {
          submission: updatedSubmission,
          grade: percentage
        }
      });
    } catch (error) {
      console.error('Grade submission error:', error);
      res.status(500).json({
        success: false,
        message: 'Internal server error',
        error: error.message
      });
    }
  },

  // Bulk grade submissions
  bulkGradeSubmissions: async (req, res) => {
    try {
      const { assignmentId } = req.params;
      const { grades } = req.body;

      if (!grades || !Array.isArray(grades)) {
        return res.status(400).json({
          success: false,
          message: 'Grades array is required'
        });
      }

      // Verify assignment and permissions
      const assignment = await Assignment.findById(assignmentId);
      if (!assignment) {
        return res.status(404).json({
          success: false,
          message: 'Assignment not found'
        });
      }

      const course = await getCourseForAssignment(assignmentId);
      if (!course) {
        return res.status(404).json({
          success: false,
          message: 'Course not found'
        });
      }

      if (!canManageCourse(course, req.user)) {
        return res.status(403).json({
          success: false,
          message: 'Access denied'
        });
      }

      const maxPoints = Number(assignment.max_points);
      const results = {
        successful: [],
        failed: []
      };

      for (const gradeData of grades) {
        const submissionId = gradeData.submissionId || gradeData.submission_id || null;

        try {
          if (!submissionId) {
            results.failed.push({
              submissionId: null,
              error: 'Submission ID is required'
            });
            continue;
          }

          const submission = await Submission.findById(submissionId);
          if (!submission) {
            results.failed.push({
              submissionId,
              error: 'Submission not found'
            });
            continue;
          }

          if (Number(submission.assignment_id) !== Number(assignmentId)) {
            results.failed.push({
              submissionId,
              error: 'Submission does not belong to this assignment'
            });
            continue;
          }

          const pointsValue = gradeData.points !== undefined ? gradeData.points : gradeData.score;
          const pointsEarned = Number(pointsValue);

          if (!Number.isFinite(pointsEarned) || pointsEarned < 0) {
            results.failed.push({
              submissionId,
              error: 'Points must be a number of 0 or more'
            });
            continue;
          }

          if (pointsEarned > maxPoints) {
            results.failed.push({
              submissionId,
              error: `Points exceed maximum (${maxPoints})`
            });
            continue;
          }

          const percentage = percentageOf(pointsEarned, maxPoints);

          await saveGradeRow({
            submission_id: submissionId,
            assignment_id: Number(assignmentId),
            student_id: submission.student_id,
            teacher_id: req.user.id,
            points_earned: pointsEarned,
            max_points: maxPoints,
            grade: percentage === null ? null : Helpers.getGradeFromPercentage(percentage),
            feedback: gradeData.feedback || null,
            grade_points: gradePointsFromPercentage(percentage)
          });

          await Submission.update(submissionId, { status: 'graded' });

          results.successful.push(submissionId);
        } catch (error) {
          results.failed.push({
            submissionId,
            error: error.message
          });
        }
      }

      res.status(200).json({
        success: true,
        message: `Bulk grading completed. Successful: ${results.successful.length}, Failed: ${results.failed.length}`,
        data: results
      });
    } catch (error) {
      console.error('Bulk grade error:', error);
      res.status(500).json({
        success: false,
        message: 'Internal server error',
        error: error.message
      });
    }
  },

  // Get grades for course
  getCourseGrades: async (req, res) => {
    try {
      const { courseId } = req.params;
      const page = parseInt(req.query.page, 10) || 1;
      const limit = parseInt(req.query.limit, 10) || 50;

      // Verify course and permissions
      const course = await Course.findById(courseId);
      if (!course) {
        return res.status(404).json({
          success: false,
          message: 'Course not found'
        });
      }

      const isStudent = req.user.role_name === 'student';

      // Students may only read their own grades; everyone else must own the course
      if (!isStudent && !canManageCourse(course, req.user)) {
        return res.status(403).json({
          success: false,
          message: 'Access denied. Only the course instructor or an admin can read the gradebook.'
        });
      }

      const rows = await Grade.findByCourse(courseId);
      const visibleRows = isStudent
        ? rows.filter((row) => Number(row.student_id) === Number(req.user.id))
        : rows;

      const offset = (page - 1) * limit;
      const grades = visibleRows.slice(offset, offset + limit);

      res.status(200).json({
        success: true,
        data: {
          grades,
          course: {
            id: course.id,
            name: course.title,
            code: course.course_code
          },
          totalPages: Math.max(1, Math.ceil(visibleRows.length / limit)),
          currentPage: page,
          total: visibleRows.length
        }
      });
    } catch (error) {
      console.error('Get course grades error:', error);
      res.status(500).json({
        success: false,
        message: 'Internal server error',
        error: error.message
      });
    }
  },

  // Get student gradebook
  getStudentGradebook: async (req, res) => {
    try {
      const studentId = req.user.role_name === 'student' ? req.user.id : req.params.studentId;

      if (!studentId) {
        return res.status(400).json({
          success: false,
          message: 'Student ID is required'
        });
      }

      // Check permissions
      if (req.user.role_name === 'student' && Number(studentId) !== Number(req.user.id)) {
        return res.status(403).json({
          success: false,
          message: 'Access denied'
        });
      }

      const rows = await Grade.findByStudent(studentId);

      const courseIds = [...new Set(rows.map((row) => row.course_id))];
      const creditsByCourse = await getCreditsByCourse(courseIds);

      const [student] = await db.query(
        'SELECT id, name, student_id FROM users WHERE id = ?',
        [studentId]
      );

      const grades = buildCourseGradebook(rows, creditsByCourse);

      const overallStats = Helpers.calculateGPA(
        grades
          .filter((course) => course.grade !== null)
          .map((course) => ({
            grade_points: gradePointsFromPercentage(course.grade),
            credits: course.credits
          }))
      );
      overallStats.totalCourses = grades.length;

      res.status(200).json({
        success: true,
        data: {
          grades,
          overallStats,
          student: student || { id: studentId, name: null, student_id: null }
        }
      });
    } catch (error) {
      console.error('Get student gradebook error:', error);
      res.status(500).json({
        success: false,
        message: 'Internal server error',
        error: error.message
      });
    }
  },

  // Update grade
  updateGrade: async (req, res) => {
    try {
      const { gradeId, assignmentId } = req.params;
      const { points, feedback } = req.body;

      const grade = await Grade.findById(gradeId);
      if (!grade) {
        return res.status(404).json({
          success: false,
          message: 'Grade record not found'
        });
      }

      if (Number(grade.assignment_id) !== Number(assignmentId)) {
        return res.status(404).json({
          success: false,
          message: 'Assignment grade not found'
        });
      }

      // Course ownership, through the assignment the grade belongs to
      const course = await getCourseForAssignment(assignmentId);
      if (!course) {
        return res.status(404).json({
          success: false,
          message: 'Course not found'
        });
      }

      if (!canManageCourse(course, req.user)) {
        return res.status(403).json({
          success: false,
          message: 'Access denied'
        });
      }

      // Get assignment for max points validation
      const assignment = await Assignment.findById(assignmentId);
      if (!assignment) {
        return res.status(404).json({
          success: false,
          message: 'Assignment not found'
        });
      }

      const maxPoints = Number(assignment.max_points);
      const pointsEarned = Number(points);

      if (!Number.isFinite(pointsEarned) || pointsEarned < 0) {
        return res.status(400).json({
          success: false,
          message: 'Points must be a number of 0 or more'
        });
      }

      if (pointsEarned > maxPoints) {
        return res.status(400).json({
          success: false,
          message: `Points cannot exceed maximum points (${maxPoints})`
        });
      }

      const percentage = percentageOf(pointsEarned, maxPoints);

      await Grade.update(gradeId, {
        points_earned: pointsEarned,
        max_points: maxPoints,
        grade: percentage === null ? null : Helpers.getGradeFromPercentage(percentage),
        feedback,
        grade_points: gradePointsFromPercentage(percentage)
      });

      // Points and feedback live on the grade row, so only the status is mirrored here
      if (grade.submission_id) {
        await db.query(
          "UPDATE submissions SET status = 'graded', updated_at = NOW() WHERE id = ?",
          [grade.submission_id]
        );
      }

      const updated = await Grade.findById(gradeId);

      res.status(200).json({
        success: true,
        message: 'Grade updated successfully',
        data: updated
      });
    } catch (error) {
      console.error('Update grade error:', error);
      res.status(500).json({
        success: false,
        message: 'Internal server error',
        error: error.message
      });
    }
  },

  // Get grade statistics for course
  getGradeStatistics: async (req, res) => {
    try {
      const { courseId } = req.params;

      // Ownership comes from the join chain courses -> assignments -> grades
      const rows = await db.query(`
        SELECT
          c.id,
          c.title,
          c.course_code,
          c.teacher_id,
          COUNT(DISTINCT CASE WHEN g.id IS NOT NULL THEN g.student_id END) as total_students,
          COUNT(g.id) as graded_count,
          COALESCE(AVG(g.points_earned), 0) as average_points,
          COALESCE(AVG(CASE WHEN g.max_points > 0 THEN (g.points_earned / g.max_points) * 100 END), 0) as average_percentage,
          COALESCE(MAX(CASE WHEN g.max_points > 0 THEN (g.points_earned / g.max_points) * 100 END), 0) as highest_percentage,
          COALESCE(MIN(CASE WHEN g.max_points > 0 THEN (g.points_earned / g.max_points) * 100 END), 0) as lowest_percentage,
          SUM(CASE WHEN g.grade = 'A' THEN 1 ELSE 0 END) as grade_a,
          SUM(CASE WHEN g.grade = 'B' THEN 1 ELSE 0 END) as grade_b,
          SUM(CASE WHEN g.grade = 'C' THEN 1 ELSE 0 END) as grade_c,
          SUM(CASE WHEN g.grade = 'D' THEN 1 ELSE 0 END) as grade_d,
          SUM(CASE WHEN g.grade = 'F' OR g.grade IS NULL THEN 1 ELSE 0 END) as grade_f
        FROM courses c
        LEFT JOIN assignments a ON a.course_id = c.id
        LEFT JOIN grades g ON g.assignment_id = a.id
        WHERE c.id = ?
        GROUP BY c.id
      `, [courseId]);

      if (rows.length === 0) {
        return res.status(404).json({
          success: false,
          message: 'Course not found'
        });
      }

      const row = rows[0];

      if (!canManageCourse(row, req.user)) {
        return res.status(403).json({
          success: false,
          message: 'Access denied. Only the course instructor or an admin can read grade statistics.'
        });
      }

      const totalStudents = Number(row.total_students || 0);

      if (Number(row.graded_count || 0) === 0) {
        return res.status(404).json({
          success: false,
          message: 'No grades found for this course'
        });
      }

      const statistics = {
        course: row.title,
        courseId: row.id,
        courseCode: row.course_code,
        totalStudents,
        gradedStudents: totalStudents,
        gradedCount: Number(row.graded_count || 0),
        averagePoints: round2(row.average_points),
        averageGrade: round2(row.average_percentage),
        highestGrade: round2(row.highest_percentage),
        lowestGrade: round2(row.lowest_percentage),
        gradeDistribution: {
          A: Number(row.grade_a || 0),
          B: Number(row.grade_b || 0),
          C: Number(row.grade_c || 0),
          D: Number(row.grade_d || 0),
          F: Number(row.grade_f || 0)
        }
      };

      res.status(200).json({
        success: true,
        data: statistics
      });
    } catch (error) {
      console.error('Get grade statistics error:', error);
      res.status(500).json({
        success: false,
        message: 'Internal server error',
        error: error.message
      });
    }
  },

  // Export grades
  exportGrades: async (req, res) => {
    try {
      const { courseId, format = 'csv' } = req.params;
      const isAdmin = req.user.role_name === 'admin';

      // Ownership is enforced inside the join, so a foreign course exports nothing
      const rows = await db.query(`
        SELECT
          c.id,
          c.title,
          c.course_code,
          g.id as grade_id,
          g.assignment_id,
          g.student_id,
          g.points_earned,
          g.max_points,
          g.grade,
          g.feedback,
          g.graded_at,
          a.title as assignment_title,
          u.name as student_name,
          u.student_id as student_number
        FROM grades g
        JOIN assignments a ON g.assignment_id = a.id
        JOIN courses c ON a.course_id = c.id
        JOIN users u ON g.student_id = u.id
        WHERE a.course_id = ?${isAdmin ? '' : ' AND c.teacher_id = ?'}
        ORDER BY u.name, a.title
      `, isAdmin ? [courseId] : [courseId, req.user.id]);

      let course = rows.length > 0 ? rows[0] : null;

      if (!course) {
        const [found] = await db.query(
          'SELECT c.id, c.title, c.course_code, c.teacher_id FROM courses c WHERE c.id = ?',
          [courseId]
        );

        if (!found) {
          return res.status(404).json({
            success: false,
            message: 'Course not found'
          });
        }

        if (!canManageCourse(found, req.user)) {
          return res.status(403).json({
            success: false,
            message: 'Access denied'
          });
        }

        course = found;
      }

      const grades = buildStudentExport(rows);

      if (format !== 'csv') {
        return res.status(200).json({
          success: true,
          data: grades
        });
      }

      const csvData = convertGradesToCSV(grades, course);

      const filename = `grades-${sanitizeFilename(course.course_code)}-${Helpers.formatDate(new Date())}.csv`;

      res.set({
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${filename}"`
      });

      return res.send(csvData);
    } catch (error) {
      console.error('Export grades error:', error);
      res.status(500).json({
        success: false,
        message: 'Internal server error',
        error: error.message
      });
    }
  }
};

// Helper functions

// Admins own every course; an instructor owns the course they teach
function canManageCourse(course, user) {
  if (!user) return false;
  if (user.role_name === 'admin') return true;
  return Number(course.teacher_id) === Number(user.id);
}

// The course an assignment belongs to, with the owner who may grade it
async function getCourseForAssignment(assignmentId) {
  const rows = await db.query(`
    SELECT c.id, c.title, c.course_code, c.teacher_id
    FROM assignments a
    JOIN courses c ON a.course_id = c.id
    WHERE a.id = ?
  `, [assignmentId]);

  return rows[0] || null;
}

// One grade row per submission: update when it exists, insert when it does not
async function saveGradeRow(gradeData) {
  const existing = await db.query('SELECT id FROM grades WHERE submission_id = ?', [gradeData.submission_id]);

  if (existing.length > 0) {
    await Grade.update(existing[0].id, gradeData);
    return existing[0].id;
  }

  return Grade.create(gradeData);
}

function round2(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.round(number * 100) / 100;
}

// Percentage scored across a set of grade rows (null when nothing was graded)
function percentageOf(pointsEarned, maxPoints) {
  const earned = Number(pointsEarned);
  const max = Number(maxPoints);

  if (!Number.isFinite(earned) || !Number.isFinite(max) || max <= 0) return null;

  return round2((earned / max) * 100);
}

// Grade points on the 4.0 scale, matching Instructor model grading
function gradePointsFromPercentage(percentage) {
  if (percentage === null) return null;
  if (percentage >= 90) return 4.0;
  if (percentage >= 85) return 3.7;
  if (percentage >= 80) return 3.3;
  if (percentage >= 75) return 3.0;
  if (percentage >= 70) return 2.7;
  if (percentage >= 65) return 2.3;
  if (percentage >= 60) return 2.0;
  if (percentage >= 55) return 1.7;
  if (percentage >= 50) return 1.3;
  if (percentage >= 45) return 1.0;
  return 0.0;
}

// Course credits keyed by course id, for the GPA
async function getCreditsByCourse(courseIds) {
  const creditsByCourse = {};
  if (courseIds.length === 0) return creditsByCourse;

  const rows = await db.query('SELECT id, credits FROM courses WHERE id IN (?)', [courseIds]);
  for (const row of rows) {
    creditsByCourse[row.id] = Number(row.credits) || 0;
  }

  return creditsByCourse;
}

// Grade rows grouped per course, with the overall percentage for each
function buildCourseGradebook(rows, creditsByCourse) {
  const byCourse = {};

  for (const row of rows) {
    const key = row.course_id;

    if (!byCourse[key]) {
      byCourse[key] = {
        course_id: row.course_id,
        course_code: row.course_code,
        course_title: row.course_title,
        credits: creditsByCourse[row.course_id] || 0,
        grade: null,
        letterGrade: null,
        assignments: []
      };
    }

    byCourse[key].assignments.push({
      id: row.id,
      assignment_id: row.assignment_id,
      assignment_title: row.assignment_title,
      max_points: Number(row.max_points),
      points_earned: Number(row.points_earned),
      grade: row.grade,
      feedback: row.feedback,
      graded_at: row.graded_at
    });
  }

  return Object.values(byCourse)
    .map((course) => {
      const percentage = percentageOf(
        course.assignments.reduce((sum, a) => sum + a.points_earned, 0),
        course.assignments.reduce((sum, a) => sum + a.max_points, 0)
      );

      return {
        ...course,
        grade: percentage,
        letterGrade: percentage === null ? null : Helpers.getGradeFromPercentage(percentage)
      };
    })
    .sort((a, b) => a.course_title.localeCompare(b.course_title));
}

// Grade rows grouped per student, with the overall percentage for each
function buildStudentExport(rows) {
  const byStudent = {};

  for (const row of rows) {
    const key = row.student_id;

    if (!byStudent[key]) {
      byStudent[key] = {
        student_id: row.student_id,
        student_number: row.student_number,
        student_name: row.student_name,
        overallGrade: null,
        letterGrade: null,
        grades: []
      };
    }

    byStudent[key].grades.push(row);
  }

  return Object.values(byStudent).map((student) => {
    const percentage = percentageOf(
      student.grades.reduce((sum, row) => sum + Number(row.points_earned), 0),
      student.grades.reduce((sum, row) => sum + Number(row.max_points), 0)
    );

    return {
      ...student,
      overallGrade: percentage,
      letterGrade: percentage === null ? null : Helpers.getGradeFromPercentage(percentage)
    };
  });
}

// CSV formula injection: quote every cell and prefix = + - @ with a single quote
function csvCell(value) {
  const raw = value === null || value === undefined ? '' : String(value);
  const guarded = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;

  return `"${guarded.replace(/"/g, '""')}"`;
}

function convertGradesToCSV(grades, course) {
  const headers = ['Student ID', 'Name', 'Overall Grade', 'Letter Grade'];

  // Get all assignment titles
  const assignmentTitles = [];
  const seenTitles = new Set();
  for (const grade of grades) {
    for (const row of grade.grades) {
      if (!seenTitles.has(row.assignment_title)) {
        seenTitles.add(row.assignment_title);
        assignmentTitles.push(row.assignment_title);
      }
    }
  }

  const allHeaders = [...headers, ...assignmentTitles];
  const csvRows = [allHeaders];

  grades.forEach((grade) => {
    const byTitle = new Map(grade.grades.map((row) => [row.assignment_title, row]));

    const row = [
      grade.student_number,
      grade.student_name,
      grade.overallGrade === null ? '' : grade.overallGrade,
      grade.letterGrade || ''
    ];

    // Add assignment grades
    assignmentTitles.forEach((title) => {
      const assignmentGrade = byTitle.get(title);
      row.push(assignmentGrade ? `${assignmentGrade.points_earned}/${assignmentGrade.max_points}` : '');
    });

    csvRows.push(row);
  });

  return csvRows.map((row) => row.map(csvCell).join(',')).join('\r\n');
}

function sanitizeFilename(value) {
  const safe = String(value === null || value === undefined ? '' : value).replace(/[^A-Za-z0-9._-]/g, '');

  return safe || 'course';
}

module.exports = gradeController;
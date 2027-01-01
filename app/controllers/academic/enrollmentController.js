const db = require('../../../config/database');
const Enrollment = require('../../models/Enrollment');
const Course = require('../../models/Course');
const { ROLES } = require('../../../config/constants');

// The enrollments.status enum (see config/constants ENROLLMENT_STATUS)
const VALID_STATUSES = ['active', 'inactive', 'completed', 'dropped'];

const enrollmentController = {
  // Get enrollments for a course (instructor of the course, or admin)
  getCourseEnrollments: async (req, res) => {
    try {
      const { courseId } = req.params;
      const page = parseInt(req.query.page) || 1;
      const limit = parseInt(req.query.limit) || 50;
      const { status } = req.query;

      const course = await Course.findById(courseId);
      if (!course) {
        return res.status(404).json({
          success: false,
          message: 'Course not found'
        });
      }

      if (!canManageEnrollmentsFor(course, req.user)) {
        return res.status(403).json({
          success: false,
          message: 'Access denied. You can only view enrollments for courses you teach.'
        });
      }

      const filters = { course_id: courseId };
      if (status) filters.status = status;

      const enrollmentsData = await Enrollment.findAll(filters, page, limit);

      res.status(200).json({
        success: true,
        data: {
          enrollments: enrollmentsData.enrollments,
          totalPages: enrollmentsData.totalPages,
          currentPage: enrollmentsData.page,
          total: enrollmentsData.total
        }
      });
    } catch (error) {
      console.error('Get course enrollments error:', error);
      res.status(500).json({
        success: false,
        message: 'Internal server error',
        error: error.message
      });
    }
  },

  // Get enrollments for a student (a student always sees only their own)

  // Update enrollment status (and the grade, for instructors and admins only)
  updateEnrollmentStatus: async (req, res) => {
    try {
      const { enrollmentId } = req.params;
      const { status, grade } = req.body;

      if (!VALID_STATUSES.includes(status)) {
        return res.status(400).json({
          success: false,
          message: 'Invalid status'
        });
      }

      const enrollment = await Enrollment.findById(enrollmentId);
      if (!enrollment) {
        return res.status(404).json({
          success: false,
          message: 'Enrollment not found'
        });
      }

      // Admin sees everything, an instructor only the courses they teach, a
      // student only their own enrollment
      const isPrivileged = req.user.role_name === ROLES.ADMIN;
      if (!isPrivileged && !(await canUpdateEnrollment(enrollment, req.user))) {
        return res.status(403).json({
          success: false,
          message: 'Access denied'
        });
      }

      const canSetGrade = [ROLES.ADMIN, ROLES.INSTRUCTOR].includes(req.user.role_name);
      if (grade !== undefined && !canSetGrade) {
        return res.status(403).json({
          success: false,
          message: 'Only instructors and admins can set enrollment grades'
        });
      }

      if (status === 'completed') {
        // updateStatus() also writes completion_date, which this schema has no
        // column for, so the completed transition is written out directly
        await db.query(
          "UPDATE enrollments SET status = 'completed', updated_at = NOW() WHERE id = ?",
          [enrollmentId]
        );

        if (enrollment.status === 'active') {
          await db.query(
            'UPDATE courses SET current_students = GREATEST(0, current_students - 1) WHERE id = ?',
            [enrollment.course_id]
          );
        }
      } else {
        await Enrollment.updateStatus(enrollmentId, status);
      }

      if (grade !== undefined) {
        await db.query(
          'UPDATE enrollments SET grade = ?, updated_at = NOW() WHERE id = ?',
          [grade, enrollmentId]
        );
      }

      const updatedEnrollment = await Enrollment.findById(enrollmentId);

      res.status(200).json({
        success: true,
        message: 'Enrollment status updated successfully',
        data: updatedEnrollment
      });
    } catch (error) {
      console.error('Update enrollment status error:', error);
      res.status(500).json({
        success: false,
        message: 'Internal server error',
        error: error.message
      });
    }
  },

  // Drop enrollment (the student it belongs to, or an admin)
  dropEnrollment: async (req, res) => {
    try {
      const { enrollmentId } = req.params;

      const enrollment = await Enrollment.findById(enrollmentId);
      if (!enrollment) {
        return res.status(404).json({
          success: false,
          message: 'Enrollment not found'
        });
      }

      const isOwner = Number(enrollment.student_id) === Number(req.user.id);
      if (!isOwner && req.user.role_name !== ROLES.ADMIN) {
        return res.status(403).json({
          success: false,
          message: 'Access denied'
        });
      }

      if (enrollment.status === 'completed') {
        return res.status(400).json({
          success: false,
          message: 'A completed enrollment cannot be dropped'
        });
      }

      if (enrollment.status === 'dropped') {
        return res.status(400).json({
          success: false,
          message: 'Enrollment is already dropped'
        });
      }

      // The drop deadline is the end of the course's own run; there is no
      // stored drop-deadline column to invent a window from
      const course = await Course.findById(enrollment.course_id);
      if (dropDeadlinePassed(course)) {
        return res.status(400).json({
          success: false,
          message: 'Drop deadline has passed: the course has ended'
        });
      }

      await Enrollment.updateStatus(enrollmentId, 'dropped');

      const updatedEnrollment = await Enrollment.findById(enrollmentId);

      res.status(200).json({
        success: true,
        message: 'Successfully dropped from course',
        data: updatedEnrollment
      });
    } catch (error) {
      console.error('Drop enrollment error:', error);
      res.status(500).json({
        success: false,
        message: 'Internal server error',
        error: error.message
      });
    }
  },

  // Bulk enroll students in a course (instructor of the course, or admin)

  // Get enrollment statistics (admin/instructor only)
  getEnrollmentStats: async (req, res) => {
    try {
      if (![ROLES.ADMIN, ROLES.INSTRUCTOR].includes(req.user.role_name)) {
        return res.status(403).json({
          success: false,
          message: 'Access denied. Only admins and instructors can view enrollment statistics.'
        });
      }

      const statistics = await Enrollment.getStatistics();

      res.status(200).json({
        success: true,
        data: {
          statusStats: statistics.byStatus,
          departmentStats: statistics.byDepartment,
          monthlyTrends: statistics.monthlyTrends,
          popularCourses: statistics.popularCourses
        }
      });
    } catch (error) {
      console.error('Get enrollment stats error:', error);
      res.status(500).json({
        success: false,
        message: 'Internal server error',
        error: error.message
      });
    }
  }
};

// Helper functions

// Admins may manage any enrollment; instructors only those of courses they teach
function canManageEnrollmentsFor(course, user) {
  if (user.role_name === ROLES.ADMIN) return true;
  if (user.role_name === ROLES.INSTRUCTOR) {
    return Number(course.teacher_id) === Number(user.id);
  }
  return false;
}

// A student only ever touches their own enrollment
async function canUpdateEnrollment(enrollment, user) {
  if (user.role_name === ROLES.STUDENT) {
    return Number(enrollment.student_id) === Number(user.id);
  }
  if (user.role_name === ROLES.INSTRUCTOR) {
    const rows = await db.query(
      `SELECT c.id
       FROM enrollments e
       JOIN courses c ON e.course_id = c.id
       WHERE e.id = ? AND c.teacher_id = ?`,
      [enrollment.id, user.id]
    );
    return rows.length > 0;
  }
  return false;
}

// The course's end_date is the drop deadline; no date means no deadline.
// end_date arrives from mysql2 as a Date (or a plain date string), so both
// sides are normalised to a YYYY-MM-DD before comparing.
function dropDeadlinePassed(course) {
  if (!course || !course.end_date) return false;

  const end = new Date(course.end_date);
  if (Number.isNaN(end.getTime())) return false;

  const endDate = end.toISOString().slice(0, 10);
  const today = new Date().toISOString().slice(0, 10);
  return today > endDate;
}

module.exports = enrollmentController;
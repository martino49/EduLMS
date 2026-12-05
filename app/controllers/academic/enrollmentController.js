const db = require('../../../config/database');
const Enrollment = require('../../models/Enrollment');
const Course = require('../../models/Course');
const Student = require('../../models/Student');
const { ROLES } = require('../../../config/constants');

// The enrollments.status enum (see config/constants ENROLLMENT_STATUS)
const VALID_STATUSES = ['active', 'inactive', 'completed', 'dropped'];

// Enrollment.create rejects with these reasons for expected conditions
// (duplicate, full course, course not open yet) rather than an internal error
const ENROLLMENT_REJECTIONS = new Set([
  'Student is already enrolled in this course',
  'Course not found or not available for enrollment',
  'Course has reached maximum capacity',
  'Course has not started yet'
]);

const enrollmentController = {
  // Enroll a student in a course (instructor of the course, or admin)
  enrollStudent: async (req, res) => {
    try {
      const { courseId, studentId } = req.body;

      if (!courseId || !studentId) {
        return res.status(400).json({
          success: false,
          message: 'Course ID and Student ID are required'
        });
      }

      const course = await Course.findById(courseId);
      if (!course || course.status !== 'active') {
        return res.status(404).json({
          success: false,
          message: 'Course not found or not active'
        });
      }

      if (!canManageEnrollmentsFor(course, req.user)) {
        return res.status(403).json({
          success: false,
          message: 'Access denied. You can only enroll students in courses you teach.'
        });
      }

      // The student record lives in users; findByUserId also proves the role
      const student = await Student.findByUserId(studentId);
      if (!student) {
        return res.status(404).json({
          success: false,
          message: 'Student not found'
        });
      }

      // create() owns the duplicate, capacity and start-date checks
      const result = await Enrollment.create({
        student_id: studentId,
        course_id: courseId,
        status: 'active'
      });

      const enrollment = await Enrollment.findById(result.enrollmentId);

      res.status(201).json({
        success: true,
        message: result.reactivated
          ? 'Student enrollment reactivated successfully'
          : 'Student enrolled successfully',
        data: enrollment
      });
    } catch (error) {
      console.error('Enroll student error:', error);

      if (ENROLLMENT_REJECTIONS.has(error.message)) {
        return res.status(400).json({
          success: false,
          message: error.message
        });
      }

      res.status(500).json({
        success: false,
        message: 'Internal server error',
        error: error.message
      });
    }
  },

  // Student self-enrollment
  selfEnroll: async (req, res) => {
    try {
      const { courseId } = req.body;
      const studentId = req.user.id;

      if (!courseId) {
        return res.status(400).json({
          success: false,
          message: 'Course ID is required'
        });
      }

      if (req.user.role_name !== ROLES.STUDENT) {
        return res.status(403).json({
          success: false,
          message: 'Only students can self-enroll in a course'
        });
      }

      const course = await Course.findById(courseId);
      if (!course || course.status !== 'active') {
        return res.status(404).json({
          success: false,
          message: 'Course not found or not active'
        });
      }

      // create() owns the duplicate, capacity and start-date checks
      const result = await Enrollment.create({
        student_id: studentId,
        course_id: courseId,
        status: 'active'
      });

      const enrollment = await Enrollment.findById(result.enrollmentId);

      res.status(201).json({
        success: true,
        message: result.reactivated
          ? 'Enrollment reactivated successfully'
          : 'Enrolled in course successfully',
        data: enrollment
      });
    } catch (error) {
      console.error('Self-enroll error:', error);

      if (ENROLLMENT_REJECTIONS.has(error.message)) {
        return res.status(400).json({
          success: false,
          message: error.message
        });
      }

      res.status(500).json({
        success: false,
        message: 'Internal server error',
        error: error.message
      });
    }
  },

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
  getStudentEnrollments: async (req, res) => {
    try {
      const studentId = req.user.role_name === ROLES.STUDENT
        ? req.user.id
        : (req.query.studentId || req.user.id);

      const page = parseInt(req.query.page) || 1;
      const limit = parseInt(req.query.limit) || 20;
      const { status } = req.query;

      const enrollmentsData = await Enrollment.findAll({ student_id: studentId, status }, page, limit);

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
      console.error('Get student enrollments error:', error);
      res.status(500).json({
        success: false,
        message: 'Internal server error',
        error: error.message
      });
    }
  },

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
  bulkEnrollStudents: async (req, res) => {
    try {
      const { courseId, studentIds } = req.body;

      if (!studentIds || !Array.isArray(studentIds)) {
        return res.status(400).json({
          success: false,
          message: 'Student IDs array is required'
        });
      }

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
          message: 'Access denied. You can only enroll students in courses you teach.'
        });
      }

      const results = {
        successful: [],
        failed: []
      };

      for (const studentId of studentIds) {
        try {
          // create() owns the duplicate, capacity and start-date checks
          await Enrollment.create({
            student_id: studentId,
            course_id: courseId,
            status: 'active'
          });

          results.successful.push(studentId);
        } catch (error) {
          results.failed.push({
            studentId,
            error: error.message
          });
        }
      }

      res.status(200).json({
        success: true,
        message: `Bulk enrollment completed. Successful: ${results.successful.length}, Failed: ${results.failed.length}`,
        data: results
      });
    } catch (error) {
      console.error('Bulk enroll error:', error);
      res.status(500).json({
        success: false,
        message: 'Internal server error',
        error: error.message
      });
    }
  },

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
const db = require('../../../config/database');
const fs = require('fs');
const path = require('path');
const Submission = require('../../models/Submission');
const Assignment = require('../../models/Assignment');
const Course = require('../../models/Course');
const { validationResult } = require('express-validator');
const { ROLES } = require('../../../config/constants');
const fileService = require('../../services/fileService');

const UPLOAD_ROOT = path.join(process.cwd(), 'public', 'uploads');

const submissionController = {
// Submit assignment (student)
submitAssignment: async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          success: false,
          message: 'Validation errors',
          errors: errors.array()
        });
      }

      const { assignmentId } = req.params;
      const { submissionText } = req.body;

      // Verify assignment exists and is published
      const assignment = await Assignment.findById(assignmentId);
      if (!assignment) {
        return res.status(404).json({
          success: false,
          message: 'Assignment not found'
        });
      }

      if (assignment.status !== 'published') {
        return res.status(400).json({
          success: false,
          message: 'Assignment is not published'
        });
      }

      // Verify student is enrolled in the course
      const isEnrolled = await Course.isStudentEnrolled(assignment.course_id, req.user.id);
      if (!isEnrolled) {
        return res.status(403).json({
          success: false,
          message: 'You are not enrolled in this course'
        });
      }

      // One submission per student per assignment
      const existing = await db.query(
        'SELECT id FROM submissions WHERE assignment_id = ? AND student_id = ?',
        [assignmentId, req.user.id]
      );

      if (existing.length > 0) {
        return res.status(400).json({
          success: false,
          message: 'You have already submitted this assignment'
        });
      }

      // File submissions arrive here only when the upload middleware is mounted on
      // the route (routes/submissions.js attaches it for form-data requests)
      const file = req.file;
      if (assignment.submission_type === 'file' && !file) {
        return res.status(400).json({
          success: false,
          message: 'This assignment requires a file upload (multipart/form-data field "file")'
        });
      }

      if (file && Number(file.size) > Number(assignment.max_file_size || 10 * 1024 * 1024)) {
        await fs.promises.unlink(file.path).catch(() => {});
        return res.status(400).json({
          success: false,
          message: 'File exceeds the maximum size for this assignment'
        });
      }

      if (!file && !submissionText) {
        return res.status(400).json({
          success: false,
          message: 'A written answer or a file is required'
        });
      }

      // create() validates the assignment state, sets is_late/status from the
      // due date and notifies the course instructor
      const result = await Submission.create({
        assignment_id: assignmentId,
        student_id: req.user.id,
        submission_text: submissionText || null,
        file_path: file ? path.relative(UPLOAD_ROOT, file.path).split(path.sep).join('/') : null,
        file_name: file ? file.originalname : null,
        file_size: file ? file.size : null
      });

      const submission = await Submission.findById(result.submissionId);

      res.status(201).json({
        success: true,
        message: result.isLate
          ? 'Assignment submitted successfully and marked as late'
          : 'Assignment submitted successfully',
        data: submission
      });
    } catch (error) {
      console.error('Submit assignment error:', error);
      res.status(500).json({
        success: false,
        message: 'Internal server error',
        error: error.message
      });
    }
  },

  // Get submissions for assignment (instructor view)
  getAssignmentSubmissions: async (req, res) => {
    try {
      const { assignmentId } = req.params;
      const page = parseInt(req.query.page) || 1;
      const limit = parseInt(req.query.limit) || 20;
      const { status, lateOnly } = req.query;

      // Verify assignment exists
      const assignment = await Assignment.findById(assignmentId);
      if (!assignment) {
        return res.status(404).json({
          success: false,
          message: 'Assignment not found'
        });
      }

      // Only the instructor of the course (or an admin) may view submissions
      const isInstructor = await isCourseInstructor(assignment.course_id, req.user.id);
      if (!isInstructor && req.user.role_name !== ROLES.ADMIN) {
        return res.status(403).json({
          success: false,
          message: 'Access denied. Only course instructor can view submissions.'
        });
      }

      const filters = { assignment_id: assignmentId };
      if (status) filters.status = status;
      if (lateOnly === 'true') filters.is_late = true;

      const submissionsData = await Submission.findAll(filters, page, limit);
      const statistics = await Submission.getAssignmentStatistics(assignmentId);

      res.status(200).json({
        success: true,
        data: {
          submissions: submissionsData.submissions,
          statistics,
          assignment: {
            title: assignment.title,
            max_points: assignment.max_points,
            due_date: assignment.due_date
          },
          totalPages: submissionsData.totalPages,
          currentPage: submissionsData.page,
          total: submissionsData.total
        }
      });
    } catch (error) {
      console.error('Get assignment submissions error:', error);
      res.status(500).json({
        success: false,
        message: 'Internal server error',
        error: error.message
      });
    }
  },

  // Get student's submission
  getStudentSubmission: async (req, res) => {
    try {
      const { submissionId } = req.params;

      const submission = await Submission.findById(submissionId);
      if (!submission) {
        return res.status(404).json({
          success: false,
          message: 'Submission not found'
        });
      }

      // Students see only their own submission; instructors only those of
      // courses they teach
      const canAccess = await canAccessSubmission(submissionId, req.user);
      if (!canAccess) {
        return res.status(403).json({
          success: false,
          message: 'Access denied'
        });
      }

      res.status(200).json({
        success: true,
        data: submission
      });
    } catch (error) {
      console.error('Get student submission error:', error);
      res.status(500).json({
        success: false,
        message: 'Internal server error',
        error: error.message
      });
    }
  },

  // Update submission (student, before the deadline)
  updateSubmission: async (req, res) => {
    try {
      const { submissionId } = req.params;
      const { submissionText } = req.body;

      const submission = await Submission.findById(submissionId);
      if (!submission) {
        return res.status(404).json({
          success: false,
          message: 'Submission not found'
        });
      }

      // Students may only update their own submission
      const isOwner = await isSubmissionOwner(submissionId, req.user.id);
      if (!isOwner) {
        return res.status(403).json({
          success: false,
          message: 'Access denied'
        });
      }

      // Check if already graded
      if (submission.points_earned !== null && submission.points_earned !== undefined) {
        return res.status(400).json({
          success: false,
          message: 'Cannot update graded submission'
        });
      }

      // Updates are only allowed while the assignment is still open
      const assignment = await Assignment.findById(submission.assignment_id);
      if (!assignment) {
        return res.status(404).json({
          success: false,
          message: 'Assignment not found'
        });
      }

      if (new Date(assignment.due_date) < new Date()) {
        return res.status(400).json({
          success: false,
          message: 'Assignment submission deadline has passed'
        });
      }

      await Submission.update(submissionId, {
        submission_text: submissionText || submission.submission_text
      });

      const updated = await Submission.findById(submissionId);

      res.status(200).json({
        success: true,
        message: 'Submission updated successfully',
        data: updated
      });
    } catch (error) {
      console.error('Update submission error:', error);
      res.status(500).json({
        success: false,
        message: 'Internal server error',
        error: error.message
      });
    }
  },

  // Delete submission
  deleteSubmission: async (req, res) => {
    try {
      const { submissionId } = req.params;

      const submission = await Submission.findById(submissionId);
      if (!submission) {
        return res.status(404).json({
          success: false,
          message: 'Submission not found'
        });
      }

      // Only the owning student (or an admin) may delete
      const isOwner = await isSubmissionOwner(submissionId, req.user.id);
      if (!isOwner && req.user.role_name !== ROLES.ADMIN) {
        return res.status(403).json({
          success: false,
          message: 'Access denied'
        });
      }

      // Check if already graded
      if (submission.points_earned !== null && submission.points_earned !== undefined) {
        return res.status(400).json({
          success: false,
          message: 'Cannot delete graded submission'
        });
      }

      // Remove the stored file, if any
      if (submission.file_path) {
        await fileService.deleteFile(submission.file_path);
      }

      await Submission.delete(submissionId);

      res.status(200).json({
        success: true,
        message: 'Submission deleted successfully'
      });
    } catch (error) {
      console.error('Delete submission error:', error);
      res.status(500).json({
        success: false,
        message: 'Internal server error',
        error: error.message
      });
    }
  },

  // Download submission file
  downloadSubmissionFile: async (req, res) => {
    try {
      const { submissionId } = req.params;

      const submission = await Submission.findById(submissionId);
      if (!submission) {
        return res.status(404).json({
          success: false,
          message: 'Submission not found'
        });
      }

      // Ownership/teaching rights are checked before anything is streamed
      const canAccess = await canAccessSubmission(submissionId, req.user);
      if (!canAccess) {
        return res.status(403).json({
          success: false,
          message: 'Access denied'
        });
      }

      if (!submission.file_path) {
        return res.status(404).json({
          success: false,
          message: 'File not found'
        });
      }

      // A missing file on disk is a 404, not a 500
      try {
        await fileService.getFileInfo(submission.file_path);
      } catch (fileError) {
        return res.status(404).json({
          success: false,
          message: 'File not found'
        });
      }

      // streamFile sets Content-Type/Content-Length/Content-Disposition itself,
      // and only once the file is known to exist
      await fileService.streamFile(submission.file_path, res);
    } catch (error) {
      console.error('Download submission file error:', error);
      if (res.headersSent) {
        return res.end();
      }
      res.status(500).json({
        success: false,
        message: 'Internal server error',
        error: error.message
      });
    }
  },

  // Get submission history for a student on one assignment
  getSubmissionHistory: async (req, res) => {
    try {
      const { assignmentId, studentId } = req.params;

      // A student may only ever ask for their own history
      let targetStudentId = studentId || req.user.id;
      if (req.user.role_name === ROLES.STUDENT) {
        if (studentId && Number(studentId) !== Number(req.user.id)) {
          return res.status(403).json({
            success: false,
            message: 'Access denied'
          });
        }
        targetStudentId = req.user.id;
      }

      // Instructors may only look at assignments of courses they teach
      const assignment = await Assignment.findById(assignmentId);
      if (!assignment) {
        return res.status(404).json({
          success: false,
          message: 'Assignment not found'
        });
      }

      const isInstructor = await isCourseInstructor(assignment.course_id, req.user.id);
      if (!isInstructor && req.user.role_name !== ROLES.ADMIN && req.user.role_name !== ROLES.STUDENT) {
        return res.status(403).json({
          success: false,
          message: 'Access denied'
        });
      }

      const submissionsData = await Submission.findAll({
        assignment_id: assignmentId,
        student_id: targetStudentId
      });

      res.status(200).json({
        success: true,
        data: {
          submissions: submissionsData.submissions,
          total: submissionsData.total
        }
      });
    } catch (error) {
      console.error('Get submission history error:', error);
      res.status(500).json({
        success: false,
        message: 'Internal server error',
        error: error.message
      });
    }
  },

  // Get student's own submissions
  getMySubmissions: async (req, res) => {
    try {
      const filters = {};
      if (req.query.courseId) filters.course_id = req.query.courseId;
      if (req.query.status) filters.status = req.query.status;

      const submissions = await Submission.getStudentSubmissions(req.user.id, filters);

      res.status(200).json({
        success: true,
        data: {
          submissions,
          total: submissions.length
        }
      });
    } catch (error) {
      console.error('Get my submissions error:', error);
      res.status(500).json({
        success: false,
        message: 'Error loading submissions',
        error: error.message
      });
    }
  },

  // Grade submission (instructor only)
  gradeSubmission: async (req, res) => {
    try {
      const { submissionId } = req.params;
      const { points, feedback } = req.body;

      const submission = await Submission.findById(submissionId);
      if (!submission) {
        return res.status(404).json({
          success: false,
          message: 'Submission not found'
        });
      }

      // Only the instructor of the course (or an admin) may grade
      const canAccess = await canAccessSubmission(submissionId, req.user);
      if (!canAccess) {
        return res.status(403).json({
          success: false,
          message: 'Access denied. Only course instructor can grade submissions.'
        });
      }

      // Points must sit inside 0..max_points of the assignment
      const maxPoints = Number(submission.max_points);
      const pointsEarned = Number(points);
      if (!Number.isFinite(pointsEarned) || pointsEarned < 0 || pointsEarned > maxPoints) {
        return res.status(400).json({
          success: false,
          message: `Points must be between 0 and ${submission.max_points}`
        });
      }

      // The grade row needs the submission's real student_id, which the
      // findById join shadows with the user's student code
      const rawSubmission = await db.query(
        'SELECT assignment_id, student_id FROM submissions WHERE id = ?',
        [submissionId]
      );

      if (rawSubmission.length === 0) {
        return res.status(404).json({
          success: false,
          message: 'Submission not found'
        });
      }

      // graded_by is always the authenticated grader, never the request body
      const existingGrade = await db.query(
        'SELECT id FROM grades WHERE submission_id = ?',
        [submissionId]
      );

      if (existingGrade.length > 0) {
        await db.query(
          `UPDATE grades
           SET points_earned = ?, max_points = ?, feedback = ?, teacher_id = ?, graded_at = NOW()
           WHERE id = ?`,
          [pointsEarned, maxPoints, feedback || null, req.user.id, existingGrade[0].id]
        );
      } else {
        await db.query(
          `INSERT INTO grades (
             submission_id, assignment_id, student_id, teacher_id,
             points_earned, max_points, feedback, graded_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, NOW())`,
          [
            submissionId,
            rawSubmission[0].assignment_id,
            rawSubmission[0].student_id,
            req.user.id,
            pointsEarned,
            maxPoints,
            feedback || null
          ]
        );
      }

      await db.query(
        `UPDATE submissions SET status = 'graded', updated_at = NOW() WHERE id = ?`,
        [submissionId]
      );

      const graded = await Submission.findById(submissionId);

      res.status(200).json({
        success: true,
        message: 'Submission graded successfully',
        data: graded
      });
    } catch (error) {
      console.error('Grade submission error:', error);
      res.status(500).json({
        success: false,
        message: 'Error grading submission',
        error: error.message
      });
    }
  },

  // Get course submissions (instructor only)
  getCourseSubmissions: async (req, res) => {
    try {
      const { courseId } = req.params;
      const page = parseInt(req.query.page) || 1;
      const limit = parseInt(req.query.limit) || 20;

      // Verify course exists
      const course = await Course.findById(courseId);
      if (!course) {
        return res.status(404).json({
          success: false,
          message: 'Course not found'
        });
      }

      // Only the instructor of the course (or an admin) may list its submissions
      const isInstructor = await isCourseInstructor(courseId, req.user.id);
      if (!isInstructor && req.user.role_name !== ROLES.ADMIN) {
        return res.status(403).json({
          success: false,
          message: 'Access denied. Only course instructor can view submissions.'
        });
      }

      const submissionsData = await Submission.findAll({ course_id: courseId }, page, limit);

      res.status(200).json({
        success: true,
        data: {
          submissions: submissionsData.submissions,
          totalPages: submissionsData.totalPages,
          currentPage: submissionsData.page,
          total: submissionsData.total
        }
      });
    } catch (error) {
      console.error('Get course submissions error:', error);
      res.status(500).json({
        success: false,
        message: 'Error loading course submissions',
        error: error.message
      });
    }
  }
};

// Helper functions

// Does the user teach this course? (admins are checked separately, they pass everywhere)
async function isCourseInstructor(courseId, userId) {
  const rows = await db.query(
    `SELECT c.id
     FROM courses c
     JOIN users u ON c.teacher_id = u.id
     WHERE c.id = ? AND c.teacher_id = ?`,
    [courseId, userId]
  );
  return rows.length > 0;
}

// A student sees only their own submission, an instructor only those of
// courses they teach, and an admin sees everything. The owner and the course
// teacher are resolved in one join, because Submission.findById shadows
// student_id with the joining user's student code.
async function canAccessSubmission(submissionId, user) {
  if (user.role_name === ROLES.ADMIN) return true;

  const rows = await db.query(
    `SELECT s.id
     FROM submissions s
     JOIN assignments a ON s.assignment_id = a.id
     JOIN courses c ON a.course_id = c.id
     WHERE s.id = ? AND (s.student_id = ? OR c.teacher_id = ?)`,
    [submissionId, user.id, user.id]
  );

  return rows.length > 0;
}

// Only the student the submission belongs to may change or remove it
async function isSubmissionOwner(submissionId, userId) {
  const rows = await db.query(
    'SELECT id FROM submissions WHERE id = ? AND student_id = ?',
    [submissionId, userId]
  );
  return rows.length > 0;
}

module.exports = submissionController;
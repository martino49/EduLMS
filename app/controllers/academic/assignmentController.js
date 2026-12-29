const db = require('../../../config/database');
const Assignment = require('../../models/Assignment');
const Submission = require('../../models/Submission');
const { ROLES } = require('../../../config/constants');

// Admins may manage everything; instructors only the courses they teach
const canTeachCourse = async (courseId, user) => {
  if (user.role_name === ROLES.ADMIN) {
    return true;
  }

  const courses = await db.query(
    'SELECT id FROM courses WHERE id = ? AND teacher_id = ?',
    [courseId, user.id]
  );

  return courses.length > 0;
};

// An assignment belongs to a course, so ownership follows the course's teacher
const canManageAssignment = async (assignmentId, user) => {
  if (user.role_name === ROLES.ADMIN) {
    return true;
  }

  const assignments = await db.query(`
    SELECT a.id
    FROM assignments a
    JOIN courses c ON a.course_id = c.id
    WHERE a.id = ? AND c.teacher_id = ?
  `, [assignmentId, user.id]);

  return assignments.length > 0;
};

// Submissions are managed through the assignment's course
const canManageSubmission = async (submissionId, user) => {
  if (user.role_name === ROLES.ADMIN) {
    return true;
  }

  const submissions = await db.query(`
    SELECT s.id
    FROM submissions s
    JOIN assignments a ON s.assignment_id = a.id
    JOIN courses c ON a.course_id = c.id
    WHERE s.id = ? AND c.teacher_id = ?
  `, [submissionId, user.id]);

  return submissions.length > 0;
};

// Keep only the fields the request actually sent (the models default the rest)
const definedFields = (source, allowed) => {
  const fields = {};
  allowed.forEach((field) => {
    if (source[field] !== undefined) {
      fields[field] = source[field];
    }
  });

  return fields;
};

const assignmentController = {
  // List all assignments (with pagination and filtering)
  listAssignments: async (req, res) => {
    try {
      const page = parseInt(req.query.page) || 1;
      const limit = parseInt(req.query.limit) || 10;
      const courseId = req.query.courseId || '';
      const status = req.query.status || '';
      const type = req.query.type || '';
      const search = req.query.search || '';

      const filters = {};
      if (courseId) filters.course_id = courseId;
      if (status) filters.status = status;
      if (type) filters.type = type;
      if (search) filters.search = search;

      const assignmentsData = await Assignment.findAll(filters, page, limit);

      res.json({
        success: true,
        data: {
          assignments: assignmentsData.assignments,
          pagination: {
            current: page,
            pages: assignmentsData.totalPages,
            total: assignmentsData.total
          }
        }
      });
    } catch (error) {
      console.error('List assignments error:', error);
      res.status(500).json({
        success: false,
        message: 'Error loading assignments',
        error: error.message
      });
    }
  },

  // Get assignments for a specific course
  getCourseAssignments: async (req, res) => {
    try {
      const courseId = req.params.courseId;
      const page = parseInt(req.query.page) || 1;
      const limit = parseInt(req.query.limit) || 20;

      const assignmentsData = await Assignment.findAll({ course_id: courseId }, page, limit);

      res.json({
        success: true,
        data: {
          assignments: assignmentsData.assignments,
          pagination: {
            current: page,
            pages: assignmentsData.totalPages,
            total: assignmentsData.total
          }
        }
      });
    } catch (error) {
      console.error('Get course assignments error:', error);
      res.status(500).json({
        success: false,
        message: 'Error loading course assignments',
        error: error.message
      });
    }
  },

  // View single assignment
  viewAssignment: async (req, res) => {
    try {
      const assignmentId = req.params.assignmentId;
      const assignment = await Assignment.findById(assignmentId);

      if (!assignment) {
        return res.status(404).json({
          success: false,
          message: 'Assignment not found'
        });
      }

      // Check if user has access to this assignment
      const hasAccess = await Assignment.checkAccess(assignmentId, req.user.id, req.user.role_name);

      if (!hasAccess) {
        return res.status(403).json({
          success: false,
          message: 'You do not have access to this assignment'
        });
      }

      res.json({
        success: true,
        data: assignment
      });
    } catch (error) {
      console.error('View assignment error:', error);
      res.status(500).json({
        success: false,
        message: 'Error loading assignment',
        error: error.message
      });
    }
  },

  // Submit assignment (student only)
  submitAssignment: async (req, res) => {
    try {
      const assignmentId = req.params.assignmentId;
      const studentId = req.user.id;

      // Check if assignment exists and is active
      const assignment = await Assignment.findById(assignmentId);
      if (!assignment || assignment.status !== 'published') {
        return res.status(400).json({
          success: false,
          message: 'Assignment not available for submission'
        });
      }

      // Check if due date has passed
      if (new Date(assignment.due_date) < new Date()) {
        return res.status(400).json({
          success: false,
          message: 'Assignment submission deadline has passed'
        });
      }

      // Check if already submitted
      const existingSubmission = await db.query(
        'SELECT id FROM submissions WHERE assignment_id = ? AND student_id = ?',
        [assignmentId, studentId]
      );

      if (existingSubmission.length > 0) {
        return res.status(400).json({
          success: false,
          message: 'You have already submitted this assignment'
        });
      }

      const submission = await Submission.create({
        assignment_id: assignmentId,
        student_id: studentId,
        submission_text: req.body.submission_text || req.body.submissionText,
        file_path: req.body.file_path,
        file_name: req.body.file_name,
        file_size: req.body.file_size
      });

      res.json({
        success: true,
        message: 'Assignment submitted successfully',
        data: { submissionId: submission.submissionId }
      });
    } catch (error) {
      console.error('Submit assignment error:', error);
      res.status(500).json({
        success: false,
        message: 'Error submitting assignment',
        error: error.message
      });
    }
  },

  // View submission
  viewSubmission: async (req, res) => {
    try {
      const submissionId = req.params.submissionId;
      const submission = await Submission.findById(submissionId);

      if (!submission) {
        return res.status(404).json({
          success: false,
          message: 'Submission not found'
        });
      }

      // Check if user has access to view this submission
      const canView = await Assignment.canViewSubmission(submissionId, req.user.id, req.user.role_name);

      if (!canView) {
        return res.status(403).json({
          success: false,
          message: 'You do not have permission to view this submission'
        });
      }

      res.json({
        success: true,
        data: submission
      });
    } catch (error) {
      console.error('View submission error:', error);
      res.status(500).json({
        success: false,
        message: 'Error loading submission',
        error: error.message
      });
    }
  },

  // Update submission (student only)
  updateSubmission: async (req, res) => {
    try {
      const submissionId = req.params.submissionId;
      const studentId = req.user.id;

      // Check if submission belongs to student
      const submission = await db.query(
        'SELECT * FROM submissions WHERE id = ? AND student_id = ?',
        [submissionId, studentId]
      );

      if (submission.length === 0) {
        return res.status(403).json({
          success: false,
          message: 'You can only update your own submissions'
        });
      }

      // The assignment must still be open for submissions
      const assignment = await Assignment.findById(submission[0].assignment_id);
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

      const updateData = definedFields({
        submission_text: req.body.submission_text || req.body.submissionText,
        file_path: req.body.file_path,
        file_name: req.body.file_name,
        file_size: req.body.file_size,
        status: req.body.status
      }, ['submission_text', 'file_path', 'file_name', 'file_size', 'status']);

      if (Object.keys(updateData).length === 0) {
        return res.status(400).json({
          success: false,
          message: 'No valid fields to update'
        });
      }

      await Submission.update(submissionId, updateData);

      res.json({
        success: true,
        message: 'Submission updated successfully'
      });
    } catch (error) {
      console.error('Update submission error:', error);
      res.status(500).json({
        success: false,
        message: 'Error updating submission',
        error: error.message
      });
    }
  },

  // Delete submission (student only)
  deleteSubmission: async (req, res) => {
    try {
      const submissionId = req.params.submissionId;
      const studentId = req.user.id;

      // Check if submission belongs to student
      const submission = await db.query(
        'SELECT * FROM submissions WHERE id = ? AND student_id = ?',
        [submissionId, studentId]
      );

      if (submission.length === 0) {
        return res.status(403).json({
          success: false,
          message: 'You can only delete your own submissions'
        });
      }

      await Submission.delete(submissionId);

      res.json({
        success: true,
        message: 'Submission deleted successfully'
      });
    } catch (error) {
      console.error('Delete submission error:', error);
      res.status(500).json({
        success: false,
        message: 'Error deleting submission',
        error: error.message
      });
    }
  },

  // Create assignment (instructor/admin only)
  createAssignment: async (req, res) => {
    try {
      const courseId = req.body.course_id || req.body.courseId;

      if (!req.body.title || !courseId) {
        return res.status(400).json({
          success: false,
          message: 'Assignment title and course are required'
        });
      }

      // Instructors may only create assignments for their own courses
      if (!(await canTeachCourse(courseId, req.user))) {
        return res.status(403).json({
          success: false,
          message: 'You do not have permission to create assignments for this course'
        });
      }

      // The teacher is always the authenticated user, never the request body
      const assignmentData = {
        title: req.body.title,
        description: req.body.description,
        instructions: req.body.instructions,
        course_id: courseId,
        teacher_id: req.user.id,
        max_points: req.body.max_points || req.body.maxPoints,
        due_date: req.body.due_date || req.body.dueDate,
        submission_type: req.body.submission_type || req.body.submissionType,
        max_file_size: req.body.max_file_size || req.body.maxFileSize,
        allowed_extensions: req.body.allowed_extensions,
        cohort_id: req.body.cohort_id || null,
        status: req.body.status
      };

      const assignmentId = await Assignment.create(assignmentData);

      res.json({
        success: true,
        message: 'Assignment created successfully',
        data: { assignmentId }
      });
    } catch (error) {
      console.error('Create assignment error:', error);
      res.status(500).json({
        success: false,
        message: 'Error creating assignment',
        error: error.message
      });
    }
  },

  // Update assignment (instructor/admin only)
  updateAssignment: async (req, res) => {
    try {
      const assignmentId = req.params.assignmentId;

      // Only the course's instructor (or an admin) may change its assignments
      if (!(await canManageAssignment(assignmentId, req.user))) {
        return res.status(403).json({
          success: false,
          message: 'You do not have permission to manage this assignment'
        });
      }

      const updateData = definedFields({
        title: req.body.title,
        description: req.body.description,
        instructions: req.body.instructions,
        max_points: req.body.max_points || req.body.maxPoints,
        due_date: req.body.due_date || req.body.dueDate,
        submission_type: req.body.submission_type || req.body.submissionType,
        max_file_size: req.body.max_file_size || req.body.maxFileSize,
        allowed_extensions: req.body.allowed_extensions,
        status: req.body.status
      }, [
        'title', 'description', 'instructions', 'max_points', 'due_date',
        'submission_type', 'max_file_size', 'allowed_extensions', 'status'
      ]);

      if (Object.keys(updateData).length === 0) {
        return res.status(400).json({
          success: false,
          message: 'No valid fields to update'
        });
      }

      await Assignment.update(assignmentId, updateData);

      res.json({
        success: true,
        message: 'Assignment updated successfully'
      });
    } catch (error) {
      console.error('Update assignment error:', error);
      res.status(500).json({
        success: false,
        message: 'Error updating assignment',
        error: error.message
      });
    }
  },

  // Delete assignment (instructor/admin only)
  deleteAssignment: async (req, res) => {
    try {
      const assignmentId = req.params.assignmentId;

      // Only the course's instructor (or an admin) may delete its assignments
      if (!(await canManageAssignment(assignmentId, req.user))) {
        return res.status(403).json({
          success: false,
          message: 'You do not have permission to manage this assignment'
        });
      }

      await Assignment.delete(assignmentId);

      res.json({
        success: true,
        message: 'Assignment deleted successfully'
      });
    } catch (error) {
      console.error('Delete assignment error:', error);
      res.status(500).json({
        success: false,
        message: 'Error deleting assignment',
        error: error.message
      });
    }
  },

  // Publish assignment (instructor/admin only)
  publishAssignment: async (req, res) => {
    try {
      const assignmentId = req.params.assignmentId;

      // Only the course's instructor (or an admin) may publish its assignments
      if (!(await canManageAssignment(assignmentId, req.user))) {
        return res.status(403).json({
          success: false,
          message: 'You do not have permission to manage this assignment'
        });
      }

      await Assignment.publish(assignmentId);

      res.json({
        success: true,
        message: 'Assignment published successfully'
      });
    } catch (error) {
      console.error('Publish assignment error:', error);
      res.status(500).json({
        success: false,
        message: 'Error publishing assignment',
        error: error.message
      });
    }
  },

  // Unpublish assignment (instructor/admin only)
  unpublishAssignment: async (req, res) => {
    try {
      const assignmentId = req.params.assignmentId;

      // Only the course's instructor (or an admin) may unpublish its assignments
      if (!(await canManageAssignment(assignmentId, req.user))) {
        return res.status(403).json({
          success: false,
          message: 'You do not have permission to manage this assignment'
        });
      }

      await Assignment.update(assignmentId, { status: 'draft' });

      res.json({
        success: true,
        message: 'Assignment unpublished successfully'
      });
    } catch (error) {
      console.error('Unpublish assignment error:', error);
      res.status(500).json({
        success: false,
        message: 'Error unpublishing assignment',
        error: error.message
      });
    }
  },

  // Get submissions for an assignment (instructor/admin only)
  getSubmissions: async (req, res) => {
    try {
      const assignmentId = req.params.assignmentId;
      const page = parseInt(req.query.page) || 1;
      const limit = parseInt(req.query.limit) || 20;
      const status = req.query.status || '';

      // Only the course's instructor (or an admin) may see its submissions
      if (!(await canManageAssignment(assignmentId, req.user))) {
        return res.status(403).json({
          success: false,
          message: 'You do not have permission to manage this assignment'
        });
      }

      const filters = { assignment_id: assignmentId };
      if (status) filters.status = status;

      const submissionsData = await Submission.findAll(filters, page, limit);

      res.json({
        success: true,
        data: {
          submissions: submissionsData.submissions,
          pagination: {
            current: page,
            pages: submissionsData.totalPages,
            total: submissionsData.total
          }
        }
      });
    } catch (error) {
      console.error('Get submissions error:', error);
      res.status(500).json({
        success: false,
        message: 'Error loading submissions',
        error: error.message
      });
    }
  },

  // Grade submission (instructor/admin only)
  gradeSubmission: async (req, res) => {
    try {
      const submissionId = req.params.submissionId;
      const gradeData = req.body;

      // Only the course's instructor (or an admin) may grade its submissions
      if (!(await canManageSubmission(submissionId, req.user))) {
        return res.status(403).json({
          success: false,
          message: 'You do not have permission to grade this submission'
        });
      }

      await Assignment.gradeSubmission(submissionId, gradeData, req.user.id);

      res.json({
        success: true,
        message: 'Submission graded successfully'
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

  // Download assignment files (instructor/admin only)
  downloadAssignmentFiles: async (req, res) => {
    try {
      const assignmentId = req.params.assignmentId;

      // Only the course's instructor (or an admin) may see its submission files
      if (!(await canManageAssignment(assignmentId, req.user))) {
        return res.status(403).json({
          success: false,
          message: 'You do not have permission to manage this assignment'
        });
      }

      const files = await Assignment.getFiles(assignmentId);

      res.json({
        success: true,
        data: files
      });
    } catch (error) {
      console.error('Download assignment files error:', error);
      res.status(500).json({
        success: false,
        message: 'Error downloading assignment files',
        error: error.message
      });
    }
  },

  // Download submission file
  downloadSubmissionFile: async (req, res) => {
    try {
      const submissionId = req.params.submissionId;

      // The submission's student, the course's instructor and admins may see it
      const canDownload = await Assignment.canViewSubmission(submissionId, req.user.id, req.user.role_name);

      if (!canDownload) {
        return res.status(403).json({
          success: false,
          message: 'You do not have permission to view this submission'
        });
      }

      const file = await Assignment.getSubmissionFile(submissionId);

      if (!file) {
        return res.status(404).json({
          success: false,
          message: 'File not found'
        });
      }

      res.json({
        success: true,
        data: file
      });
    } catch (error) {
      console.error('Download submission file error:', error);
      res.status(500).json({
        success: false,
        message: 'Error downloading submission file',
        error: error.message
      });
    }
  },

  // Get assignment analytics (instructor/admin only)
  getAssignmentAnalytics: async (req, res) => {
    try {
      const assignmentId = req.params.assignmentId;

      // Only the course's instructor (or an admin) may see its analytics
      if (!(await canManageAssignment(assignmentId, req.user))) {
        return res.status(403).json({
          success: false,
          message: 'You do not have permission to manage this assignment'
        });
      }

      const analytics = await Assignment.getAnalytics(assignmentId);

      res.json({
        success: true,
        data: analytics
      });
    } catch (error) {
      console.error('Get assignment analytics error:', error);
      res.status(500).json({
        success: false,
        message: 'Error loading assignment analytics',
        error: error.message
      });
    }
  },

  // Get assignment statistics (instructor/admin only)
  getAssignmentStatistics: async (req, res) => {
    try {
      const assignmentId = req.params.assignmentId;

      // Only the course's instructor (or an admin) may see its statistics
      if (!(await canManageAssignment(assignmentId, req.user))) {
        return res.status(403).json({
          success: false,
          message: 'You do not have permission to manage this assignment'
        });
      }

      const statistics = await Assignment.getStatistics(assignmentId);

      res.json({
        success: true,
        data: statistics
      });
    } catch (error) {
      console.error('Get assignment statistics error:', error);
      res.status(500).json({
        success: false,
        message: 'Error loading assignment statistics',
        error: error.message
      });
    }
  }
};

module.exports = assignmentController;
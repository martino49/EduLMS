const express = require('express');
const router = express.Router();
const submissionController = require('../controllers/academic/submissionController');
const { isAuthenticated, hasAnyRole } = require('../middleware/auth');

// Apply authentication middleware to all routes
router.use(isAuthenticated);

// Student submission routes. Multipart requests get multer (size per
// assignment); JSON requests fall through to the text path.
router.post('/:assignmentId/submit', (req, res, next) => {
    const contentType = req.headers['content-type'] || '';
    if (!contentType.includes('multipart/form-data')) {
      return next();
    }
    const upload = require('../middleware/upload');
    const db = require('../../config/database');
    db.query('SELECT max_file_size FROM assignments WHERE id = ?', [req.params.assignmentId])
      .then((rows) => {
        upload.uploadSubmission(rows[0] ? rows[0].max_file_size : undefined)(req, res, (err) => {
          if (err) {
            return res.status(400).json({ success: false, message: err.message });
          }
          next();
        });
      })
      .catch(next);
  }, submissionController.submitAssignment);
// Student's own submissions (registered before /:submissionId to avoid shadowing)
router.get('/my-submissions', submissionController.getMySubmissions);

router.get('/:submissionId', submissionController.getStudentSubmission);
router.put('/:submissionId', submissionController.updateSubmission);
router.delete('/:submissionId', submissionController.deleteSubmission);
router.get('/history/:assignmentId/:studentId?', submissionController.getSubmissionHistory);

// File download routes
router.get('/:submissionId/download/:fileId', submissionController.downloadSubmissionFile);

// Instructor-only routes
router.get('/assignment/:assignmentId', 
  hasAnyRole(['admin', 'instructor']), 
  submissionController.getAssignmentSubmissions
);

router.post('/:submissionId/grade', 
  hasAnyRole(['admin', 'instructor']), 
  submissionController.gradeSubmission
);

router.get('/course/:courseId', 
  hasAnyRole(['admin', 'instructor']), 
  submissionController.getCourseSubmissions
);


module.exports = router;
const express = require('express');
const router = express.Router();
const enrollmentController = require('../controllers/academic/enrollmentController');
const { isAuthenticated, hasAnyRole } = require('../middleware/auth');

// Apply authentication middleware to all routes
router.use(isAuthenticated);

// Student enrollment management
router.put('/:enrollmentId/drop', enrollmentController.dropEnrollment);
router.put('/:enrollmentId/status', enrollmentController.updateEnrollmentStatus);

// Instructor enrollment management
router.get('/course/:courseId', 
  hasAnyRole(['admin', 'instructor']), 
  enrollmentController.getCourseEnrollments
);

// Enrollment statistics
router.get('/stats', enrollmentController.getEnrollmentStats);

module.exports = router;
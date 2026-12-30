const express = require('express');
const router = express.Router();
const upload = require('../middleware/upload');

// Safe middleware imports
let isAdmin, isAuthenticated;
try {
    const authMiddleware = require('../middleware/auth');
    isAdmin = authMiddleware.isAdmin || ((req, res, next) => next());
    isAuthenticated = authMiddleware.isAuthenticated || ((req, res, next) => next());
} catch (error) {
    console.error('Error loading auth middleware:', error.message);
    isAdmin = (req, res, next) => next();
    isAuthenticated = (req, res, next) => next();
}

// Safe admin controller import
let adminController;
try {
    adminController = require('../controllers/users/adminController');
    console.log('Admin controller loaded successfully');
} catch (error) {
    console.error('Error loading admin controller:', error.message);
    adminController = {};
}

// Safe admin middleware import
let setAdminLayoutData;
try {
    const adminMiddleware = require('../middleware/adminMiddleware');
    setAdminLayoutData = adminMiddleware.setAdminLayoutData || ((req, res, next) => next());
} catch (error) {
    console.error('Error loading admin middleware:', error.message);
    setAdminLayoutData = (req, res, next) => {
        // Basic fallback middleware
        res.locals.pageTitle = res.locals.pageTitle || 'Admin Dashboard';
        res.locals.currentUser = req.user;
        res.locals.messages = {
            success: req.flash('success') || [],
            error: req.flash('error') || [],
            warning: req.flash('warning') || [],
            info: req.flash('info') || []
        };
        next();
    };
}

// Helper function to safely handle route callbacks
const safeHandler = (handler, routeName) => {
    return (req, res, next) => {
        try {
            if (typeof handler !== 'function') {
                console.error(`Handler for ${routeName} is not a function`);
                req.flash('error', 'This feature is not available yet.');
                return res.redirect('/admin/dashboard');
            }
            return handler(req, res, next);
        } catch (error) {
            console.error(`Route handler error for ${routeName}:`, error);
            req.flash('error', 'Something went wrong. Please try again.');
            res.redirect('/admin/dashboard');
        }
    };
};

// Apply middleware to all admin routes
router.use(isAuthenticated);
router.use(isAdmin);
router.use(setAdminLayoutData);

// ==================== DASHBOARD ROUTES ====================

// Dashboard
router.get('/dashboard', (req, res) => {
    res.locals.pageTitle = 'Admin Dashboard';
    safeHandler(adminController.dashboard, 'dashboard')(req, res);
});

// Profile
router.get('/profile', (req, res) => {
    res.locals.pageTitle = 'My Profile';
    safeHandler(adminController.viewProfile, 'viewProfile')(req, res);
});

// Settings (Redirect to System Settings)
router.get('/settings', (req, res) => {
    res.redirect('/admin/system/settings');
});

// ==================== USER MANAGEMENT ROUTES ====================

// User Management
router.get('/users', (req, res) => {
    res.locals.pageTitle = 'User Management';
    safeHandler(adminController.listUsers, 'listUsers')(req, res);
});

// Legacy per-role user lists — consolidated into /admin/users with a role filter
router.get('/users/students', (req, res) => res.redirect('/admin/users?role=student'));
router.get('/users/instructors', (req, res) => res.redirect('/admin/users?role=instructor'));
router.get('/users/finance-officers', (req, res) => res.redirect('/admin/users?role=finance'));

router.get('/users/create', (req, res) => {
    res.locals.pageTitle = 'Create New User';
    safeHandler(adminController.showCreateUser, 'showCreateUser')(req, res);
});

router.post('/users/create', (req, res) => {
    safeHandler(adminController.createUser, 'createUser')(req, res);
});

// Bulk user import (CSV) — must be registered before /users/:id
router.get('/users/import', (req, res) => {
    res.locals.pageTitle = 'Bulk User Import';
    safeHandler(adminController.showImportUsers, 'showImportUsers')(req, res);
});
router.post('/users/import', upload.handleUploadErrors(upload.uploadDisk({ folder: 'documents', field: 'import_file', maxSize: 2 * 1024 * 1024, extensions: ['.csv'] }).single('import_file')), (req, res) => {
    safeHandler(adminController.importUsers, 'importUsers')(req, res);
});

router.get('/users/:id', (req, res) => {
    res.locals.pageTitle = 'User Details';
    safeHandler(adminController.showUser, 'showUser')(req, res);
});

router.get('/users/:id/edit', (req, res) => {
    res.locals.pageTitle = 'Edit User';
    safeHandler(adminController.editUserForm, 'editUserForm')(req, res);
});

router.post('/users/:id/edit', (req, res) => {
    safeHandler(adminController.updateUser, 'updateUser')(req, res);
});

router.post('/users/:id/delete', (req, res) => {
    safeHandler(adminController.deleteUser, 'deleteUser')(req, res);
});

// ==================== COURSE MANAGEMENT ROUTES ====================

// Course Management
router.get('/courses', (req, res) => {
    res.locals.pageTitle = 'Course Management';
    safeHandler(adminController.listCourses, 'listCourses')(req, res);
});

// Show create course form
router.get('/courses/create', (req, res) => {
    res.locals.pageTitle = 'Create New Course';
    safeHandler(adminController.showCreateCourse, 'showCreateCourse')(req, res);
});

// View single course details
router.get('/courses/:id', (req, res) => {
    res.locals.pageTitle = 'Course Details';
    safeHandler(adminController.viewCourse, 'viewCourse')(req, res);
});

// Create new course (optional course image upload)
router.post('/courses/create', upload.handleUploadErrors(upload.uploadDisk({ folder: 'courses', field: 'course_image', maxSize: 5 * 1024 * 1024, extensions: ['.png', '.jpg', '.jpeg'] }).single('course_image')), (req, res) => {
    safeHandler(adminController.createCourse, 'createCourse')(req, res);
});

// Show edit course form
router.get('/courses/:id/edit', (req, res) => {
    res.locals.pageTitle = 'Edit Course';
    safeHandler(adminController.editCourseForm, 'editCourseForm')(req, res);
});

// Update course (optional course image upload)
router.post('/courses/:id/edit', upload.handleUploadErrors(upload.uploadDisk({ folder: 'courses', field: 'course_image', maxSize: 5 * 1024 * 1024, extensions: ['.png', '.jpg', '.jpeg'] }).single('course_image')), (req, res) => {
    safeHandler(adminController.updateCourse, 'updateCourse')(req, res);
});

// Delete course
router.post('/courses/:id/delete', (req, res) => {
    safeHandler(adminController.deleteCourse, 'deleteCourse')(req, res);
});

// Activate/deactivate course
router.post('/courses/:id/status', (req, res) => {
    safeHandler(adminController.toggleCourseStatus, 'toggleCourseStatus')(req, res);
});

// Course management (enrollments, etc.)
router.get('/courses/:id/manage', (req, res) => {
    res.locals.pageTitle = 'Course Management';
    safeHandler(adminController.manageCourse, 'manageCourse')(req, res);
});

// ==================== ACADEMIC MANAGEMENT ROUTES ====================

// Enrollment management
router.get('/enrollments', (req, res) => {
    res.locals.pageTitle = 'Enrollment Management';
    safeHandler(adminController.listEnrollments, 'listEnrollments')(req, res);
});

// Assignment management
router.get('/assignments', (req, res) => {
    res.locals.pageTitle = 'Assignment Management';
    safeHandler(adminController.listAssignments, 'listAssignments')(req, res);
});

// Grade management
router.get('/grades', (req, res) => {
    res.locals.pageTitle = 'Assignment Grades';
    safeHandler(adminController.listGrades, 'listGrades')(req, res);
});

// Submission management
router.get('/submissions', (req, res) => {
    res.locals.pageTitle = 'Submission Management';
    safeHandler(adminController.listSubmissions, 'listSubmissions')(req, res);
});

// ==================== FINANCE MANAGEMENT ROUTES ====================

// Finance Overview
router.get('/finance/overview', (req, res) => {
    res.locals.pageTitle = 'Finance Overview';
    safeHandler(adminController.financeOverview, 'financeOverview')(req, res);
});

// Payment Management
router.get('/finance/payments', (req, res) => {
    res.locals.pageTitle = 'Payment Management';
    safeHandler(adminController.listPayments, 'listPayments')(req, res);
});

// Fee Structure Management
router.get('/finance/fee-structure', (req, res) => {
    res.locals.pageTitle = 'Fee Structure Management';
    safeHandler(adminController.listFeeStructures, 'listFeeStructures')(req, res);
});

router.post('/finance/fee-structure/create', (req, res) => {
    res.locals.pageTitle = 'Fee Structure Management';
    safeHandler(adminController.createFeeStructure, 'createFeeStructure')(req, res);
});

router.post('/finance/fee-structure/edit/:id', (req, res) => {
    res.locals.pageTitle = 'Fee Structure Management';
    safeHandler(adminController.updateFeeStructure, 'updateFeeStructure')(req, res);
});

router.post('/finance/fee-structure/delete/:id', (req, res) => {
    res.locals.pageTitle = 'Fee Structure Management';
    safeHandler(adminController.deleteFeeStructure, 'deleteFeeStructure')(req, res);
});

// Timetable Management
const timetableController = require('../controllers/academic/timetableController');

router.get('/timetable', (req, res, next) => {
    res.locals.pageTitle = 'Class Timetable';
    next();
}, timetableController.adminTimetable);
router.post('/timetable/create', timetableController.adminCreateEntry);
router.post('/timetable/delete/:id', timetableController.adminDeleteEntry);

// Cohorts & Groups (course sections / intake periods)
const cohortController = require('../controllers/academic/cohortController');

router.get('/cohorts', (req, res, next) => {
    res.locals.pageTitle = 'Cohorts & Groups';
    next();
}, cohortController.adminCohorts);
router.post('/cohorts/create', cohortController.createCohort);
router.post('/cohorts/:id/edit', cohortController.updateCohort);
router.post('/cohorts/:id/delete', cohortController.deleteCohort);
router.post('/cohorts/:id/extend', cohortController.extendCohort);
router.post('/cohorts/:id/students', cohortController.addCohortStudent);
router.post('/cohorts/:id/students/:enrollmentId/remove', cohortController.removeCohortStudent);

// Departments (course catalogue departments — skills-school structure)
const departmentController = require('../controllers/academic/departmentController');

router.get('/departments', (req, res, next) => {
    res.locals.pageTitle = 'Departments';
    next();
}, departmentController.adminDepartments);
router.post('/departments/create', departmentController.createDepartment);
router.post('/departments/:id/edit', departmentController.updateDepartment);
router.post('/departments/:id/delete', departmentController.deleteDepartment);

// Programs (course tracks bundled under departments; enrol-able as a whole)
const programController = require('../controllers/academic/programController');

router.get('/programs', (req, res, next) => {
    res.locals.pageTitle = 'Programs & Tracks';
    next();
}, programController.adminPrograms);
router.post('/programs/create', programController.createProgram);
router.post('/programs/:id/edit', programController.updateProgram);
router.post('/programs/:id/delete', programController.deleteProgram);

// Certificate approvals (instructor-issued, admin sign-off)
router.get('/certificates', (req, res) => {
    res.locals.pageTitle = 'Certificates';
    safeHandler(adminController.listCertificates, 'listCertificates')(req, res);
});
router.post('/certificates/:id/approve', (req, res) => {
    safeHandler(adminController.approveCertificate, 'approveCertificate')(req, res);
});
router.post('/certificates/:id/decline', (req, res) => {
    safeHandler(adminController.declineCertificate, 'declineCertificate')(req, res);
});

// Announcements center (school-wide / audience-targeted)
router.get('/announcements', (req, res) => {
    res.locals.pageTitle = 'Announcements';
    safeHandler(adminController.listAnnouncements, 'listAnnouncements')(req, res);
});
router.post('/announcements/create', (req, res) => {
    safeHandler(adminController.createAnnouncement, 'createAnnouncement')(req, res);
});
router.post('/announcements/:id/toggle', (req, res) => {
    safeHandler(adminController.toggleAnnouncement, 'toggleAnnouncement')(req, res);
});
router.post('/announcements/:id/delete', (req, res) => {
    safeHandler(adminController.deleteAnnouncement, 'deleteAnnouncement')(req, res);
});

// CSV export center
router.get('/export', (req, res) => {
    res.locals.pageTitle = 'Export Center';
    safeHandler(adminController.exportHub, 'exportHub')(req, res);
});
router.get('/export/students.csv', (req, res) => {
    safeHandler(adminController.exportStudents, 'exportStudents')(req, res);
});
router.get('/export/courses.csv', (req, res) => {
    safeHandler(adminController.exportCourses, 'exportCourses')(req, res);
});
router.get('/export/enrollments.csv', (req, res) => {
    safeHandler(adminController.exportEnrollments, 'exportEnrollments')(req, res);
});
router.get('/export/payments.csv', (req, res) => {
    safeHandler(adminController.exportPayments, 'exportPayments')(req, res);
});

// Scholarships & waivers
router.get('/waivers', (req, res) => {
    res.locals.pageTitle = 'Scholarships & Waivers';
    safeHandler(adminController.listWaivers, 'listWaivers')(req, res);
});
router.post('/waivers/create', (req, res) => {
    safeHandler(adminController.createWaiver, 'createWaiver')(req, res);
});
router.post('/waivers/:id/revoke', (req, res) => {
    safeHandler(adminController.revokeWaiver, 'revokeWaiver')(req, res);
});
router.post('/waivers/:id/delete', (req, res) => {
    safeHandler(adminController.deleteWaiver, 'deleteWaiver')(req, res);
});

// Revenue Reports
router.get('/finance/revenue-reports', (req, res) => {
    res.locals.pageTitle = 'Revenue Reports';
    safeHandler(adminController.revenueReports, 'revenueReports')(req, res);
});

// ==================== SYSTEM MANAGEMENT ROUTES ====================

// System Settings
router.get('/system/settings', (req, res) => {
    res.locals.pageTitle = 'System Settings';
    safeHandler(adminController.systemSettings, 'systemSettings')(req, res);
});

router.post('/system/settings', (req, res) => {
    safeHandler(adminController.updateSystemSettings, 'updateSystemSettings')(req, res);
});

// Notification Center (canonical home is /notifications/ — legacy path redirects)
router.get('/system/notifications', (req, res) => res.redirect('/notifications/'));

// System Health
router.get('/system/system-health', (req, res) => {
    res.locals.pageTitle = 'System Health';
    safeHandler(adminController.systemHealth, 'systemHealth')(req, res);
});

// Audit Logs
router.get('/system/audit-logs', (req, res) => {
    res.locals.pageTitle = 'System Audit Logs';
    safeHandler(adminController.listAuditLogs, 'listAuditLogs')(req, res);
});

// Backup & Restore
router.get('/system/backup', (req, res) => {
    res.locals.pageTitle = 'Backup & Restore';
    safeHandler(adminController.backupManagement, 'backupManagement')(req, res);
});

// ==================== REPORTS ROUTES ====================

// Reports hub (the Report Center page links into each category)
router.get('/reports', (req, res) => res.redirect('/admin/reports/generate'));

// Generate Reports
router.get('/reports/generate', (req, res) => {
    res.locals.pageTitle = 'Generate Reports';
    safeHandler(adminController.generateReports, 'generateReports')(req, res);
});

// Student Reports
router.get('/reports/student-reports', (req, res) => {
    res.locals.pageTitle = 'Student Reports';
    safeHandler(adminController.studentReports, 'studentReports')(req, res);
});

// Financial Reports
router.get('/reports/financial-reports', (req, res) => {
    res.locals.pageTitle = 'Financial Reports';
    safeHandler(adminController.financialReports, 'financialReports')(req, res);
});

// Academic Reports
router.get('/reports/academic-reports', (req, res) => {
    res.locals.pageTitle = 'Academic Reports';
    safeHandler(adminController.academicReports, 'academicReports')(req, res);
});

// ==================== LEGACY ACADEMIC URLS ====================

// These features now have real pages; old /admin/academic/* links redirect
router.get('/academic/assignments', (req, res) => res.redirect('/admin/assignments'));

router.get('/academic/enrollments', (req, res) => res.redirect('/admin/enrollments'));

router.get('/academic/submissions', (req, res) => res.redirect('/admin/submissions'));

router.get('/academic/grades-overview', (req, res) => res.redirect('/admin/grades'));

// Grade editing from the admin grades page
router.post('/academic/grades/update/:gradeId', adminController.updateGrade);

// User password reset
router.get('/users/:id/change-password', (req, res, next) => {
    res.locals.pageTitle = 'Reset Password';
    next();
}, adminController.showChangePassword);
router.post('/users/:id/change-password', adminController.changePassword);

// User active/inactive toggle (JSON, used by admin-scripts)
router.post('/users/:id/status', adminController.toggleUserStatus);

// Lightweight system health probe (JSON)
router.get('/system/health-check', adminController.healthCheck);

// Redirect root to dashboard
router.get('/', (req, res) => {
    res.redirect('/admin/dashboard');
});

module.exports = router; 
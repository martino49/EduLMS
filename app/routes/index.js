const express = require('express');
const router = express.Router();
const { isAuthenticated, isNotAuthenticated } = require('../middleware/auth');
const Course = require('../models/Course');
const db = require('../../config/database');

// Home route
router.get('/', (req, res) => {
  if (req.isAuthenticated()) {
    // Redirect to appropriate dashboard based on role
    switch (req.user.role_name) {
      case 'admin':
        return res.redirect('/admin/dashboard');
      case 'instructor':
        return res.redirect('/instructor/dashboard');
      case 'student':
        return res.redirect('/student/dashboard');
      case 'finance_officer':
        return res.redirect('/finance/dashboard');
      default:
        return res.redirect('/auth/login');
    }
  }
  res.render('index', {
    title: 'Welcome to EduLMS',
    layout: 'layouts/layout'
  });
});

// About page
router.get('/about', (req, res) => {
  res.render('about', {
    title: 'About Us - EduLMS',
    layout: 'layouts/layout'
  });
});

// Contact page
router.get('/contact', (req, res) => {
  res.render('contact', {
    title: 'Contact Us - EduLMS',
    layout: 'layouts/layout'
  });
});

// Features page
router.get('/features', (req, res) => {
  res.render('features', {
    title: 'Features - EduLMS',
    layout: 'layouts/layout'
  });
});

// Privacy policy
router.get('/privacy', (req, res) => {
  res.render('privacy', {
    title: 'Privacy Policy - EduLMS',
    layout: 'layouts/layout'
  });
});

// Terms of service
router.get('/terms', (req, res) => {
  res.render('terms', {
    title: 'Terms of Service - EduLMS',
    layout: 'layouts/layout'
  });
});

// Help Center
router.get('/help', (req, res) => {
  res.render('help', {
    title: 'Help Center - EduLMS',
    layout: 'layouts/layout'
  });
});

// Academic Programs
router.get('/programs', (req, res) => {
  res.render('programs', {
    title: 'Academic Programs - EduLMS',
    layout: 'layouts/layout'
  });
});

// Library
router.get('/library', (req, res) => {
  res.render('library', {
    title: 'Library - EduLMS',
    layout: 'layouts/layout'
  });
});

// Academic Calendar
router.get('/calendar', async (req, res) => {
  try {
    const deadlines = await db.query(`
      SELECT a.id, a.title, a.due_date, c.title as course_title, c.course_code
      FROM assignments a
      JOIN courses c ON a.course_id = c.id
      WHERE a.due_date IS NOT NULL AND a.status = 'published'
      ORDER BY a.due_date ASC
      LIMIT 30
    `);
    const courseDates = await db.query(`
      SELECT title, course_code, start_date, end_date
      FROM courses
      WHERE status = 'active' AND (start_date IS NOT NULL OR end_date IS NOT NULL)
      ORDER BY title
    `);
    res.render('calendar', {
      title: 'Academic Calendar - EduLMS',
      layout: 'layouts/layout',
      deadlines: deadlines || [],
      courseDates: courseDates || []
    });
  } catch (error) {
    console.error('Calendar error:', error);
    res.render('calendar', {
      title: 'Academic Calendar - EduLMS',
      layout: 'layouts/layout',
      deadlines: [],
      courseDates: []
    });
  }
});

// Public Course Catalog
router.get('/courses', async (req, res) => {
  const searchQuery = String(req.query.q || '').trim();
  try {
    const coursesData = await Course.getPublicCourses(1, 100);
    res.render('courses_public', {
      title: 'Browse Courses - EduLMS',
      layout: 'layouts/layout',
      courses: (coursesData && coursesData.courses) || [],
      totalCourses: (coursesData && coursesData.total) || 0,
      searchQuery: searchQuery
    });
  } catch (error) {
    console.error('Public courses error:', error);
    res.render('courses_public', {
      title: 'Browse Courses - EduLMS',
      layout: 'layouts/layout',
      courses: [],
      totalCourses: 0,
      searchQuery: searchQuery
    });
  }
});

// System status
router.get('/status', (req, res) => {
  res.json({
    status: 'operational',
    timestamp: new Date().toISOString(),
    version: '1.0.0'
  });
});

// Dashboard redirect
router.get('/dashboard', isAuthenticated, (req, res) => {
  switch (req.user.role_name) {
    case 'admin':
      res.redirect('/admin/dashboard');
      break;
    case 'instructor':
      res.redirect('/instructor/dashboard');
      break;
    case 'student':
      res.redirect('/student/dashboard');
      break;
    case 'finance_officer':
      res.redirect('/finance/dashboard');
      break;
    default:
      res.redirect('/auth/login');
  }
});

// Profile redirect
router.get('/profile', isAuthenticated, (req, res) => {
  switch (req.user.role_name) {
    case 'admin':
      res.redirect('/admin/profile');
      break;
    case 'instructor':
      res.redirect('/instructor/profile');
      break;
    case 'student':
      res.redirect('/student/profile');
      break;
    default:
      res.redirect('/dashboard');
  }
});

// Settings redirect
router.get('/settings', isAuthenticated, (req, res) => {
  switch (req.user.role_name) {
    case 'admin':
      res.redirect('/admin/settings');
      break;
    case 'instructor':
      res.redirect('/instructor/profile/edit'); // Use profile edit as settings for now if settings doesn't exist
      break;
    case 'student':
      res.redirect('/student/profile/edit');
      break;
    default:
      res.redirect('/dashboard');
  }
});

module.exports = router;
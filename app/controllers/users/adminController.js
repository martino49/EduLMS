// app/controllers/users/adminController.js - UPDATED WITH ALL MISSING METHODS
const { pool } = require('../../../config/database');
const bcrypt = require('bcryptjs');
const fs = require('fs');
const idGeneratorService = require('../../services/idGeneratorService');

const csvCell = (v) => {
  if (v === null || v === undefined) return '';
  const s = String(v);
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
const sendCsv = (res, filename, header, rows) => {
  const lines = [header.map(csvCell).join(',')];
  (rows || []).forEach(r => lines.push(r.map(csvCell).join(',')));
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(lines.join('\r\n'));
};

// Letter grade + grade points from a percentage (aligned with the grading model)
const letterFor = (points, max) => {
  const pct = max > 0 ? (points / max) * 100 : 0;
  if (pct >= 90) return 'A';
  if (pct >= 85) return 'A-';
  if (pct >= 80) return 'B+';
  if (pct >= 75) return 'B';
  if (pct >= 70) return 'B-';
  if (pct >= 65) return 'C+';
  if (pct >= 60) return 'C';
  if (pct >= 55) return 'D';
  return 'F';
};

const gradePointsFor = (points, max) => {
  const pct = max > 0 ? (points / max) * 100 : 0;
  if (pct >= 90) return 4.0;
  if (pct >= 85) return 3.7;
  if (pct >= 80) return 3.3;
  if (pct >= 75) return 3.0;
  if (pct >= 70) return 2.7;
  if (pct >= 65) return 2.3;
  if (pct >= 60) return 2.0;
  if (pct >= 55) return 1.7;
  if (pct >= 50) return 1.3;
  if (pct >= 45) return 1.0;
  return 0.0;
};

// Simple utility functions
const Generators = {
  generateStudentId: () => `STU${new Date().getFullYear()}${Math.floor(1000 + Math.random() * 9000)}`,
  generateInstructorId: () => `INS${new Date().getFullYear()}${Math.floor(100 + Math.random() * 900)}`,
  // Cryptographically random temporary password (was the hardcoded 'Welcome123!'
  // shared by every admin-created user — a standing credential leak). Meets the
  // app's own policy: 12 chars with upper, lower, digit and special.
  generatePassword: () => {
    const crypto = require('crypto');
    const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
    const lower = 'abcdefghijkmnopqrstuvwxyz';
    const digits = '23456789';
    const specials = '@$!%*?&';
    const all = upper + lower + digits + specials;
    const pick = (s) => s[crypto.randomInt(s.length)];
    const chars = [pick(upper), pick(lower), pick(digits), pick(specials)];
    for (let i = 0; i < 8; i++) chars.push(pick(all));
    for (let i = chars.length - 1; i > 0; i--) {
      const j = crypto.randomInt(i + 1);
      [chars[i], chars[j]] = [chars[j], chars[i]];
    }
    return chars.join('');
  },
  generateReportId: (prefix) => `${prefix}${Date.now().toString().slice(-8)}`
};

const Helpers = {
  generatePagination: (currentPage, totalPages, baseUrl) => ({
    current: parseInt(currentPage),
    total: totalPages,
    pages: Array.from({ length: totalPages }, (_, i) => ({
      number: i + 1,
      isCurrent: (i + 1) === parseInt(currentPage),
      url: `${baseUrl}?page=${i + 1}`
    })),
    baseUrl
  }),
  formatDate: (date) => date ? new Date(date).toLocaleDateString() : '',
  formatCurrency: (amount) => new Intl.NumberFormat('en-KE', { style: 'currency', currency: 'KES' }).format(amount || 0),

  // Generate user initials
  generateInitials: (user) => {
    if (!user) return 'U';
    if (user.name) {
      const names = user.name.split(' ');
      if (names.length >= 2) {
        return (names[0].charAt(0) + names[1].charAt(0)).toUpperCase();
      }
      return names[0].charAt(0).toUpperCase();
    }
    if (user.email) return user.email.charAt(0).toUpperCase();
    return 'U';
  }
};

const ROLES = {
  ADMIN: 'admin',
  STUDENT: 'student',
  INSTRUCTOR: 'instructor',
  FINANCE: 'finance_officer'
};

// Map role_id to role names (ids follow scripts/seed.js)
const ROLE_MAP = {
  1: 'admin',
  2: 'student',
  3: 'instructor',
  4: 'finance_officer'
};

// Helper method to get user with initials (standalone function)
const getUserWithInitials = (user) => {
  if (!user) return { initials: 'U' };
  return {
    ...user,
    initials: Helpers.generateInitials(user),
    role: ROLE_MAP[user.role_id] || 'user'
  };
};

const AdminController = {
  // Admin Dashboard
  async dashboard(req, res) {
    try {
      console.log('Loading admin dashboard...');

      // Get basic stats using actual schema
      const [users] = await pool.execute('SELECT COUNT(*) as total FROM users');

      // Count students (users with student_id)
      const [students] = await pool.execute(`
        SELECT COUNT(*) as total FROM users 
        WHERE student_id IS NOT NULL AND student_id != ''
      `);

      // Count instructors (users with teacher_id)
      const [instructors] = await pool.execute(`
        SELECT COUNT(*) as total FROM users 
        WHERE teacher_id IS NOT NULL AND teacher_id != ''
      `);

      const [courses] = await pool.execute('SELECT COUNT(*) as total FROM courses');
      const [payments] = await pool.execute('SELECT COUNT(*) as total FROM payments WHERE status = "completed"');
      const [revenue] = await pool.execute('SELECT SUM(amount) as total FROM payments WHERE status = "completed"');

      const [funnelRows] = await pool.execute(`
        SELECT (SELECT COUNT(*) FROM courses) as courses,
               (SELECT COUNT(*) FROM enrollments) as enrollments,
               (SELECT COUNT(*) FROM enrollments WHERE status = 'active') as active_enrollments,
               (SELECT COUNT(*) FROM enrollments WHERE status = 'completed') as completed_enrollments
      `);
      const [monthlyRows] = await pool.execute(`
        SELECT DATE_FORMAT(payment_date, '%Y-%m') as ym, SUM(amount) as total, COUNT(*) as n
        FROM payments
        WHERE status = 'completed' AND payment_date IS NOT NULL
        GROUP BY ym
        ORDER BY ym DESC
        LIMIT 6
      `);

      // Real month-to-date numbers for the stat card sublines
      const [monthStats] = await pool.execute(`
        SELECT
          (SELECT COUNT(*) FROM users
            WHERE role_id = 2 AND created_at >= DATE_FORMAT(NOW(), '%Y-%m-01')) as new_students,
          (SELECT COUNT(*) FROM users
            WHERE teacher_id IS NOT NULL AND teacher_id != ''
              AND created_at >= DATE_FORMAT(NOW(), '%Y-%m-01')) as new_instructors,
          (SELECT COUNT(*) FROM courses
            WHERE created_at >= DATE_FORMAT(NOW(), '%Y-%m-01')) as new_courses,
          (SELECT COALESCE(SUM(amount), 0) FROM payments
            WHERE status = 'completed' AND payment_date >= DATE_FORMAT(NOW(), '%Y-%m-01')) as revenue_month
      `);
      const ms = monthStats[0] || {};

      // Real recent-activity feed for the dashboard card
      const [feedRows] = await pool.execute(`
        SELECT * FROM (
          (SELECT 'signup' as type, u.created_at as at,
                  CONCAT(u.name, ' joined as ', r.name) as txt
           FROM users u JOIN roles r ON u.role_id = r.id)
          UNION ALL
          (SELECT 'payment', p.created_at,
                  CONCAT(u.name, ' paid KES ', FORMAT(p.amount, 0))
           FROM payments p JOIN users u ON p.student_id = u.id
           WHERE p.status = 'completed')
          UNION ALL
          (SELECT 'enrollment', e.enrolled_at,
                  CONCAT(u.name, ' enrolled in ', c.title)
           FROM enrollments e
           JOIN users u ON e.student_id = u.id
           JOIN courses c ON e.course_id = c.id)
          UNION ALL
          (SELECT 'submission', s.submitted_at,
                  CONCAT(u.name, ' submitted ', a.title)
           FROM submissions s
           JOIN users u ON s.student_id = u.id
           JOIN assignments a ON s.assignment_id = a.id
           WHERE s.status <> 'draft')
        ) feed
        ORDER BY at DESC
        LIMIT 6
      `);

      // Safely get current user with initials
      const currentUser = getUserWithInitials(req.user || {});

      console.log('Dashboard stats loaded successfully');

      res.render('admin/dashboard', {
        title: 'Admin Dashboard - EduLMS',
        layout: 'layouts/admin-layout',
        currentUser: currentUser,
        currentPage: 'dashboard',
        stats: {
          totalUsers: users[0]?.total || 0,
          totalStudents: students[0]?.total || 0,
          totalInstructors: instructors[0]?.total || 0,
          totalCourses: courses[0]?.total || 0,
          totalPayments: payments[0]?.total || 0,
          totalRevenue: revenue[0]?.total || 0,
          newStudents: Number(ms.new_students || 0),
          newInstructors: Number(ms.new_instructors || 0),
          newCourses: Number(ms.new_courses || 0),
          revenueMonth: Number(ms.revenue_month || 0)
        },
        kpi: {
          funnel: funnelRows[0] || {},
          monthly: (monthlyRows || []).slice().reverse()
        },
        recentActivity: feedRows || []
      });
    } catch (error) {
      console.error('Admin dashboard error:', error);

      // Safe error handling
      const currentUser = getUserWithInitials(req.user || {});

      req.flash('error', 'Error loading dashboard data');
      res.render('admin/dashboard', {
        title: 'Admin Dashboard - EduLMS',
        layout: 'layouts/admin-layout',
        currentUser: currentUser,
        currentPage: 'dashboard',
        stats: {
          totalUsers: 0,
          totalStudents: 0,
          totalInstructors: 0,
          totalCourses: 0,
          totalPayments: 0,
          totalRevenue: 0
        }
      });
    }
  },

  // User Management — single page with server-side filters (role/search/status).
  // The old per-role list pages redirect here with ?role=…
  async listUsers(req, res) {
    try {
      const page = parseInt(req.query.page) || 1;
      const limit = 10;
      const offset = (page - 1) * limit;

      const roleIds = { student: 2, instructor: 3, finance: 4, admin: 1 };
      const where = [];
      const params = [];
      if (roleIds[req.query.role]) {
        where.push('u.role_id = ?');
        params.push(roleIds[req.query.role]);
      }
      if (req.query.status === 'active' || req.query.status === 'inactive') {
        where.push('u.is_active = ?');
        params.push(req.query.status === 'active' ? 1 : 0);
      }
      if (req.query.search) {
        where.push('(u.name LIKE ? OR u.email LIKE ? OR u.student_id LIKE ? OR u.teacher_id LIKE ?)');
        const like = `%${String(req.query.search).slice(0, 60)}%`;
        params.push(like, like, like, like);
      }
      const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : '';

      // FIX: Convert numbers to strings for MySQL2 parameter binding
      const [users] = await pool.execute(
        `SELECT u.* FROM users u ${whereSql} ORDER BY u.created_at DESC LIMIT ? OFFSET ?`,
        [...params, limit.toString(), offset.toString()]
      );

      const [countResult] = await pool.execute(`SELECT COUNT(*) as total FROM users u ${whereSql}`, params);
      const totalPages = Math.ceil(countResult[0]?.total / limit) || 1;

      // Add initials and role to each user
      const usersWithData = users.map(user => getUserWithInitials(user));

      const filterQuery = new URLSearchParams();
      ['role', 'status', 'search'].forEach(k => {
        if (req.query[k]) filterQuery.set(k, String(req.query[k]));
      });

      res.render('admin/users/list', {
        title: 'User Management - EduLMS',
        layout: 'layouts/admin-layout',
        currentUser: getUserWithInitials(req.user || {}),
        currentPage: 'users',
        users: usersWithData,
        pagination: Helpers.generatePagination(page, totalPages, '/admin/users'),
        filters: {
          role: req.query.role || '',
          status: req.query.status || '',
          search: req.query.search || ''
        },
        filterQuery: filterQuery.toString()
      });
    } catch (error) {
      console.error('List users error:', error);
      req.flash('error', 'Error loading users');
      res.redirect('/admin/dashboard');
    }
  },

  // Show Create User Form - ADDED MISSING METHOD
  async showCreateUser(req, res) {
    try {
      res.render('admin/users/create', {
        title: 'Create User - EduLMS',
        layout: 'layouts/admin-layout',
        currentUser: getUserWithInitials(req.user || {}),
        currentPage: 'users',
        roles: Object.values(ROLES),
        formData: {}
      });
    } catch (error) {
      console.error('Show create user error:', error);
      req.flash('error', 'Error loading create user form');
      res.redirect('/admin/users');
    }
  },

  // Show User Details - ADDED MISSING METHOD
  async showUser(req, res) {
    try {
      const userId = req.params.id;

      const [users] = await pool.execute('SELECT * FROM users WHERE id = ?', [userId]);

      if (users.length === 0) {
        req.flash('error', 'User not found');
        return res.redirect('/admin/users');
      }

      const user = users[0];
      const userWithData = getUserWithInitials(user);

      res.render('admin/users/view', {
        title: 'User Details - EduLMS',
        layout: 'layouts/admin-layout',
        currentUser: getUserWithInitials(req.user || {}),
        currentPage: 'users',
        viewUser: userWithData
      });
    } catch (error) {
      console.error('Show user error:', error);
      req.flash('error', 'Error loading user details');
      res.redirect('/admin/users');
    }
  },

  // Student Management - FIXED PARAMETER BINDING
  // Add New User
  async createUser(req, res) {
    try {
      const { name, email, role, phone, admissionNumber, department, qualifications } = req.body;

      // Validate required fields
      if (!name || !email || !role) {
        req.flash('error', 'Name, email, and role are required');
        return res.redirect('/admin/users/create');
      }

      // Normalize + format-check the email (same contract as the self-registration validator)
      const cleanEmail = String(email).trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        req.flash('error', 'A valid email address is required');
        return res.redirect('/admin/users/create');
      }

      // Generate temporary password
      const tempPassword = Generators.generatePassword();
      const hashedPassword = await bcrypt.hash(tempPassword, 12);

      // Determine role_id based on role. An unknown role must never become admin.
      let roleId = 2; // safe default: student
      let studentId = null;
      let teacherId = null;
      let employeeId = null;

      if (role === 'admin') {
        roleId = 1;
        employeeId = idGeneratorService.generateId('EMP', 6);
      } else if (role === 'student') {
        roleId = 2;
        // Admin may supply an admission number; otherwise generate one
        const adm = admissionNumber ? String(admissionNumber).trim().slice(0, 50) : '';
        studentId = adm || idGeneratorService.generateId('STU', 6);
      } else if (role === 'instructor') {
        roleId = 3;
        teacherId = idGeneratorService.generateId('INS', 6);
        employeeId = idGeneratorService.generateId('EMP', 6);
      } else if (role === 'finance_officer' || role === 'finance') {
        roleId = 4;
        employeeId = idGeneratorService.generateId('EMP', 6);
      }

      // Insert user with actual schema
      const [userResult] = await pool.execute(
        `INSERT INTO users (name, email, password, role_id, phone, student_id, teacher_id, employee_id, department, qualification, is_active) 
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          name, cleanEmail, hashedPassword, roleId, phone ? String(phone).trim() : null,
          studentId, teacherId, employeeId,
          department ? String(department).trim().slice(0, 100) : null,
          qualifications ? String(qualifications).trim().slice(0, 2000) : null,
          1
        ]
      );

      // Students created while a cohort window is open join it automatically
      if (roleId === 2) {
        const cohortService = require('../../services/cohortService');
        await cohortService.assignOpenCohort(userResult.insertId);
      }

      // Welcome email with a password-setup link (same token mechanism as
      // forgot-password, 1h expiry to match the template's promise); the
      // temporary password flashed to the admin stays as the in-person fallback
      try {
        const crypto = require('crypto');
        const SystemSetting = require('../../models/SystemSetting');
        const emailService = require('../../services/emailService');
        const welcomeToken = crypto.randomBytes(32).toString('hex');
        await SystemSetting.set(
          `password_reset:${welcomeToken}`,
          JSON.stringify({ userId: userResult.insertId, email: cleanEmail, expiresAt: Date.now() + 60 * 60 * 1000 })
        );
        await emailService.sendPasswordResetEmail({ name, email: cleanEmail }, welcomeToken);
        console.log(`Welcome password-setup link for ${cleanEmail}: ${process.env.APP_URL || 'http://localhost:3000'}/auth/reset-password?token=${welcomeToken}`);
      } catch (mailError) {
        console.error('Welcome email failed for created user:', mailError.message);
      }

      req.flash('success', `User created successfully! Temporary password: ${tempPassword}`);
      res.redirect('/admin/users');

    } catch (error) {
      console.error('Add user error:', error);

      if (error.code === 'ER_DUP_ENTRY') {
        req.flash('error', 'Email already exists');
      } else {
        req.flash('error', 'Error creating user: ' + error.message);
      }

      res.redirect('/admin/users/create');
    }
  },

  // View User Details
  async viewUser(req, res) {
    try {
      const userId = req.params.id;

      const [users] = await pool.execute('SELECT * FROM users WHERE id = ?', [userId]);

      if (users.length === 0) {
        req.flash('error', 'User not found');
        return res.redirect('/admin/users');
      }

      const user = users[0];
      const userWithData = getUserWithInitials(user);

      res.render('admin/users/view', {
        title: 'User Details - EduLMS',
        layout: 'layouts/admin-layout',
        currentUser: getUserWithInitials(req.user || {}),
        currentPage: 'users',
        viewUser: userWithData
      });

    } catch (error) {
      console.error('View user error:', error);
      req.flash('error', 'Error loading user details');
      res.redirect('/admin/users');
    }
  },

  // Edit User Form
  async editUserForm(req, res) {
    try {
      const userId = req.params.id;

      const [users] = await pool.execute('SELECT * FROM users WHERE id = ?', [userId]);

      if (users.length === 0) {
        req.flash('error', 'User not found');
        return res.redirect('/admin/users');
      }

      const user = users[0];
      const userWithData = getUserWithInitials(user);

      res.render('admin/users/edit', {
        title: 'Edit User - EduLMS',
        layout: 'layouts/admin-layout',
        currentUser: getUserWithInitials(req.user || {}),
        currentPage: 'users',
        editUser: userWithData,
        roles: Object.values(ROLES)
      });

    } catch (error) {
      console.error('Edit user form error:', error);
      req.flash('error', 'Error loading edit form');
      res.redirect('/admin/users');
    }
  },

  // Update User
  async updateUser(req, res) {
    const userId = req.params.id;
    try {
      const { name, email, phone, is_active } = req.body;

      // Validate required fields
      if (!name || !email) {
        req.flash('error', 'Name and email are required');
        return res.redirect(`/admin/users/edit/${userId}`);
      }

      await pool.execute(
        'UPDATE users SET name = ?, email = ?, phone = ?, is_active = ? WHERE id = ?',
        [name, email, phone, is_active ? 1 : 0, userId]
      );

      req.flash('success', 'User updated successfully');
      res.redirect('/admin/users');

    } catch (error) {
      console.error('Update user error:', error);

      if (error.code === 'ER_DUP_ENTRY') {
        req.flash('error', 'Email already exists');
      } else {
        req.flash('error', 'Error updating user: ' + error.message);
      }

      res.redirect(`/admin/users/edit/${userId}`);
    }
  },

  // Delete User
  async deleteUser(req, res) {
    try {
      const userId = req.params.id;

      if (Number(userId) === Number(req.user.id)) {
        req.flash('error', 'You cannot delete your own account');
        return res.redirect('/admin/users');
      }

      // Check if user exists first
      const [users] = await pool.execute(
        'SELECT u.id, r.name as role_name FROM users u JOIN roles r ON u.role_id = r.id WHERE u.id = ?',
        [userId]
      );

      if (users.length === 0) {
        req.flash('error', 'User not found');
        return res.redirect('/admin/users');
      }

      if (users[0].role_name === 'admin') {
        const [adminCount] = await pool.execute(
          "SELECT COUNT(*) as n FROM users u JOIN roles r ON u.role_id = r.id WHERE r.name = 'admin' AND u.is_active = 1"
        );
        if (Number(adminCount[0].n) <= 1) {
          req.flash('error', 'Cannot delete the last active admin account');
          return res.redirect('/admin/users');
        }
      }

      // Protect records tied to this person: never delete an account
      // with enrolments, submissions, payments or owned teaching content.
      const [enr] = await pool.execute('SELECT COUNT(*) as n FROM enrollments WHERE student_id = ?', [userId]);
      if (Number(enr[0].n) > 0) {
        req.flash('error', 'Cannot delete: this user has course enrolments. Deactivate the account instead.');
        return res.redirect('/admin/users');
      }
      const [subs] = await pool.execute('SELECT COUNT(*) as n FROM submissions WHERE student_id = ?', [userId]);
      if (Number(subs[0].n) > 0) {
        req.flash('error', 'Cannot delete: this user has submission history. Deactivate the account instead.');
        return res.redirect('/admin/users');
      }
      const [pays] = await pool.execute('SELECT COUNT(*) as n FROM payments WHERE student_id = ?', [userId]);
      if (Number(pays[0].n) > 0) {
        req.flash('error', 'Cannot delete: this user has payment records. Deactivate the account instead.');
        return res.redirect('/admin/users');
      }
      const [asgs] = await pool.execute('SELECT COUNT(*) as n FROM assignments WHERE teacher_id = ?', [userId]);
      const [crses] = await pool.execute('SELECT COUNT(*) as n FROM courses WHERE teacher_id = ? OR instructor_id = ?', [userId, userId]);
      if (Number(asgs[0].n) > 0 || Number(crses[0].n) > 0) {
        req.flash('error', 'Cannot delete: this instructor still owns courses or assignments. Reassign or remove them first.');
        return res.redirect('/admin/users');
      }

      // Safe to remove — clear this person's own activity data first
      await pool.execute('DELETE FROM notifications WHERE user_id = ?', [userId]);
      await pool.execute('UPDATE audit_logs SET user_id = NULL WHERE user_id = ?', [userId]);
      await pool.execute('DELETE FROM students WHERE user_id = ?', [userId]);
      await pool.execute('DELETE FROM users WHERE id = ?', [userId]);

      req.flash('success', 'User deleted successfully');
      res.redirect('/admin/users');

    } catch (error) {
      console.error('Delete user error:', error);
      req.flash('error', 'Error deleting user: ' + error.message);
      res.redirect('/admin/users');
    }
  },

  // System Settings - ADDED MISSING METHOD
  async systemSettings(req, res) {
    try {
      const [rows] = await pool.execute('SELECT setting_key, setting_value FROM system_settings');
      const settings = {};
      rows.forEach(r => { settings[r.setting_key] = r.setting_value; });
      res.render('admin/system/settings', {
        title: 'System Settings - EduLMS',
        layout: 'layouts/admin-layout',
        currentUser: getUserWithInitials(req.user || {}),
        currentPage: 'system',
        settings
      });
    } catch (error) {
      console.error('System settings error:', error);
      req.flash('error', 'Error loading system settings');
      res.redirect('/admin/dashboard');
    }
  },

  async updateSystemSettings(req, res) {
    try {
      const { system_name, support_email, timezone } = req.body;
      const entries = [
        ['system_name', String(system_name || '').trim().slice(0, 100), 'Platform display name'],
        ['support_email', String(support_email || '').trim().slice(0, 255), 'Support contact email'],
        ['timezone', String(timezone || '').trim().slice(0, 50), 'Default timezone'],
        ['cert_school_name', String(req.body.cert_school_name || '').trim().slice(0, 100), 'Certificate header school name'],
        ['cert_motto', String(req.body.cert_motto || '').trim().slice(0, 200), 'Certificate motto line'],
        ['cert_signatory_1', String(req.body.cert_signatory_1 || '').trim().slice(0, 100), 'Certificate left signatory title'],
        ['cert_signatory_2', String(req.body.cert_signatory_2 || '').trim().slice(0, 100), 'Certificate right signatory title'],
        ['maintenance_banner', String(req.body.maintenance_banner || '').trim().slice(0, 300), 'Maintenance banner text']
      ];
      // Only touch the maintenance flag when its form was submitted
      // (the general-settings form does not carry the field). The checkbox
      // posts alongside a hidden "0", so extended urlencoded yields an array.
      if (req.body.maintenance_mode !== undefined) {
        const mm = [].concat(req.body.maintenance_mode);
        entries.push(['maintenance_mode', mm.includes('1') ? '1' : '0', 'Maintenance mode flag (1 = on)']);
      }
      for (const [key, value, description] of entries) {
        if (!value) continue;
        const [existing] = await pool.execute('SELECT id FROM system_settings WHERE setting_key = ?', [key]);
        if (existing.length) {
          await pool.execute('UPDATE system_settings SET setting_value = ?, description = ? WHERE setting_key = ?', [value, description, key]);
        } else {
          await pool.execute('INSERT INTO system_settings (setting_key, setting_value, description) VALUES (?, ?, ?)', [key, value, description]);
        }
      }
      req.flash('success', 'System settings updated successfully');
      res.redirect('/admin/system/settings');
    } catch (error) {
      console.error('Update system settings error:', error);
      req.flash('error', 'Error updating system settings: ' + error.message);
      res.redirect('/admin/system/settings');
    }
  },

  // Finance Overview
  async financeOverview(req, res) {
    try {
      // Get financial stats
      const [revenue] = await pool.execute('SELECT SUM(amount) as total FROM payments WHERE status = "completed"');
      const [pending] = await pool.execute('SELECT SUM(amount) as total FROM payments WHERE status = "pending"');
      const [failed] = await pool.execute('SELECT SUM(amount) as total FROM payments WHERE status = "failed"');
      const [totalPayments] = await pool.execute('SELECT COUNT(*) as total FROM payments');
      const [monthlyData] = await pool.execute(`
        SELECT DATE_FORMAT(payment_date, '%Y-%m') as month,
               SUM(amount) as total,
               COUNT(*) as transaction_count
        FROM payments
        WHERE status = 'completed' AND payment_date IS NOT NULL
          AND payment_date >= DATE_SUB(CURDATE(), INTERVAL 6 MONTH)
        GROUP BY DATE_FORMAT(payment_date, '%Y-%m')
        ORDER BY month
      `);
      const [recentPayments] = await pool.execute(`
        SELECT p.id, p.amount, p.status, p.payment_method, p.created_at,
               u.name as student_name, u.student_id, fs.name as fee_name
        FROM payments p
        LEFT JOIN users u ON p.student_id = u.id
        LEFT JOIN fee_structures fs ON p.fee_structure_id = fs.id
        ORDER BY p.created_at DESC
        LIMIT 5
      `);
      const [monthStats] = await pool.execute(`
        SELECT
          SUM(CASE WHEN status = 'completed' THEN amount ELSE 0 END) as month_revenue,
          SUM(CASE WHEN status = 'pending' THEN amount ELSE 0 END) as month_pending,
          SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) as month_completed,
          SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) as month_failed
        FROM payments
        WHERE created_at >= DATE_FORMAT(CURDATE(), '%Y-%m-01')
      `);

      res.render('admin/finance/overview', {
        title: 'Finance Overview - EduLMS',
        layout: 'layouts/admin-layout',
        currentUser: getUserWithInitials(req.user || {}),
        currentPage: 'finance',
        stats: {
          totalRevenue: revenue[0]?.total || 0,
          pendingRevenue: pending[0]?.total || 0,
          failedRevenue: failed[0]?.total || 0,
          totalPayments: totalPayments[0]?.total || 0
        },
        monthlyData: monthlyData || [],
        recentPayments: recentPayments || [],
        monthStats: monthStats[0] || {}
      });
    } catch (error) {
      console.error('Finance overview error:', error);
      req.flash('error', 'Error loading finance overview');
      res.redirect('/admin/dashboard');
    }
  },

  // Course Management - FIXED QUERY
  async listCourses(req, res) {
    try {
      const [courses] = await pool.execute(`
        SELECT c.*, u.name as instructor_name,
               (SELECT COUNT(*) FROM enrollments e WHERE e.course_id = c.id AND e.status = 'active') as active_enrollments
        FROM courses c 
        LEFT JOIN users u ON c.teacher_id = u.id 
        ORDER BY c.created_at DESC
      `);

      let [deptRows] = await pool.execute(
        'SELECT name AS department FROM departments WHERE is_active = 1 ORDER BY name'
      );
      if (!deptRows.length) {
        [deptRows] = await pool.execute(
          "SELECT DISTINCT department FROM courses WHERE department IS NOT NULL AND department <> '' ORDER BY department"
        );
      }
      const [enrollStats] = await pool.execute(`
        SELECT COUNT(*) as total_enrollments,
               COALESCE(SUM(status = 'completed'), 0) as completed
        FROM enrollments
      `);
      const totalEnrollments = Number((enrollStats[0] && enrollStats[0].total_enrollments) || 0);
      const completedEnrollments = Number((enrollStats[0] && enrollStats[0].completed) || 0);

      res.render('admin/courses/list', {
        title: 'Course Management - EduLMS',
        layout: 'layouts/admin-layout',
        currentUser: getUserWithInitials(req.user || {}),
        currentPage: 'courses',
        courses: courses,
        departments: deptRows.map(r => r.department),
        stats: {
          totalEnrollments: totalEnrollments,
          completionRate: totalEnrollments ? Math.round((completedEnrollments / totalEnrollments) * 100) : 0
        }
      });
    } catch (error) {
      console.error('List courses error:', error);
      req.flash('error', 'Error loading courses');
      res.redirect('/admin/dashboard');
    }
  },

  // ==================== NEW COURSE MANAGEMENT METHODS ====================

  async viewCourse(req, res) {
    try {
      const courseId = req.params.id;

      const [courses] = await pool.execute(`
        SELECT c.*, u.name as instructor_name 
        FROM courses c 
        LEFT JOIN users u ON c.teacher_id = u.id 
        WHERE c.id = ?
      `, [courseId]);

      if (courses.length === 0) {
        req.flash('error', 'Course not found');
        return res.redirect('/admin/courses');
      }

      const course = courses[0];

      // Get enrollments for this course
      const [enrollments] = await pool.execute(`
        SELECT e.*, u.name as student_name, u.student_id
        FROM enrollments e
        JOIN users u ON e.student_id = u.id
        WHERE e.course_id = ?
      `, [courseId]);

      const [assignments] = await pool.execute(`
        SELECT a.*, COUNT(s.id) as submission_count
        FROM assignments a
        LEFT JOIN submissions s ON a.id = s.assignment_id
        WHERE a.course_id = ?
        GROUP BY a.id
        ORDER BY a.due_date DESC
      `, [courseId]);

      res.render('admin/courses/view', {
        title: 'Course Details - EduLMS',
        layout: 'layouts/admin-layout',
        currentUser: getUserWithInitials(req.user || {}),
        currentPage: 'courses',
        course: course,
        enrollments: enrollments || [],
        assignments: assignments || []
      });
    } catch (error) {
      console.error('View course error:', error);
      req.flash('error', 'Error loading course details');
      res.redirect('/admin/courses');
    }
  },

  async showCreateCourse(req, res) {
    try {
      // Get available instructors
      const [instructors] = await pool.execute(`
        SELECT id, name, teacher_id 
        FROM users 
        WHERE role_id = 3 AND teacher_id IS NOT NULL
      `);

      const [statsRows] = await pool.execute(`
        SELECT COUNT(*) as total_courses,
               COALESCE(SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END), 0) as active_courses,
               (SELECT COALESCE(AVG(cnt), 0) FROM (SELECT COUNT(*) as cnt FROM enrollments GROUP BY course_id) t) as avg_enrollment
        FROM courses
      `);

      const [deptRows] = await pool.execute(
        'SELECT name FROM departments WHERE is_active = 1 ORDER BY name'
      );

      res.render('admin/courses/create', {
        title: 'Create Course - EduLMS',
        layout: 'layouts/admin-layout',
        currentUser: getUserWithInitials(req.user || {}),
        currentPage: 'courses',
        instructors: instructors || [],
        courseStats: statsRows[0] || {},
        departments: deptRows.map(r => r.name),
        formData: {}
      });
    } catch (error) {
      console.error('Show create course error:', error);
      req.flash('error', 'Error loading create course form');
      res.redirect('/admin/courses');
    }
  },

  async createCourse(req, res) {
    try {
      const b = req.body;
      const course_code = String(b.course_code || b.courseCode || '').trim();
      const title = String(b.title || b.courseName || '').trim();
      const teacher_id = b.teacher_id || b.instructor_id || null;
      const description = b.description || null;
      const credits = b.credits || null;
      const department = b.department || null;
      const semester = b.semester || null;
      const academic_year = b.academic_year || null;
      const max_students = b.max_students || b.maxStudents || null;
      const fee_amount = b.fee_amount || b.courseFee || null;
      const start_date = (b.start_date || b.startDate) || null;
      const end_date = (b.end_date || b.endDate) || null;
      const status = b.status || ((b.isActive === 'on' || b.is_active === 'on') ? 'active' : 'inactive');

      if (!course_code || !title || !teacher_id) {
        req.flash('error', 'Course code, title, and instructor are required');
        return res.redirect('/admin/courses/create');
      }

      let courseImage = null;
      if (req.file) {
        const path = require('path');
        const { UPLOAD_ROOT } = require('../../middleware/upload');
        courseImage = 'uploads/' + path.relative(UPLOAD_ROOT, req.file.path).split(path.sep).join('/');
      }

      await pool.execute(
        `INSERT INTO courses (course_code, title, description, credits, teacher_id, department, semester, academic_year, max_students, fee_amount, start_date, end_date, status, course_image)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [course_code, title, description, credits, teacher_id, department, semester, academic_year, max_students, fee_amount, start_date, end_date, status, courseImage]
      );

      req.flash('success', 'Course created successfully');
      res.redirect('/admin/courses');

    } catch (error) {
      console.error('Create course error:', error);

      if (error.code === 'ER_DUP_ENTRY') {
        req.flash('error', 'Course code already exists');
      } else {
        req.flash('error', 'Error creating course: ' + error.message);
      }

      res.redirect('/admin/courses/create');
    }
  },

  async editCourseForm(req, res) {
    try {
      const courseId = req.params.id;

      const [courses] = await pool.execute('SELECT * FROM courses WHERE id = ?', [courseId]);

      if (courses.length === 0) {
        req.flash('error', 'Course not found');
        return res.redirect('/admin/courses');
      }

      const course = courses[0];

      // Get available instructors
      const [instructors] = await pool.execute(`
        SELECT id, name, teacher_id 
        FROM users 
        WHERE role_id = 3 AND teacher_id IS NOT NULL
      `);

      const [statsRows] = await pool.execute(`
        SELECT
          (SELECT COUNT(*) FROM enrollments WHERE course_id = ?) as total_enrollments,
          (SELECT COUNT(*) FROM enrollments WHERE course_id = ? AND status = 'active') as active_enrollments,
          (SELECT COUNT(*) FROM enrollments WHERE course_id = ? AND status = 'completed') as completed_enrollments,
          (SELECT COUNT(*) FROM assignments WHERE course_id = ?) as assignment_count
      `, [courseId, courseId, courseId, courseId]);

      const [deptRows] = await pool.execute(
        'SELECT name FROM departments WHERE is_active = 1 ORDER BY name'
      );
      const departments = deptRows.map(r => r.name);
      if (course.department && !departments.includes(course.department)) {
        departments.push(course.department);
      }

      res.render('admin/courses/edit', {
        title: 'Edit Course - EduLMS',
        layout: 'layouts/admin-layout',
        currentUser: getUserWithInitials(req.user || {}),
        currentPage: 'courses',
        course: course,
        instructors: instructors || [],
        departments,
        enrollmentStats: statsRows[0] || {}
      });

    } catch (error) {
      console.error('Edit course form error:', error);
      req.flash('error', 'Error loading edit form');
      res.redirect('/admin/courses');
    }
  },

  async updateCourse(req, res) {
    const courseId = req.params.id;
    try {
      const b = req.body;
      const course_code = String(b.course_code || b.courseCode || '').trim();
      const title = String(b.title || b.courseName || '').trim();
      const teacher_id = b.teacher_id || b.instructor_id || null;
      const description = b.description || null;
      const credits = b.credits || null;
      const department = b.department || null;
      const semester = b.semester || null;
      const academic_year = b.academic_year || null;
      const max_students = b.max_students || b.maxStudents || null;
      const fee_amount = b.fee_amount || b.courseFee || null;
      const start_date = (b.start_date || b.startDate) || null;
      const end_date = (b.end_date || b.endDate) || null;
      const status = b.status || ((b.isActive === 'on' || b.is_active === 'on') ? 'active' : 'inactive');

      if (!course_code || !title || !teacher_id) {
        req.flash('error', 'Course code, title, and instructor are required');
        return res.redirect(`/admin/courses/${courseId}/edit`);
      }

      let courseImage = null;
      if (req.file) {
        const path = require('path');
        const { UPLOAD_ROOT } = require('../../middleware/upload');
        courseImage = 'uploads/' + path.relative(UPLOAD_ROOT, req.file.path).split(path.sep).join('/');
      }

      await pool.execute(
        `UPDATE courses SET
          course_code = ?, title = ?, description = ?, credits = ?, teacher_id = ?,
          department = ?, semester = ?, academic_year = ?, max_students = ?,
          fee_amount = ?, start_date = ?, end_date = ?, status = ?,
          course_image = COALESCE(?, course_image)
         WHERE id = ?`,
        [course_code, title, description, credits, teacher_id, department, semester, academic_year, max_students, fee_amount, start_date, end_date, status, courseImage, courseId]
      );

      req.flash('success', 'Course updated successfully');
      res.redirect('/admin/courses');

    } catch (error) {
      console.error('Update course error:', error);

      if (error.code === 'ER_DUP_ENTRY') {
        req.flash('error', 'Course code already exists');
      } else {
        req.flash('error', 'Error updating course: ' + error.message);
      }

      res.redirect(`/admin/courses/edit/${courseId}`);
    }
  },

  async deleteCourse(req, res) {
    try {
      const courseId = req.params.id;

      // Check if course exists first
      const [courses] = await pool.execute('SELECT * FROM courses WHERE id = ?', [courseId]);

      if (courses.length === 0) {
        req.flash('error', 'Course not found');
        return res.redirect('/admin/courses');
      }

      // Protect student data: never delete a course with enrolled
      // students or submitted work.
      const [enrolled] = await pool.execute(
        'SELECT COUNT(*) as n FROM enrollments WHERE course_id = ?',
        [courseId]
      );
      if (Number(enrolled[0].n) > 0) {
        req.flash('error', `Cannot delete: ${enrolled[0].n} student(s) are enrolled in this course. Deactivate it instead, or remove the enrolments first.`);
        return res.redirect('/admin/courses');
      }

      const [subs] = await pool.execute(
        `SELECT COUNT(*) as n FROM submissions s
         JOIN assignments a ON s.assignment_id = a.id
         WHERE a.course_id = ?`,
        [courseId]
      );
      if (Number(subs[0].n) > 0) {
        req.flash('error', `Cannot delete: students have ${subs[0].n} submission(s) recorded in this course. Deactivate it instead.`);
        return res.redirect('/admin/courses');
      }

      // No students involved — remove the course's own records, then the course
      await pool.execute('DELETE FROM course_evaluations WHERE course_id = ?', [courseId]);
      await pool.execute('DELETE FROM course_materials WHERE course_id = ?', [courseId]);
      await pool.execute('DELETE FROM timetable_entries WHERE course_id = ?', [courseId]);
      await pool.execute('DELETE FROM assignments WHERE course_id = ?', [courseId]);
      await pool.execute('DELETE FROM courses WHERE id = ?', [courseId]);

      req.flash('success', 'Course deleted successfully');
      res.redirect('/admin/courses');

    } catch (error) {
      console.error('Delete course error:', error);
      req.flash('error', 'Error deleting course: ' + error.message);
      res.redirect('/admin/courses');
    }
  },

  async toggleCourseStatus(req, res) {
    try {
      const [rows] = await pool.execute('SELECT id, status FROM courses WHERE id = ?', [req.params.id]);
      if (!rows.length) {
        req.flash('error', 'Course not found');
        return res.redirect('/admin/courses');
      }
      const next = rows[0].status === 'active' ? 'inactive' : 'active';
      await pool.execute('UPDATE courses SET status = ? WHERE id = ?', [next, rows[0].id]);
      req.flash('success', next === 'active' ? 'Course activated' : 'Course deactivated');
    } catch (error) {
      console.error('Toggle course status error:', error);
      req.flash('error', 'Error updating course status');
    }
    res.redirect('/admin/courses');
  },

  async manageCourse(req, res) {
    try {
      const courseId = req.params.id;

      const [courses] = await pool.execute(`
        SELECT c.*, u.name as instructor_name 
        FROM courses c 
        LEFT JOIN users u ON c.teacher_id = u.id 
        WHERE c.id = ?
      `, [courseId]);

      if (courses.length === 0) {
        req.flash('error', 'Course not found');
        return res.redirect('/admin/courses');
      }

      const course = courses[0];

      // Get enrollments
      const [enrollments] = await pool.execute(`
        SELECT e.*, u.name as student_name, u.student_id, u.email
        FROM enrollments e
        JOIN users u ON e.student_id = u.id
        WHERE e.course_id = ?
      `, [courseId]);

      // Get assignments
      const [assignments] = await pool.execute(`
        SELECT a.*, COUNT(s.id) as submission_count
        FROM assignments a
        LEFT JOIN submissions s ON a.id = s.assignment_id
        WHERE a.course_id = ?
        GROUP BY a.id
        ORDER BY a.due_date DESC
      `, [courseId]);

      const [materialRows] = await pool.execute(
        'SELECT COUNT(*) as n FROM course_materials WHERE course_id = ?',
        [courseId]
      );

      res.render('admin/courses/manage', {
        title: 'Manage Course - EduLMS',
        layout: 'layouts/admin-layout',
        currentUser: getUserWithInitials(req.user || {}),
        currentPage: 'courses',
        course: course,
        enrollments: enrollments || [],
        assignments: assignments || [],
        materialCount: materialRows[0]?.n || 0
      });
    } catch (error) {
      console.error('Manage course error:', error);
      req.flash('error', 'Error loading course management');
      res.redirect('/admin/courses');
    }
  },

  // ==================== ACADEMIC MANAGEMENT METHODS ====================

  async listEnrollments(req, res) {
    try {
      const [enrollments] = await pool.execute(`
        SELECT e.*, u.name as student_name, u.student_id, c.title as course_name, c.course_code,
               co.name as cohort_name, co.intake_period
        FROM enrollments e
        JOIN users u ON e.student_id = u.id
        JOIN courses c ON e.course_id = c.id
        LEFT JOIN cohorts co ON e.cohort_id = co.id
        ORDER BY e.enrolled_at DESC
      `);

      res.render('admin/academic/enrollments', {
        title: 'Enrollment Management - EduLMS',
        layout: 'layouts/admin-layout',
        currentUser: getUserWithInitials(req.user || {}),
        currentPage: 'academic',
        enrollments: enrollments || []
      });
    } catch (error) {
      console.error('List enrollments error:', error);
      req.flash('error', 'Error loading enrollments');
      res.redirect('/admin/dashboard');
    }
  },

  async listAssignments(req, res) {
    try {
      const [assignments] = await pool.execute(`
        SELECT a.*, c.title as course_name, c.course_code, u.name as instructor_name,
               COUNT(s.id) as submission_count
        FROM assignments a
        JOIN courses c ON a.course_id = c.id
        JOIN users u ON a.teacher_id = u.id
        LEFT JOIN submissions s ON a.id = s.assignment_id
        GROUP BY a.id
        ORDER BY a.due_date DESC
      `);

      res.render('admin/academic/assignments', {
        title: 'Assignment Management - EduLMS',
        layout: 'layouts/admin-layout',
        currentUser: getUserWithInitials(req.user || {}),
        currentPage: 'academic',
        assignments: assignments || []
      });
    } catch (error) {
      console.error('List assignments error:', error);
      req.flash('error', 'Error loading assignments');
      res.redirect('/admin/dashboard');
    }
  },

  async listGrades(req, res) {
    try {
      const [grades] = await pool.execute(`
        SELECT g.*, a.title as assignment_title, c.title as course_name, 
               u.name as student_name, u.student_id, t.name as graded_by
        FROM grades g
        JOIN assignments a ON g.assignment_id = a.id
        JOIN courses c ON a.course_id = c.id
        JOIN users u ON g.student_id = u.id
        JOIN users t ON g.teacher_id = t.id
        ORDER BY g.graded_at DESC
      `);

      res.render('admin/academic/grades', {
        title: 'Grade Management - EduLMS',
        layout: 'layouts/admin-layout',
        currentUser: getUserWithInitials(req.user || {}),
        currentPage: 'academic',
        grades: grades || []
      });
    } catch (error) {
      console.error('List grades error:', error);
      req.flash('error', 'Error loading grades');
      res.redirect('/admin/dashboard');
    }
  },

  async listSubmissions(req, res) {
    try {
      const [submissions] = await pool.execute(`
        SELECT s.*, a.title as assignment_title, c.title as course_name, 
               u.name as student_name, u.student_id
        FROM submissions s
        JOIN assignments a ON s.assignment_id = a.id
        JOIN courses c ON a.course_id = c.id
        JOIN users u ON s.student_id = u.id
        ORDER BY s.submitted_at DESC
      `);

      res.render('admin/academic/submissions', {
        title: 'Submission Management - EduLMS',
        layout: 'layouts/admin-layout',
        currentUser: getUserWithInitials(req.user || {}),
        currentPage: 'academic',
        submissions: submissions || []
      });
    } catch (error) {
      console.error('List submissions error:', error);
      req.flash('error', 'Error loading submissions');
      res.redirect('/admin/dashboard');
    }
  },

  // ==================== ANNOUNCEMENT METHODS ====================

  async listAnnouncements(req, res) {
    try {
      const [announcements] = await pool.execute(`
        SELECT an.*, u.name as author_name, c.title as course_title, c.course_code
        FROM announcements an
        LEFT JOIN users u ON an.created_by = u.id
        LEFT JOIN courses c ON an.course_id = c.id
        ORDER BY an.created_at DESC
        LIMIT 200
      `);
      const [courses] = await pool.execute("SELECT id, title, course_code FROM courses ORDER BY title");
      res.render('admin/announcements', {
        title: 'Announcements - EduLMS',
        layout: 'layouts/admin-layout',
        currentUser: getUserWithInitials(req.user || {}),
        currentPage: 'announcements',
        announcements: announcements || [],
        courses: courses || []
      });
    } catch (error) {
      console.error('List announcements error:', error);
      req.flash('error', 'Error loading announcements');
      res.redirect('/admin/dashboard');
    }
  },

  async createAnnouncement(req, res) {
    try {
      const title = String(req.body.title || '').trim().slice(0, 255);
      const content = String(req.body.content || '').trim();
      const type = ['general', 'academic', 'financial', 'urgent'].includes(req.body.type) ? req.body.type : 'general';
      const audience = ['all', 'students', 'instructors', 'staff'].includes(req.body.audience) ? req.body.audience : 'all';
      const courseId = parseInt(req.body.course_id, 10) || null;
      const isActive = req.body.is_active ? 1 : 0;
      if (!title || !content) {
        req.flash('error', 'Title and content are required');
        return res.redirect('/admin/announcements');
      }
      if (courseId) {
        const [cRows] = await pool.execute('SELECT id FROM courses WHERE id = ?', [courseId]);
        if (!cRows.length) {
          req.flash('error', 'Selected course not found');
          return res.redirect('/admin/announcements');
        }
      }
      const [result] = await pool.execute(
        'INSERT INTO announcements (title, content, type, audience, course_id, created_by, is_active) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [title, content, type, audience, courseId, req.user.id, isActive]
      );
      if (isActive) {
        const roleIds = audience === 'students' ? [2]
          : audience === 'instructors' ? [3]
          : audience === 'staff' ? [1, 3, 4]
          : [1, 2, 3, 4];
        const placeholders = roleIds.map(() => '?').join(',');
        await pool.execute(
          `INSERT INTO notifications (user_id, title, message, type, related_id, related_type)
           SELECT id, ?, ?, 'info', ?, 'announcement' FROM users WHERE role_id IN (${placeholders})`,
          [`School announcement: ${title}`, content.slice(0, 180), result.insertId, ...roleIds]
        ).catch(() => {});
      }
      req.flash('success', 'Announcement posted');
    } catch (error) {
      console.error('Create announcement error:', error);
      req.flash('error', 'Error posting announcement');
    }
    res.redirect('/admin/announcements');
  },

  async toggleAnnouncement(req, res) {
    try {
      await pool.execute('UPDATE announcements SET is_active = 1 - is_active WHERE id = ?', [req.params.id]);
      req.flash('success', 'Announcement visibility toggled');
    } catch (error) {
      console.error('Toggle announcement error:', error);
      req.flash('error', 'Error toggling announcement');
    }
    res.redirect('/admin/announcements');
  },

  async deleteAnnouncement(req, res) {
    try {
      await pool.execute('DELETE FROM announcements WHERE id = ?', [req.params.id]);
      req.flash('success', 'Announcement deleted');
    } catch (error) {
      console.error('Delete announcement error:', error);
      req.flash('error', 'Error deleting announcement');
    }
    res.redirect('/admin/announcements');
  },

  // ==================== CSV EXPORT METHODS ====================

  async exportHub(req, res) {
    res.render('admin/export', {
      title: 'Export Center - EduLMS',
      layout: 'layouts/admin-layout',
      currentUser: getUserWithInitials(req.user || {}),
      currentPage: 'export'
    });
  },

  async exportStudents(req, res) {
    try {
      const [rows] = await pool.execute(`
        SELECT id, name, email, student_id, phone, department, status, is_active, created_at
        FROM users WHERE role_id = 2 ORDER BY name
      `);
      sendCsv(res, 'students.csv',
        ['id', 'name', 'email', 'student_id', 'phone', 'department', 'status', 'active', 'created_at'],
        rows.map(r => [r.id, r.name, r.email, r.student_id, r.phone, r.department, r.status, r.is_active, r.created_at]));
    } catch (error) {
      console.error('Export students error:', error);
      req.flash('error', 'Error exporting students');
      res.redirect('/admin/export');
    }
  },

  async exportCourses(req, res) {
    try {
      const [rows] = await pool.execute(`
        SELECT c.id, c.course_code, c.title, c.department, u.name as teacher, c.status, c.credits,
               (SELECT COUNT(*) FROM enrollments e WHERE e.course_id = c.id) as enrollments
        FROM courses c
        LEFT JOIN users u ON c.teacher_id = u.id
        ORDER BY c.course_code
      `);
      sendCsv(res, 'courses.csv',
        ['id', 'course_code', 'title', 'department', 'teacher', 'status', 'credits', 'enrollments'],
        rows.map(r => [r.id, r.course_code, r.title, r.department, r.teacher, r.status, r.credits, r.enrollments]));
    } catch (error) {
      console.error('Export courses error:', error);
      req.flash('error', 'Error exporting courses');
      res.redirect('/admin/export');
    }
  },

  async exportEnrollments(req, res) {
    try {
      const [rows] = await pool.execute(`
        SELECT e.id, u.name as student, u.student_id, c.course_code, c.title as course,
               e.status, e.enrolled_at, e.grade
        FROM enrollments e
        JOIN users u ON e.student_id = u.id
        JOIN courses c ON e.course_id = c.id
        ORDER BY e.enrolled_at DESC
      `);
      sendCsv(res, 'enrollments.csv',
        ['id', 'student', 'student_id', 'course_code', 'course', 'status', 'enrolled_at', 'grade'],
        rows.map(r => [r.id, r.student, r.student_id, r.course_code, r.course, r.status, r.enrolled_at, r.grade]));
    } catch (error) {
      console.error('Export enrollments error:', error);
      req.flash('error', 'Error exporting enrollments');
      res.redirect('/admin/export');
    }
  },

  async exportPayments(req, res) {
    try {
      const [rows] = await pool.execute(`
        SELECT p.id, u.name as student, u.student_id, p.amount, p.status, p.payment_method,
               p.transaction_reference, p.payment_date, p.reconciled
        FROM payments p
        JOIN users u ON p.student_id = u.id
        ORDER BY p.created_at DESC
      `);
      sendCsv(res, 'payments.csv',
        ['id', 'student', 'student_id', 'amount', 'status', 'method', 'reference', 'payment_date', 'reconciled'],
        rows.map(r => [r.id, r.student, r.student_id, r.amount, r.status, r.payment_method, r.transaction_reference, r.payment_date, r.reconciled]));
    } catch (error) {
      console.error('Export payments error:', error);
      req.flash('error', 'Error exporting payments');
      res.redirect('/admin/export');
    }
  },

  // ==================== BULK USER IMPORT ====================

  async showImportUsers(req, res) {
    res.render('admin/users/import', {
      title: 'Bulk User Import - EduLMS',
      layout: 'layouts/admin-layout',
      currentUser: getUserWithInitials(req.user || {}),
      currentPage: 'users'
    });
  },

  async importUsers(req, res) {
    try {
      if (!req.file) {
        req.flash('error', 'Choose a CSV file to import');
        return res.redirect('/admin/users/import');
      }
      const text = fs.readFileSync(req.file.path, 'utf8');
      fs.unlink(req.file.path, () => {});
      const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
      if (!lines.length) {
        req.flash('error', 'The CSV file is empty');
        return res.redirect('/admin/users/import');
      }
      const parseLine = (line) => {
        const out = [];
        let cur = '';
        let inQ = false;
        for (let i = 0; i < line.length; i++) {
          const ch = line[i];
          if (inQ) {
            if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
            else if (ch === '"') inQ = false;
            else cur += ch;
          } else if (ch === '"') inQ = true;
          else if (ch === ',') { out.push(cur); cur = ''; }
          else cur += ch;
        }
        out.push(cur);
        return out.map(v => v.trim());
      };
      const first = parseLine(lines[0]).map(v => v.toLowerCase());
      const hasHeader = first.includes('name') && first.includes('email');
      const dataLines = hasHeader ? lines.slice(1) : lines;

      const created = [];
      const errors = [];
      for (const line of dataLines) {
        const [name, email, role] = parseLine(line);
        if (!name || !email) {
          errors.push(`${line.slice(0, 40)}: missing name/email`);
          continue;
        }
        const roleMap = { student: 2, instructor: 3, finance: 4, finance_officer: 4 };
        const roleId = roleMap[String(role || '').toLowerCase()];
        if (!roleId) {
          errors.push(`${email}: role must be student, instructor or finance`);
          continue;
        }
        try {
          const tempPassword = Generators.generatePassword();
          const hashedPassword = await bcrypt.hash(tempPassword, 12);
          let studentId = null;
          let teacherId = null;
          let employeeId = null;
          if (roleId === 2) studentId = idGeneratorService.generateId('STU', 6);
          if (roleId === 3) { teacherId = idGeneratorService.generateId('INS', 6); employeeId = idGeneratorService.generateId('EMP', 6); }
          if (roleId === 4) employeeId = idGeneratorService.generateId('EMP', 6);
          const [insResult] = await pool.execute(
            `INSERT INTO users (name, email, password, role_id, student_id, teacher_id, employee_id, is_active)
             VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
            [name, email.toLowerCase(), hashedPassword, roleId, studentId, teacherId, employeeId]
          );
          if (roleId === 2) {
            const cohortService = require('../../services/cohortService');
            await cohortService.assignOpenCohort(insResult.insertId);
          }
          created.push(`${email} (${tempPassword})`);
        } catch (e) {
          errors.push(`${email}: ${e.code === 'ER_DUP_ENTRY' ? 'email already exists' : e.message}`);
        }
      }
      if (created.length) {
        req.flash('success', `Imported ${created.length} user(s). Temporary passwords — ${created.slice(0, 10).join(', ')}${created.length > 10 ? ` and ${created.length - 10} more` : ''}`);
      }
      if (errors.length) {
        req.flash('error', `Import issues (${errors.length}): ${errors.slice(0, 5).join(' | ')}${errors.length > 5 ? ' | ...' : ''}`);
      }
      if (!created.length && !errors.length) {
        req.flash('error', 'No rows found in the CSV');
      }
      res.redirect('/admin/users');
    } catch (error) {
      console.error('Import users error:', error);
      req.flash('error', 'Error importing users: ' + error.message);
      res.redirect('/admin/users/import');
    }
  },

  // ==================== WAIVER METHODS ====================

  async listWaivers(req, res) {
    try {
      const [waivers] = await pool.execute(`
        SELECT w.*, u.name as student_name, u.student_id as student_code, u.email as student_email,
               a.name as approved_by_name
        FROM waivers w
        JOIN users u ON w.student_id = u.id
        LEFT JOIN users a ON w.approved_by = a.id
        ORDER BY (w.status = 'active') DESC, w.created_at DESC
      `);
      const [students] = await pool.execute(
        'SELECT id, name, student_id FROM users WHERE role_id = 2 ORDER BY name'
      );
      res.render('admin/waivers', {
        title: 'Scholarships & Waivers - EduLMS',
        layout: 'layouts/admin-layout',
        currentUser: getUserWithInitials(req.user || {}),
        currentPage: 'waivers',
        waivers: waivers || [],
        students: students || []
      });
    } catch (error) {
      console.error('List waivers error:', error);
      req.flash('error', 'Error loading waivers');
      res.redirect('/admin/dashboard');
    }
  },

  async createWaiver(req, res) {
    try {
      const studentId = parseInt(req.body.student_id, 10);
      const amount = parseFloat(req.body.amount);
      const reason = String(req.body.reason || '').trim().slice(0, 255) || null;
      if (!studentId || isNaN(amount) || amount <= 0) {
        req.flash('error', 'Student and a positive amount are required');
        return res.redirect('/admin/waivers');
      }
      const [sRows] = await pool.execute('SELECT id FROM users WHERE id = ? AND role_id = 2', [studentId]);
      if (!sRows.length) {
        req.flash('error', 'Student not found');
        return res.redirect('/admin/waivers');
      }
      await pool.execute(
        'INSERT INTO waivers (student_id, amount, reason, approved_by) VALUES (?, ?, ?, ?)',
        [studentId, amount, reason, req.user.id]
      );
      req.flash('success', 'Waiver approved — it now reduces the student\'s outstanding balance');
    } catch (error) {
      console.error('Create waiver error:', error);
      req.flash('error', 'Error creating waiver');
    }
    res.redirect('/admin/waivers');
  },

  async revokeWaiver(req, res) {
    try {
      await pool.execute("UPDATE waivers SET status = 'revoked' WHERE id = ?", [req.params.id]);
      req.flash('success', 'Waiver revoked');
    } catch (error) {
      console.error('Revoke waiver error:', error);
      req.flash('error', 'Error revoking waiver');
    }
    res.redirect('/admin/waivers');
  },

  async deleteWaiver(req, res) {
    try {
      await pool.execute('DELETE FROM waivers WHERE id = ?', [req.params.id]);
      req.flash('success', 'Waiver deleted');
    } catch (error) {
      console.error('Delete waiver error:', error);
      req.flash('error', 'Error deleting waiver');
    }
    res.redirect('/admin/waivers');
  },

  // ==================== CERTIFICATE METHODS ====================

  async listCertificates(req, res) {
    try {
      const [certificates] = await pool.execute(`
        SELECT ct.*, c.title as course_title, c.course_code, c.department,
               u.name as student_name, u.student_id as student_code, u.email as student_email,
               ib.name as issued_by_name, ab.name as approved_by_name
        FROM certificates ct
        JOIN courses c ON ct.course_id = c.id
        JOIN users u ON ct.student_id = u.id
        LEFT JOIN users ib ON ct.issued_by = ib.id
        LEFT JOIN users ab ON ct.approved_by = ab.id
        ORDER BY (ct.status = 'pending') DESC, ct.issued_at DESC
        LIMIT 200
      `);
      const pending = certificates.filter(c => c.status === 'pending').length;
      res.render('admin/certificates', {
        title: 'Certificates - EduLMS',
        layout: 'layouts/admin-layout',
        currentUser: getUserWithInitials(req.user || {}),
        currentPage: 'certificates',
        certificates: certificates || [],
        pendingCount: pending
      });
    } catch (error) {
      console.error('List certificates error:', error);
      req.flash('error', 'Error loading certificates');
      res.redirect('/admin/dashboard');
    }
  },

  async approveCertificate(req, res) {
    try {
      const id = parseInt(req.params.id, 10);
      const [rows] = await pool.execute(`
        SELECT ct.id, ct.status, ct.course_id, ct.student_id, c.title as course_title, u.name as student_name
        FROM certificates ct
        JOIN courses c ON ct.course_id = c.id
        JOIN users u ON ct.student_id = u.id
        WHERE ct.id = ?
      `, [id]);
      if (!rows.length) {
        req.flash('error', 'Certificate not found');
        return res.redirect('/admin/certificates');
      }
      if (rows[0].status !== 'pending') {
        req.flash('error', 'Only pending certificates can be approved');
        return res.redirect('/admin/certificates');
      }
      await pool.execute(
        "UPDATE certificates SET status = 'approved', approved_by = ?, approved_at = NOW() WHERE id = ?",
        [req.user.id, id]
      );
      await pool.execute(
        'INSERT INTO notifications (user_id, title, message, type, related_id, related_type) VALUES (?, ?, ?, ?, ?, ?)',
        [rows[0].student_id, 'Certificate approved',
          `Your certificate for ${rows[0].course_title} has been approved. Download it from My Courses or My Certificates.`,
          'success', rows[0].course_id, 'certificate']
      ).catch(() => {});
      req.flash('success', `Certificate approved for ${rows[0].student_name}`);
    } catch (error) {
      console.error('Approve certificate error:', error);
      req.flash('error', 'Error approving certificate');
    }
    res.redirect('/admin/certificates');
  },

  async declineCertificate(req, res) {
    try {
      const id = parseInt(req.params.id, 10);
      const [rows] = await pool.execute(`
        SELECT ct.id, ct.status, ct.course_id, ct.student_id, c.title as course_title, u.name as student_name
        FROM certificates ct
        JOIN courses c ON ct.course_id = c.id
        JOIN users u ON ct.student_id = u.id
        WHERE ct.id = ?
      `, [id]);
      if (!rows.length) {
        req.flash('error', 'Certificate not found');
        return res.redirect('/admin/certificates');
      }
      if (rows[0].status !== 'pending') {
        req.flash('error', 'Only pending certificates can be declined');
        return res.redirect('/admin/certificates');
      }
      await pool.execute(
        "UPDATE certificates SET status = 'declined', approved_by = ?, approved_at = NOW() WHERE id = ?",
        [req.user.id, id]
      );
      await pool.execute(
        'INSERT INTO notifications (user_id, title, message, type, related_id, related_type) VALUES (?, ?, ?, ?, ?, ?)',
        [rows[0].student_id, 'Certificate declined',
          `The certificate request for ${rows[0].course_title} was declined. Your instructor can re-issue it.`,
          'warning', rows[0].course_id, 'certificate']
      ).catch(() => {});
      req.flash('success', `Certificate declined for ${rows[0].student_name}`);
    } catch (error) {
      console.error('Decline certificate error:', error);
      req.flash('error', 'Error declining certificate');
    }
    res.redirect('/admin/certificates');
  },

  // ==================== FINANCE MANAGEMENT METHODS ====================

  async listPayments(req, res) {
    try {
      const [payments] = await pool.execute(`
        SELECT p.*, u.name as student_name, u.student_id, fs.name as fee_structure_name
        FROM payments p
        LEFT JOIN users u ON p.student_id = u.id
        LEFT JOIN fee_structures fs ON p.fee_structure_id = fs.id
        ORDER BY p.created_at DESC
      `);

      res.render('admin/finance/payments', {
        title: 'Payment Management - EduLMS',
        layout: 'layouts/admin-layout',
        currentUser: getUserWithInitials(req.user || {}),
        currentPage: 'finance',
        payments: payments || []
      });
    } catch (error) {
      console.error('List payments error:', error);
      req.flash('error', 'Error loading payments');
      res.redirect('/admin/finance/overview');
    }
  },

  async listFeeStructures(req, res) {
    try {
      const [feeStructures] = await pool.execute(`
        SELECT fs.*, u.name as created_by_name
        FROM fee_structures fs
        LEFT JOIN users u ON fs.created_by = u.id
        ORDER BY fs.created_at DESC
      `);

      let deptNames = [];
      try {
        const [deptRows] = await pool.execute('SELECT name FROM departments WHERE is_active = 1 ORDER BY name');
        deptNames = deptRows.map(r => r.name);
      } catch (e) { /* departments table optional */ }

      res.render('admin/finance/fee-structure', {
        title: 'Fee Structure - EduLMS',
        layout: 'layouts/admin-layout',
        currentUser: getUserWithInitials(req.user || {}),
        currentPage: 'finance',
        feeStructures: feeStructures || [],
        departments: deptNames
      });
    } catch (error) {
      console.error('List fee structures error:', error);
      req.flash('error', 'Error loading fee structures');
      res.redirect('/admin/finance/overview');
    }
  },

  async createFeeStructure(req, res) {
    try {
      const { name, description, amount, fee_type, academic_year, semester, due_date, department } = req.body;
      const parsedAmount = parseFloat(amount);
      if (!name || !String(name).trim()) {
        req.flash('error', 'Fee name is required');
        return res.redirect('/admin/finance/fee-structure');
      }
      if (isNaN(parsedAmount) || parsedAmount <= 0) {
        req.flash('error', 'Amount must be a positive number');
        return res.redirect('/admin/finance/fee-structure');
      }
      await pool.execute(
        `INSERT INTO fee_structures (name, description, amount, fee_type, department, academic_year, semester, due_date, created_by, is_active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
        [String(name).trim(), description || null, parsedAmount, fee_type || null,
         department ? String(department).trim().slice(0, 100) : null,
         academic_year || null, semester || null, due_date || null, req.user.id]
      );
      req.flash('success', 'Fee structure created');
      res.redirect('/admin/finance/fee-structure');
    } catch (error) {
      console.error('Create fee structure error:', error);
      req.flash('error', 'Error creating fee structure');
      res.redirect('/admin/finance/fee-structure');
    }
  },

  async updateFeeStructure(req, res) {
    try {
      const { name, description, amount, fee_type, academic_year, semester, due_date, is_active, department } = req.body;
      const parsedAmount = parseFloat(amount);
      if (!name || !String(name).trim() || isNaN(parsedAmount) || parsedAmount <= 0) {
        req.flash('error', 'Name and a positive amount are required');
        return res.redirect('/admin/finance/fee-structure');
      }
      await pool.execute(
        `UPDATE fee_structures
         SET name = ?, description = ?, amount = ?, fee_type = ?, department = ?, academic_year = ?, semester = ?, due_date = ?, is_active = ?
         WHERE id = ?`,
        [String(name).trim(), description || null, parsedAmount, fee_type || null,
         department ? String(department).trim().slice(0, 100) : null,
         academic_year || null, semester || null, due_date || null, is_active ? 1 : 0, req.params.id]
      );
      req.flash('success', 'Fee structure updated');
      res.redirect('/admin/finance/fee-structure');
    } catch (error) {
      console.error('Update fee structure error:', error);
      req.flash('error', 'Error updating fee structure');
      res.redirect('/admin/finance/fee-structure');
    }
  },

  async deleteFeeStructure(req, res) {
    try {
      await pool.execute('DELETE FROM fee_structures WHERE id = ?', [req.params.id]);
      req.flash('success', 'Fee structure deleted');
    } catch (error) {
      console.error('Delete fee structure error:', error);
      req.flash('error', 'Could not delete this fee structure (it may be referenced by payments)');
    }
    res.redirect('/admin/finance/fee-structure');
  },

  async revenueReports(req, res) {
    try {
      // Get revenue data for reports
      const [revenueData] = await pool.execute(`
        SELECT 
          DATE(payment_date) as date,
          SUM(amount) as daily_revenue,
          COUNT(*) as transaction_count
        FROM payments 
        WHERE status = 'completed' AND payment_date IS NOT NULL
        GROUP BY DATE(payment_date)
        ORDER BY date DESC
        LIMIT 30
      `);

      res.render('admin/finance/revenue-reports', {
        title: 'Revenue Reports - EduLMS',
        layout: 'layouts/admin-layout',
        currentUser: getUserWithInitials(req.user || {}),
        currentPage: 'finance',
        revenueData: revenueData || []
      });
    } catch (error) {
      console.error('Revenue reports error:', error);
      req.flash('error', 'Error loading revenue reports');
      res.redirect('/admin/finance/overview');
    }
  },

  // ==================== SYSTEM MANAGEMENT METHODS ====================

  async systemHealth(req, res) {
    try {
      // Get system health metrics
      const [userCount] = await pool.execute('SELECT COUNT(*) as total FROM users');
      const [courseCount] = await pool.execute('SELECT COUNT(*) as total FROM courses');
      const [paymentCount] = await pool.execute('SELECT COUNT(*) as total FROM payments');
      const [assignmentCount] = await pool.execute('SELECT COUNT(*) as total FROM assignments');

      let dbStatus = 'Healthy';
      try {
        await pool.execute('SELECT 1 as ok');
      } catch (dbError) {
        dbStatus = 'Unhealthy';
      }
      const upSec = Math.floor(process.uptime());
      const uptimeStr = upSec >= 3600
        ? `${Math.floor(upSec / 3600)}h ${Math.floor((upSec % 3600) / 60)}m`
        : `${Math.floor(upSec / 60)}m ${upSec % 60}s`;

      res.render('admin/system/system-health', {
        title: 'System Health - EduLMS',
        layout: 'layouts/admin-layout',
        currentUser: getUserWithInitials(req.user || {}),
        currentPage: 'system',
        metrics: {
          totalUsers: userCount[0]?.total || 0,
          totalCourses: courseCount[0]?.total || 0,
          totalPayments: paymentCount[0]?.total || 0,
          totalAssignments: assignmentCount[0]?.total || 0,
          databaseStatus: dbStatus,
          serverUptime: uptimeStr
        }
      });
    } catch (error) {
      console.error('System health error:', error);
      req.flash('error', 'Error loading system health');
      res.redirect('/admin/dashboard');
    }
  },

  async listAuditLogs(req, res) {
    try {
      const [auditLogs] = await pool.execute(`
        SELECT a.*, u.name as user_name
        FROM audit_logs a
        LEFT JOIN users u ON a.user_id = u.id
        ORDER BY a.created_at DESC
        LIMIT 100
      `);

      res.render('admin/system/audit-logs', {
        title: 'Audit Logs - EduLMS',
        layout: 'layouts/admin-layout',
        currentUser: getUserWithInitials(req.user || {}),
        currentPage: 'system',
        auditLogs: auditLogs || []
      });
    } catch (error) {
      console.error('List audit logs error:', error);
      req.flash('error', 'Error loading audit logs');
      res.redirect('/admin/dashboard');
    }
  },

  async backupManagement(req, res) {
    try {
      // Real database footprint stats — no fake backup state
      const [sizeRows] = await pool.execute(`
        SELECT COALESCE(SUM(data_length + index_length), 0) as bytes, COUNT(*) as tables
        FROM information_schema.TABLES
        WHERE table_schema = DATABASE()
      `);
      const [auditCount] = await pool.execute('SELECT COUNT(*) as n FROM audit_logs');
      const bytes = Number(sizeRows[0]?.bytes || 0);
      const sizeLabel = bytes >= 1048576
        ? (bytes / 1048576).toFixed(1) + ' MB'
        : (bytes / 1024).toFixed(1) + ' KB';
      res.render('admin/system/backup', {
        title: 'Backup & Restore - EduLMS',
        layout: 'layouts/admin-layout',
        currentUser: getUserWithInitials(req.user || {}),
        currentPage: 'system',
        backupInfo: {
          dbSize: sizeLabel,
          tableCount: Number(sizeRows[0]?.tables || 0),
          auditEvents: Number(auditCount[0]?.n || 0)
        }
      });
    } catch (error) {
      console.error('Backup management error:', error);
      req.flash('error', 'Error loading backup management');
      res.redirect('/admin/dashboard');
    }
  },

  // ==================== REPORTS METHODS ====================

  async generateReports(req, res) {
    try {
      const [repStats] = await pool.execute(`
        SELECT
          (SELECT COUNT(*) FROM users WHERE role_id = 2) as students,
          (SELECT COUNT(*) FROM enrollments) as enrollments,
          (SELECT COUNT(*) FROM courses) as courses,
          (SELECT COUNT(*) FROM assignments) as assignments,
          (SELECT COALESCE(SUM(amount), 0) FROM payments
            WHERE status = 'completed' AND payment_date >= DATE_FORMAT(NOW(), '%Y-%m-01')) as revenue_month,
          (SELECT COUNT(*) FROM audit_logs) as audit_events
      `);
      res.render('admin/reports/generate', {
        title: 'Generate Reports - EduLMS',
        layout: 'layouts/admin-layout',
        currentUser: getUserWithInitials(req.user || {}),
        currentPage: 'reports',
        reportTypes: ['Student', 'Financial', 'Academic', 'System'],
        reportStats: repStats[0] || {}
      });
    } catch (error) {
      console.error('Generate reports error:', error);
      req.flash('error', 'Error loading report generator');
      res.redirect('/admin/dashboard');
    }
  },

  async studentReports(req, res) {
    try {
      const [students] = await pool.execute(`
        SELECT u.*, COUNT(e.id) as course_count
        FROM users u
        LEFT JOIN enrollments e ON u.id = e.student_id
        WHERE u.role_id = 2
        GROUP BY u.id
        ORDER BY u.created_at DESC
      `);

      res.render('admin/reports/student-reports', {
        title: 'Student Reports - EduLMS',
        layout: 'layouts/admin-layout',
        currentUser: getUserWithInitials(req.user || {}),
        currentPage: 'reports',
        students: students || []
      });
    } catch (error) {
      console.error('Student reports error:', error);
      req.flash('error', 'Error loading student reports');
      res.redirect('/admin/reports/generate');
    }
  },

  async financialReports(req, res) {
    try {
      const [financialData] = await pool.execute(`
        SELECT 
          MONTH(payment_date) as month,
          YEAR(payment_date) as year,
          SUM(amount) as monthly_revenue,
          COUNT(*) as transaction_count
        FROM payments 
        WHERE status = 'completed' AND payment_date IS NOT NULL
        GROUP BY YEAR(payment_date), MONTH(payment_date)
        ORDER BY year DESC, month DESC
        LIMIT 12
      `);

      res.render('admin/reports/financial-reports', {
        title: 'Financial Reports - EduLMS',
        layout: 'layouts/admin-layout',
        currentUser: getUserWithInitials(req.user || {}),
        currentPage: 'reports',
        financialData: financialData || []
      });
    } catch (error) {
      console.error('Financial reports error:', error);
      req.flash('error', 'Error loading financial reports');
      res.redirect('/admin/reports/generate');
    }
  },

  async academicReports(req, res) {
    try {
      const [academicData] = await pool.execute(`
      SELECT 
        c.title as course_name,
        c.course_code,
        (SELECT COUNT(*) FROM enrollments e WHERE e.course_id = c.id) as enrollment_count,
        (SELECT AVG(g.points_earned)
           FROM grades g
           JOIN assignments a ON g.assignment_id = a.id
          WHERE a.course_id = c.id) as average_grade
      FROM courses c
      ORDER BY c.created_at DESC
    `);

      res.render('admin/reports/academic-reports', {
        title: 'Academic Reports - EduLMS',
        layout: 'layouts/admin-layout',
        currentUser: getUserWithInitials(req.user || {}),
        currentPage: 'reports',
        academicData: academicData || []
      });
    } catch (error) {
      console.error('Academic reports error:', error);
      req.flash('error', 'Error loading academic reports');
      res.redirect('/admin/reports/generate');
    }
  },

  // Get user role name
  getUserRole(roleId) {
    return ROLE_MAP[roleId] || 'user';
  },
  // Update a grade from the admin grades page
  async updateGrade(req, res) {
    try {
      const { gradeId } = req.params;
      const { points_earned, feedback } = req.body;
      const points = Number(points_earned);

      const [rows] = await pool.query(`
        SELECT g.id, a.max_points
        FROM grades g
        JOIN assignments a ON g.assignment_id = a.id
        WHERE g.id = ?
      `, [gradeId]);

      if (!rows.length) {
        req.flash('error_msg', 'Grade not found');
        return res.redirect('/admin/grades');
      }
      if (isNaN(points) || points < 0 || points > rows[0].max_points) {
        req.flash('error_msg', `Points must be between 0 and ${rows[0].max_points}`);
        return res.redirect('/admin/grades');
      }

      await pool.query(
        'UPDATE grades SET points_earned = ?, feedback = ?, grade = ?, grade_points = ? WHERE id = ?',
        [points, feedback || '', letterFor(points, rows[0].max_points), gradePointsFor(points, rows[0].max_points), gradeId]
      );

      req.flash('success_msg', 'Grade updated');
      res.redirect('/admin/grades');
    } catch (error) {
      console.error('Update grade error:', error);
      req.flash('error_msg', 'Error updating grade');
      res.redirect('/admin/grades');
    }
  },

  // Password reset page + handler (admin sets a new password for a user)
  async showChangePassword(req, res) {
    try {
      const [rows] = await pool.query('SELECT id, name, email, role_id FROM users WHERE id = ?', [req.params.id]);
      if (!rows.length) {
        req.flash('error_msg', 'User not found');
        return res.redirect('/admin/users');
      }
      res.render('admin/users/change-password', {
        title: 'Reset Password - EduLMS',
        layout: 'layouts/admin-layout',
        currentUser: getUserWithInitials(req.user || {}),
        currentPage: 'users',
        user: rows[0],
        pageTitle: 'Reset Password',
        breadcrumbs: [
          { title: 'Users', url: '/admin/users' },
          { title: rows[0].name, url: `/admin/users/${rows[0].id}` },
          { title: 'Reset Password', active: true }]
      });
    } catch (error) {
      console.error('Show change password error:', error);
      req.flash('error_msg', 'Error loading reset form');
      res.redirect('/admin/users');
    }
  },

  async changePassword(req, res) {
    try {
      const { id } = req.params;
      const { password, confirmPassword } = req.body;

      const [rows] = await pool.query('SELECT id, name FROM users WHERE id = ?', [id]);
      if (!rows.length) {
        req.flash('error_msg', 'User not found');
        return res.redirect('/admin/users');
      }

      if (!password || password.length < 8) {
        req.flash('error_msg', 'Password must be at least 8 characters');
        return res.redirect(`/admin/users/${id}/change-password`);
      }
      if (password !== confirmPassword) {
        req.flash('error_msg', 'Passwords do not match');
        return res.redirect(`/admin/users/${id}/change-password`);
      }

      const hash = await bcrypt.hash(password, 10);
      await pool.query('UPDATE users SET password = ? WHERE id = ?', [hash, id]);

      req.flash('success_msg', `Password reset for ${rows[0].name}`);
      res.redirect(`/admin/users/${id}/edit`);
    } catch (error) {
      console.error('Change password error:', error);
      req.flash('error_msg', 'Error resetting password');
      res.redirect(`/admin/users/${req.params.id}/change-password`);
    }
  },

  // JSON active/inactive toggle
  async toggleUserStatus(req, res) {
    try {
      const { id } = req.params;
      const { status } = req.body || {};

      if (!['active', 'inactive'].includes(status)) {
        return res.status(400).json({ success: false, message: 'Invalid status' });
      }

      if (Number(id) === Number(req.user.id)) {
        return res.status(400).json({ success: false, message: 'You cannot change your own account status' });
      }

      const [rows] = await pool.query('SELECT id FROM users WHERE id = ?', [id]);
      if (!rows.length) {
        return res.status(404).json({ success: false, message: 'User not found' });
      }

      await pool.query('UPDATE users SET status = ?, is_active = ? WHERE id = ?',
        [status, status === 'active' ? 1 : 0, id]);

      res.json({ success: true, status });
    } catch (error) {
      console.error('Toggle user status error:', error);
      res.status(500).json({ success: false, message: 'Error updating status' });
    }
  },

  // Lightweight health probe for the admin dashboard indicator
  async healthCheck(req, res) {
    try {
      await pool.query('SELECT 1');
      res.json({
        success: true,
        status: 'healthy',
        database: 'connected',
        timestamp: new Date().toISOString(),
        uptime: Math.round(process.uptime())
      });
    } catch (error) {
      res.json({
        success: false,
        status: 'unhealthy',
        database: 'disconnected',
        timestamp: new Date().toISOString()
      });
    }
  },

  // View Self Profile
  viewProfile: async (req, res) => {
    try {
      const adminId = req.user.id;
      const [rows] = await pool.query(
        `SELECT u.*, r.name as role_name 
         FROM users u 
         JOIN roles r ON u.role_id = r.id 
         WHERE u.id = ?`,
        [adminId]
      );

      if (rows.length === 0) {
        req.flash('error', 'Profile not found');
        return res.redirect('/admin/dashboard');
      }

      const user = rows[0];
      user.initials = Helpers.generateInitials(user);

      const [activityRows] = await pool.execute(`
        SELECT action, table_name, record_id, details, created_at
        FROM audit_logs
        WHERE user_id = ?
        ORDER BY created_at DESC
        LIMIT 8
      `, [adminId]);

      res.render('admin/profile/view', {
        title: 'My Profile - EduLMS Admin',
        user,
        currentPage: 'profile',
        recentActivity: activityRows || []
      });
    } catch (error) {
      console.error('Error viewing admin profile:', error);
      req.flash('error', 'Could not load profile');
      res.redirect('/admin/dashboard');
    }
  }
};

module.exports = AdminController;
const passport = require('passport');
const bcrypt = require('bcryptjs'); // CHANGED: Use bcryptjs for consistency
const User = require('../../models/User');
const crypto = require('crypto');
const SystemSetting = require('../../models/SystemSetting');
const emailService = require('../../services/emailService');

// Verification tokens live in system_settings (key: email_verification:<token>)
// with a 24h expiry, mirroring the password-reset pattern
const VERIFY_TTL_MS = 24 * 60 * 60 * 1000;

const createVerificationToken = async (user) => {
  const token = crypto.randomBytes(32).toString('hex');
  await SystemSetting.set(
    `email_verification:${token}`,
    JSON.stringify({ userId: user.id, email: user.email, expiresAt: Date.now() + VERIFY_TTL_MS })
  );
  return token;
};

const sendVerificationEmail = async (user, role, token) => {
  const link = `${process.env.APP_URL || 'http://localhost:3000'}/auth/verify-email/${token}`;
  console.log(`Email verification link for ${user.email}: ${link}`);
  try {
    await emailService.sendWelcomeEmail({ name: user.name, email: user.email, role }, link);
  } catch (mailError) {
    console.error('Verification email failed:', mailError.message);
  }
};

const authController = {
  // Show login page
  showLogin: (req, res) => {
    res.render('auth/login', {
      title: 'Login - EduLMS'
    });
  },

  // Show register page
  showRegister: (req, res) => {
    res.render('auth/register', {
      title: 'Register - EduLMS'
    });
  },

  // Handle user registration - REMOVED PASSWORD HASHING (let User model handle it)
  register: async (req, res) => {
    try {
      const { first_name, last_name, email, password, phone } = req.body;

      // Check if user already exists
      const existingUser = await User.findByEmail(email);
      if (existingUser) {
        req.flash('error_msg', 'Email is already registered');
        req.flash('oldInput', { ...req.body, password: undefined });
        return res.redirect('/auth/register');
      }

      // Combine first_name and last_name into a single name field
      const name = `${first_name} ${last_name}`.trim();

      // Create user with PLAIN password - User.create() handles hashing.
      // role_id 2 is the student role (see config/database.js seed data);
      // 3 is instructor, so a self-registered account must use 2.
      const userData = {
        name,
        email,
        password: password,
        phone: phone || null,
        role_id: 2, // student
        email_verified: false
      };

      // Create user - User.create() will handle password hashing internally
      const userId = await User.create(userData);

      // Welcome email with a verification link (login is not gated on it; the
      // email service degrades gracefully when SMTP is not configured)
      const verifyToken = await createVerificationToken({ id: userId, email });
      await sendVerificationEmail({ id: userId, name, email }, 'student', verifyToken);

      // New students join a currently open cohort window automatically
      const cohortService = require('../../services/cohortService');
      await cohortService.assignOpenCohort(userId);

      req.flash('success_msg', 'Registration successful! You can now login — check your email to verify your address.');
      res.redirect('/auth/login');

    } catch (error) {
      console.error('Registration error:', error);
      req.flash('error_msg', error.message || 'Registration failed. Please try again.');
      req.flash('oldInput', { ...req.body, password: undefined });
      res.redirect('/auth/register');
    }
  },

  // Handle user login (Passport handles the password comparison)
  login: (req, res, next) => {
    console.log('Login attempt for:', req.body.email);

    passport.authenticate('local', (err, user, info) => {
      if (err) {
        console.error('Passport authentication error:', err);
        req.flash('error_msg', 'Authentication error. Please try again.');
        return res.redirect('/auth/login');
      }

      if (!user) {
        console.log('Authentication failed - no user returned');
        const errorMessage = req.flash('error_msg')[0] || 'Invalid email or password';
        req.flash('error_msg', errorMessage);
        req.flash('oldInput', { email: req.body.email });
        return res.redirect('/auth/login');
      }

      // Rotate the session id on login (session fixation defence): regenerate FIRST,
      // then establish the login inside the new session (regenerating after
      // req.logIn would wipe the passport data).
      req.session.regenerate((regenerateErr) => {
        if (regenerateErr) {
          console.error('Session regeneration error:', regenerateErr);
          req.flash('error_msg', 'Login failed. Please try again.');
          return res.redirect('/auth/login');
        }

        req.logIn(user, (loginErr) => {
          if (loginErr) {
            console.error('Login session error:', loginErr);
            req.flash('error_msg', 'Login failed. Please try again.');
            return res.redirect('/auth/login');
          }

          console.log('User logged in successfully:', user.email);

          // Redirect based on role
          const redirectPath = getRedirectPath(user.role_id);
          req.flash('success_msg', `Welcome back, ${user.name || user.email}!`);
          return res.redirect(redirectPath);
        });
      });
    })(req, res, next);
  },

  // Handle user logout
  logout: (req, res, next) => {
    req.logout((err) => {
      if (err) {
        console.error('Logout error:', err);
        return next(err);
      }
      // Rotate to a fresh session id: the old one (and its server row) dies,
      // and the goodbye flash lives in the new empty session.
      req.session.regenerate((regenerateErr) => {
        if (regenerateErr) {
          console.error('Session regenerate error:', regenerateErr);
          return res.redirect('/auth/login');
        }
        req.flash('success_msg', 'You have been logged out successfully.');
        res.redirect('/auth/login');
      });
    });
  },

  // Verify email via token (GET /auth/verify-email/:token)
  verifyEmail: async (req, res) => {
    const viewBase = {
      title: 'Verify Email - EduLMS',
      layout: 'layouts/auth-layout',
      pageStyles: ['/css/auth.css'],
      error_msg: [],
      success_msg: []
    };
    try {
      const token = req.params.token || req.query.token || '';
      if (!token) {
        return res.render('auth/verify-email', { ...viewBase, invalid: true, email: '' });
      }

      const record = await SystemSetting.findOne(`email_verification:${token}`);
      let payload = null;
      if (record) {
        try { payload = JSON.parse(record.setting_value); } catch { payload = null; }
      }

      if (!record || !payload || !payload.userId || !payload.expiresAt || payload.expiresAt < Date.now()) {
        if (record) await SystemSetting.delete(`email_verification:${token}`);
        return res.render('auth/verify-email', {
          ...viewBase,
          expired: !!record,
          invalid: !record,
          email: (payload && payload.email) || ''
        });
      }

      await User.verifyEmail(payload.userId);
      await SystemSetting.delete(`email_verification:${token}`);
      return res.render('auth/verify-email', { ...viewBase, verified: true, email: payload.email || '' });
    } catch (error) {
      console.error('Email verification error:', error);
      return res.render('auth/verify-email', { ...viewBase, invalid: true, email: '' });
    }
  },

  // Resend verification email (anti-enumeration: identical answer either way)
  resendVerification: async (req, res) => {
    try {
      const { email } = req.body;
      const genericMessage = 'If that email is registered and unverified, a new verification link is on its way.';

      const user = email ? await User.findByEmail(email) : null;
      if (user && !user.email_verified) {
        const token = await createVerificationToken(user);
        await sendVerificationEmail(user, 'student', token);
      }

      req.flash('success_msg', genericMessage);
      res.redirect('/auth/login');
    } catch (error) {
      console.error('Resend verification error:', error);
      req.flash('error_msg', 'Failed to send verification email. Please try again.');
      res.redirect('/auth/verify-email');
    }
  }
};

// Helper function to determine redirect path based on role.
// Role ids follow config/database.js seed: 1=admin, 2=student, 3=instructor,
// 4=finance_officer.
function getRedirectPath(roleId) {
  switch (parseInt(roleId)) {
    case 1: // Admin
      return '/admin/dashboard';
    case 2: // Student
      return '/student/dashboard';
    case 3: // Instructor
      return '/instructor/dashboard';
    case 4: // Finance officer
      return '/finance/dashboard';
    default:
      return '/dashboard';
  }
}

module.exports = authController;
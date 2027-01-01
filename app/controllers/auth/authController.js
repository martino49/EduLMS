const passport = require('passport');
const bcrypt = require('bcryptjs'); // CHANGED: Use bcryptjs for consistency
const User = require('../../models/User');
const crypto = require('crypto');
const SystemSetting = require('../../models/SystemSetting');
const emailService = require('../../services/emailService');

// Verification codes live in system_settings (key: email_verification_code:<code>)
// with a 24h expiry — 6-digit OTPs instead of links: codes survive
// link-mangling email clients and are easy to retype on a phone
const VERIFY_CODE_TTL_MS = 24 * 60 * 60 * 1000;

const createVerificationCode = async (user) => {
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  await SystemSetting.set(
    `email_verification_code:${code}`,
    JSON.stringify({ userId: user.id, email: user.email, expiresAt: Date.now() + VERIFY_CODE_TTL_MS })
  );
  return code;
};

const sendVerificationEmail = async (user, role, code) => {
  console.log(`Email verification code for ${user.email}: ${code}`);
  try {
    await emailService.sendWelcomeEmail({ name: user.name, email: user.email, role }, code);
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

      // Welcome email with a 6-digit verification code (login is not gated on
      // it; the email service degrades gracefully when SMTP is not configured)
      const verifyCode = await createVerificationCode({ id: userId, email });
      await sendVerificationEmail({ id: userId, name, email }, 'student', verifyCode);

      // New students join a currently open cohort window automatically
      const cohortService = require('../../services/cohortService');
      await cohortService.assignOpenCohort(userId);

      req.flash('success_msg', 'Registration successful! You can now login — check your email for your verification code.');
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
      res.redirect('/auth/login');
      });
    });
  },

  // Verify email via the 6-digit code from the welcome email (POST /auth/verify-email)
  verifyEmail: async (req, res) => {
    const backTo = '/auth/verify-email';
    try {
      const email = String(req.body.email || '').trim().toLowerCase();
      const code = String(req.body.code || '').trim();
      if (!email || !/^\d{6}$/.test(code)) {
        req.flash('error_msg', 'Enter your email and the 6-digit code from your inbox.');
        return res.redirect(backTo);
      }

      const key = `email_verification_code:${code}`;
      const record = await SystemSetting.findOne(key);
      let payload = null;
      if (record) {
        try { payload = JSON.parse(record.setting_value); } catch { payload = null; }
      }

      if (!record || !payload || !payload.userId) {
        req.flash('error_msg', 'Invalid code. Request a new one below.');
        return res.redirect(backTo);
      }

      if (payload.expiresAt < Date.now()) {
        await SystemSetting.delete(key);
        req.flash('error_msg', 'That code expired — request a new one below.');
        return res.redirect(backTo);
      }

      if (String(payload.email || '').toLowerCase() !== email) {
        req.flash('error_msg', 'That code was not issued for this email address.');
        return res.redirect(backTo);
      }

      await User.verifyEmail(payload.userId);
      await SystemSetting.delete(key);

      req.flash('success_msg', 'Email verified successfully! You can now login.');
      res.redirect('/auth/login');
    } catch (error) {
      console.error('Email verification error:', error);
      req.flash('error_msg', 'Email verification failed. Please try again.');
      res.redirect(backTo);
    }
  },

  // Resend verification code (anti-enumeration: identical answer either way)
  resendVerification: async (req, res) => {
    try {
      const { email } = req.body;
      const genericMessage = 'If that email is registered and unverified, a new 6-digit code is on its way.';

      const user = email ? await User.findByEmail(email) : null;
      if (user && !user.email_verified) {
        const code = await createVerificationCode(user);
        await sendVerificationEmail(user, 'student', code);
      }

      // 'success' (not success_msg) so the verify page shows an info alert,
      // not the "Email verified" panel
      req.flash('success', genericMessage);
      res.redirect('/auth/verify-email');
    } catch (error) {
      console.error('Resend verification error:', error);
      req.flash('error_msg', 'Failed to send verification code. Please try again.');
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
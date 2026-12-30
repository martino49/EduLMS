const passport = require('passport');
const bcrypt = require('bcryptjs'); // CHANGED: Use bcryptjs for consistency
const User = require('../../models/User');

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
        email_verified: true // Auto-verify for now
      };

      // Create user - User.create() will handle password hashing internally
      const userId = await User.create(userData);

      // New students join a currently open cohort window automatically
      const { assignOpenCohort } = require('../../services/cohortService');
      await assignOpenCohort(userId);

      req.flash('success_msg', 'Registration successful! You can now login.');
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

  // Verify email (simplified - auto-verify for now)
  verifyEmail: async (req, res) => {
    try {
      const { token } = req.params;
      console.log('Email verification attempt with token:', token);

      // Auto-verify for development
      req.flash('success_msg', 'Email verified successfully! You can now login.');
      res.redirect('/auth/login');

    } catch (error) {
      console.error('Email verification error:', error);
      req.flash('error_msg', 'Email verification failed. Please try again.');
      res.redirect('/auth/login');
    }
  },

  // Resend verification email (simulated)
  resendVerification: async (req, res) => {
    try {
      const { email } = req.body;
      console.log('Resend verification requested for:', email);

      // Simulate email sending
      console.log('Verification email would be sent to:', email);

      req.flash('success_msg', 'Verification email sent! Please check your inbox.');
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
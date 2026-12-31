const crypto = require('crypto');
const User = require('../../models/User');
const emailService = require('../../services/emailService');

// Tokens are stored in system_settings (key: password_reset:<token>) with a
// 1 hour expiry. A real deployment would also mail the link; the email service
// is a no-op until SMTP credentials exist, and the token is logged so local
// development can complete the flow.
const TOKEN_TTL_MS = 60 * 60 * 1000;

const SystemSetting = require('../../models/SystemSetting');

const passwordController = {
  // Show forgot password page
  showForgotPassword: (req, res) => {
    res.render('auth/forgot-password', {
      title: 'Forgot Password - EduLMS',
      error_msg: req.flash('error_msg'),
      success_msg: req.flash('success_msg')
    });
  },

  // Show reset password page
  showResetPassword: (req, res) => {
    // the GET route passes ?token=...
    const token = req.query.token || req.params.token;
    res.render('auth/reset-password', {
      title: 'Reset Password - EduLMS',
      token: token,
      error_msg: req.flash('error_msg'),
      success_msg: req.flash('success_msg')
    });
  },

  // Handle forgot password request
  forgotPassword: async (req, res) => {
    try {
      const { email } = req.body;

      // Always answer the same way so the endpoint can't enumerate accounts
      const genericMessage = 'If an account with that email exists, a password reset link has been sent.';

      const user = await User.findByEmail(email);
      if (!user) {
        req.flash('success_msg', genericMessage);
        return res.redirect('/auth/forgot-password');
      }

      const resetToken = crypto.randomBytes(32).toString('hex');
      await SystemSetting.set(
        `password_reset:${resetToken}`,
        JSON.stringify({ userId: user.id, email: user.email, expiresAt: Date.now() + TOKEN_TTL_MS })
      );

      const resetUrl = `${process.env.APP_URL || 'http://localhost:3000'}/auth/reset-password?token=${resetToken}`;
      console.log(`Password reset link for ${email}: ${resetUrl}`);

      try {
        // the service builds the URL from APP_URL + token; passing the full
        // URL here would double-wrap it into a broken link
        await emailService.sendPasswordResetEmail(user, resetToken);
      } catch (mailError) {
        console.error('Password reset email failed:', mailError.message);
      }

      req.flash('success_msg', genericMessage);
      res.redirect('/auth/forgot-password');

    } catch (error) {
      console.error('Forgot password error:', error);
      req.flash('error_msg', 'Failed to process password reset request. Please try again.');
      res.redirect('/auth/forgot-password');
    }
  },

  // Handle password reset
  resetPassword: async (req, res) => {
    try {
      // the form posts the token as a hidden field (or the URL segment)
      const token = req.body.token || req.query.token || req.params.token;
      const { password } = req.body;
      const confirmation = req.body.confirm_password || req.body.confirmPassword;

      if (!token) {
        req.flash('error_msg', 'Invalid or expired reset link.');
        return res.redirect('/auth/forgot-password');
      }

      if (!password || password !== confirmation) {
        req.flash('error_msg', 'Passwords do not match.');
        return res.redirect(`/auth/reset-password?token=${encodeURIComponent(token)}`);
      }

      if (password.length < 8) {
        req.flash('error_msg', 'Password must be at least 8 characters long.');
        return res.redirect(`/auth/reset-password?token=${encodeURIComponent(token)}`);
      }

      const record = await SystemSetting.findOne(`password_reset:${token}`);
      if (!record) {
        req.flash('error_msg', 'Invalid or expired reset link.');
        return res.redirect('/auth/forgot-password');
      }

      let payload;
      try {
        payload = JSON.parse(record.setting_value);
      } catch {
        payload = null;
      }

      if (!payload || !payload.userId || !payload.expiresAt || payload.expiresAt < Date.now()) {
        await SystemSetting.delete(`password_reset:${token}`);
        req.flash('error_msg', 'Invalid or expired reset link.');
        return res.redirect('/auth/forgot-password');
      }

      await User.changePassword(payload.userId, password);
      await SystemSetting.delete(`password_reset:${token}`);

      req.flash('success_msg', 'Password reset successfully! You can now login with your new password.');
      res.redirect('/auth/login');

    } catch (error) {
      console.error('Reset password error:', error);
      req.flash('error_msg', 'Failed to reset password. Please try again.');
      res.redirect('/auth/forgot-password');
    }
  }
};

module.exports = passwordController;
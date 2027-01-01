const crypto = require('crypto');
const User = require('../../models/User');
const emailService = require('../../services/emailService');

// Code-based reset: a 6-digit OTP stored in system_settings as
// password_reset_code:<code>, 15-minute TTL. Wrong-email submissions are
// counted (max 5) and the endpoint is rate-limited, so 10^6 codes stay safe.
// Until SMTP credentials exist the code is logged so local dev can proceed.
const RESET_CODE_TTL_MS = 15 * 60 * 1000;
const MAX_CODE_ATTEMPTS = 5;

const SystemSetting = require('../../models/SystemSetting');

const generateResetCode = () => String(crypto.randomInt(0, 1000000)).padStart(6, '0');

const passwordController = {
  // Show forgot password page
  showForgotPassword: (req, res) => {
    res.render('auth/forgot-password', {
      title: 'Forgot Password - EduLMS',
      error_msg: req.flash('error_msg'),
      success_msg: req.flash('success_msg')
    });
  },

  // Show reset password page (email + 6-digit code + new password form)
  showResetPassword: (req, res) => {
    res.render('auth/reset-password', {
      title: 'Reset Password - EduLMS',
      email: req.query.email || '',
      error_msg: req.flash('error_msg'),
      success_msg: req.flash('success_msg')
    });
  },

  // Handle forgot password request
  forgotPassword: async (req, res) => {
    try {
      const { email } = req.body;

      // Always answer the same way so the endpoint can't enumerate accounts
      const genericMessage = 'If an account with that email exists, a 6-digit code has been sent. It expires in 15 minutes.';

      const user = await User.findByEmail(email);
      if (user) {
        const code = generateResetCode();
        await SystemSetting.set(
          `password_reset_code:${code}`,
          JSON.stringify({ userId: user.id, email: user.email, expiresAt: Date.now() + RESET_CODE_TTL_MS, attempts: 0 })
        );
        console.log(`Password reset code for ${user.email}: ${code}`);

        try {
          await emailService.sendPasswordResetEmail(user, code);
        } catch (mailError) {
          console.error('Password reset email failed:', mailError.message);
        }
      }

      req.flash('success_msg', genericMessage);
      // Always land on the code page (no email pre-fill) so the redirect
      // itself can't leak whether the account exists
      res.redirect('/auth/reset-password');

    } catch (error) {
      console.error('Forgot password error:', error);
      req.flash('error_msg', 'Failed to process password reset request. Please try again.');
      res.redirect('/auth/forgot-password');
    }
  },

  // Handle password reset with email + 6-digit code
  resetPassword: async (req, res) => {
    const backTo = '/auth/reset-password';
    try {
      const email = String(req.body.email || '').trim().toLowerCase();
      const code = String(req.body.code || '').trim();
      const { password } = req.body;
      const confirmation = req.body.confirm_password || req.body.confirmPassword;

      if (!email || !/^\d{6}$/.test(code)) {
        req.flash('error_msg', 'Enter your registered email and the 6-digit code from your inbox.');
        return res.redirect(backTo);
      }

      if (!password || password !== confirmation) {
        req.flash('error_msg', 'Passwords do not match.');
        return res.redirect(backTo);
      }

      if (password.length < 8) {
        req.flash('error_msg', 'Password must be at least 8 characters long.');
        return res.redirect(backTo);
      }

      const key = `password_reset_code:${code}`;
      const record = await SystemSetting.findOne(key);
      if (!record) {
        req.flash('error_msg', 'Invalid or expired code. Request a new one.');
        return res.redirect(backTo);
      }

      let payload = null;
      try {
        payload = JSON.parse(record.setting_value);
      } catch {
        payload = null;
      }

      if (!payload || !payload.userId) {
        await SystemSetting.delete(key);
        req.flash('error_msg', 'Invalid or expired code. Request a new one.');
        return res.redirect(backTo);
      }

      if (payload.expiresAt < Date.now()) {
        await SystemSetting.delete(key);
        req.flash('error_msg', 'That code expired — request a new one.');
        return res.redirect(backTo);
      }

      if (String(payload.email || '').toLowerCase() !== email) {
        // Wrong email for this code: count the attempt, burn the code after 5
        const attempts = Number(payload.attempts || 0) + 1;
        if (attempts >= MAX_CODE_ATTEMPTS) {
          await SystemSetting.delete(key);
          req.flash('error_msg', 'Too many attempts — request a new code.');
        } else {
          payload.attempts = attempts;
          await SystemSetting.set(key, JSON.stringify(payload));
          req.flash('error_msg', 'That code was not issued for this email address.');
        }
        return res.redirect(backTo);
      }

      await User.changePassword(payload.userId, password);
      await SystemSetting.delete(key);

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
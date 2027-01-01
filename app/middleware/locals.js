// middleware/locals.js
const { ROLES } = require('../../config/constants');

module.exports = async function (req, res, next) {
  // 1. User Auth Data
  res.locals.user = req.user || null;
  res.locals.currentUser = req.user || null;

  // 2. Flash Messages (Unified) — both key styles (_msg suffix and bare) are
  // exposed as individual locals (the flash partial reads them directly) and
  // merged into res.locals.messages for templates that use the object.
  res.locals.success_msg = req.flash ? req.flash('success_msg') : [];
  res.locals.error_msg = req.flash ? req.flash('error_msg') : [];
  res.locals.error = req.flash ? req.flash('error') : [];
  res.locals.success = req.flash ? req.flash('success') : [];
  res.locals.warning = req.flash ? req.flash('warning') : [];
  res.locals.info = req.flash ? req.flash('info') : [];

  res.locals.messages = {
    success: res.locals.success_msg.concat(res.locals.success),
    error: res.locals.error_msg.concat(res.locals.error),
    warning: res.locals.warning,
    info: res.locals.info
  };

  res.locals.oldInput = req.flash ? (req.flash('oldInput')[0] || {}) : {};

  // 3. View State & Metadata
  res.locals.currentPath = req.path;
  res.locals.currentPage = '';
  res.locals.pageTitle = '';
  res.locals.title = res.locals.pageTitle || 'EduLMS';
  res.locals.pageStyles = [];
  res.locals.pageScripts = [];
  res.locals.breadcrumbs = [];
  res.locals.headerActions = [];
  res.locals.unreadNotifications = 0;
  if (req.user && req.user.id) {
    try {
      const db = require('../../config/database');
      const rows = await db.query(
        "SELECT COUNT(*) as n FROM notifications WHERE user_id = ? AND status = 'unread'",
        [req.user.id]
      );
      res.locals.unreadNotifications = rows && rows[0] ? Number(rows[0].n) : 0;
    } catch (e) {
      res.locals.unreadNotifications = 0;
    }
  }

  // 4. App Info
  res.locals.app_name = process.env.SITE_NAME || 'EduLMS';
  res.locals.currentYear = new Date().getFullYear();
  res.locals.app_version = process.env.APP_VERSION || '1.0.0';
  res.locals.app_env = process.env.NODE_ENV || 'development';

  // 4b. Shared view helpers (views call these during render)
  // Stored-file href: blob URLs pass through as-is; local references
  // ('uploads/materials/x.pdf' or '/uploads/...') get a leading slash.
  res.locals.fileHref = (ref) => {
    if (!ref) return '';
    const s = String(ref);
    if (/^https?:\/\//i.test(s)) return s;
    return s.startsWith('/') ? s : '/' + s;
  };
  res.locals.getPaymentMethodIcon = (method) => {
    const icons = {
      mpesa: 'mobile-alt',
      'm-pesa': 'mobile-alt',
      card: 'credit-card',
      cash: 'money-bill-wave',
      bank: 'university',
      bank_transfer: 'university'
    };
    return icons[String(method || '').toLowerCase()] || 'money-check';
  };
  res.locals.formatDate = (value) => {
    if (!value) return '-';
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return '-';
    return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
  };
  res.locals.formatTime = (value) => {
    if (!value) return '';
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  };
  res.locals.formatCurrency = (amount) => {
    const value = Number(amount);
    if (!Number.isFinite(value)) return '-';
    return `KES ${value.toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  };
  res.locals.getStatusColor = (status) => {
    const colors = {
      active: 'success',
      completed: 'success',
      published: 'success',
      paid: 'success',
      inactive: 'secondary',
      archived: 'secondary',
      draft: 'warning',
      pending: 'warning',
      processing: 'warning',
      failed: 'danger',
      cancelled: 'danger',
      dropped: 'danger',
      overdue: 'danger'
    };
    return colors[String(status || '').toLowerCase()] || 'primary';
  };
  res.locals.getPaymentStatusBadge = (status) => {
    const color = res.locals.getStatusColor(status);
    return `bg-${color}`;
  };
  res.locals.getPaymentStatusIcon = (status) => {
    const icons = {
      completed: 'check-circle',
      pending: 'clock',
      failed: 'times-circle'
    };
    return icons[String(status || '').toLowerCase()] || 'question-circle';
  };
  res.locals.getPaymentStatusLabel = (status) =>
    String(status || 'unknown').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

  // 5. Cache Control for Auth Routes (Prevent "White Page Cache")
  if (req.path.startsWith('/auth')) {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');
  }

  // 6. Automatic Layout Selection based on Role
  if (req.user && req.user.role_name) {
    const role = req.user.role_name.toLowerCase();
    switch (role) {
      case ROLES.ADMIN:
        res.locals.layout = 'layouts/admin-layout';
        break;
      case ROLES.STUDENT:
        res.locals.layout = 'layouts/student-layout';
        break;
      case ROLES.INSTRUCTOR:
        res.locals.layout = 'layouts/instructor-layout';
        break;
      case ROLES.FINANCE_OFFICER:
        res.locals.layout = 'layouts/finance-layout';
        break;
      default:
        res.locals.layout = 'layouts/layout';
    }
  } else {
    res.locals.layout = 'layouts/layout';
  }

  next();
};
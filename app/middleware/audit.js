// Central audit logger — records every state-changing request
// (POST/PUT/PATCH/DELETE) with the client IP, user agent and a derived
// module name. This is the fingerprinting source for the audit log page
// and the CSV export. Fire-and-forget: never blocks or fails a request.
const { pool } = require('../../config/database');

const MODULE_MAP = {
  users: 'users', courses: 'courses', enrollments: 'enrollments',
  assignments: 'assignments', submissions: 'submissions', grades: 'grades',
  payments: 'payments', fees: 'billing', 'fee-structure': 'fee-structures',
  invoices: 'invoices', plans: 'payment-plans', expenses: 'expenses',
  reminders: 'reminders', aging: 'aging-report', 'reports-aging': 'aging-report',
  'revenue-reports': 'revenue-reports', 'mpesa-logs': 'mpesa-logs',
  reports: 'reports', certificates: 'certificates', announcements: 'announcements',
  export: 'export-center', waivers: 'waivers', cohorts: 'cohorts',
  departments: 'departments', programs: 'programs', students: 'students',
  settings: 'settings', 'system-health': 'system-health', backup: 'backup',
  'audit-logs': 'audit-logs', timetable: 'timetable', attendance: 'attendance',
  analytics: 'analytics', gradebook: 'gradebook', rubrics: 'rubrics',
  materials: 'materials', profile: 'profile', notifications: 'notifications',
  communication: 'messages', calendar: 'calendar', 'id-card': 'id-card',
  dashboard: 'dashboard', overview: 'finance-overview', system: 'system',
  auth: 'auth', finance: 'finance', academics: 'academics', library: 'library'
};

const PRETTIFY = (s) => String(s).replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

// Last known module segment wins: /admin/finance/payments → Payments,
// /admin/system/audit-logs/clear → Audit Logs, /student/courses/5/enroll → Courses
function derive(pathname) {
  const segs = String(pathname || '').split('/').filter(Boolean);
  let module = null;
  let table = null;
  for (const seg of segs) {
    const key = seg.toLowerCase();
    if (MODULE_MAP[key]) {
      module = PRETTIFY(MODULE_MAP[key]);
      table = MODULE_MAP[key];
    }
  }
  if (!module) {
    const skip = ['admin', 'student', 'instructor', 'finance', 'system'];
    const body = segs.filter(s => !skip.includes(s.toLowerCase()));
    const fb = (body[0] || segs[0] || 'app').toLowerCase().replace(/-/g, '_');
    module = PRETTIFY(fb);
    table = fb;
  }
  return { module, table };
}

function actionFor(method, pathname) {
  const m = String(method || '').toUpperCase();
  if (m === 'DELETE') return 'DELETE';
  if (m === 'PUT' || m === 'PATCH') return 'UPDATE';
  if (/\/(delete|clear|remove)(\/|$)/.test(pathname)) return 'DELETE';
  return 'CREATE';
}

function clientIp(req) {
  const xff = (req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  const raw = req.ip || xff || (req.socket && req.socket.remoteAddress) || '';
  return String(raw).replace(/^::ffff:/, '');
}

module.exports = function auditMiddleware(req, res, next) {
  const method = req.method;
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) return next();

  const path = (req.path || req.originalUrl.split('?')[0]);
  // Auth flows are logged by the auth layer; provider callbacks and
  // mark-as-read noise are excluded.
  if (/^\/auth(\/|$)/.test(path)) return next();
  if (path === '/payments/mpesa-callback') return next();
  if (/\/read$/.test(path)) return next();

  const { module, table } = derive(path);
  const action = actionFor(method, path);
  const recordId = /^\d+$/.test(String((req.params && req.params.id) || '')) ? Number(req.params.id) : null;
  const ip = clientIp(req) || null;
  const ua = String(req.headers['user-agent'] || '').slice(0, 500) || null;
  const userId = req.user && req.user.id ? req.user.id : null;
  const originalUrl = req.originalUrl;

  res.on('finish', () => {
    const details = JSON.stringify({ method, path: originalUrl, status: res.statusCode });
    pool.query(
      `INSERT INTO audit_logs (user_id, action, table_name, record_id, module, details, ip_address, user_agent)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [userId, action, table, recordId, module, details, ip, ua]
    ).catch((e) => console.error('Audit middleware error:', e.message));
  });

  next();
};
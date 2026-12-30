const { pool: db } = require('../../../config/database');
const fs = require('fs');
const FinanceOfficer = require('../../models/FinanceOfficer');
const User = require('../../models/User');
const reportService = require('../../services/reportService');
const pdfService = require('../../services/pdfService');
const { Helpers } = require('../../utils');
const { ROLES, FEE_TYPES } = require('../../../config/constants');

const REPORT_TYPES = [
  { value: 'revenue_summary', label: 'Revenue Summary' },
  { value: 'fee_collection', label: 'Fee Collection' },
  { value: 'outstanding_fees', label: 'Outstanding Fees' },
  { value: 'payment_methods', label: 'Payment Methods' }
];

const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const renderReportsForm = async (req, res, oldFilters = {}) => {
  let departments = [];
  let academicYears = [];
  let semesters = [];
  try {
    const [deptRows, yearRows, semRows] = await Promise.all([
      db.query(`SELECT DISTINCT department FROM courses WHERE department IS NOT NULL AND department <> '' ORDER BY department`).then(([r]) => r),
      db.query(`SELECT DISTINCT academic_year FROM fee_structures WHERE academic_year IS NOT NULL ORDER BY academic_year DESC`).then(([r]) => r),
      db.query(`SELECT DISTINCT semester FROM fee_structures WHERE semester IS NOT NULL ORDER BY semester`).then(([r]) => r)
    ]);
    departments = deptRows.map(row => row.department);
    academicYears = yearRows.map(row => row.academic_year);
    semesters = semRows.map(row => row.semester);
  } catch (error) {
    console.error('Report filter options error:', error.message);
  }
  // Revenue charts (monthly trend + per-department split)
  let monthly = [];
  let byDept = [];
  try {
    const [mRows, dRows] = await Promise.all([
      db.query(`
        SELECT DATE_FORMAT(payment_date, '%Y-%m') as ym, SUM(amount) as total, COUNT(*) as n
        FROM payments
        WHERE status = 'completed' AND payment_date IS NOT NULL
        GROUP BY ym ORDER BY ym DESC LIMIT 6
      `).then(([r]) => r),
      db.query(`
        SELECT COALESCE(fs.department, 'Global / unassigned') as department,
               SUM(p.amount) as total, COUNT(*) as n
        FROM payments p
        LEFT JOIN fee_structures fs ON p.fee_structure_id = fs.id
        WHERE p.status = 'completed'
        GROUP BY fs.department
        ORDER BY total DESC LIMIT 8
      `).then(([r]) => r)
    ]);
    monthly = (mRows || []).slice().reverse();
    byDept = dRows || [];
  } catch { /* charts are optional */ }

  res.render('finance/reports/export', {
    title: 'Generate Reports - EduLMS',
    layout: 'layouts/finance-layout',
    reportTypes: REPORT_TYPES,
    feeTypes: Object.values(FEE_TYPES),
    departments,
    academicYears,
    semesters,
    today: localToday(),
    oldFilters,
    monthly,
    byDept,
    currentPage: 'reports'
  });
};

// The finance templates render payments as payment.student.user.* and use
// camelCase field names (the older mongoose-shaped data). Flat SQL rows get
// that shape here so the views don't need rewriting.
const shapePayment = (payment) => ({
  ...payment,
  id: payment.id,
  amount: payment.amount,
  status: payment.status,
  paymentMethod: payment.payment_method,
  phoneNumber: payment.payer_phone,
  reference: payment.transaction_reference || payment.mpesa_receipt,
  transactionId: payment.mpesa_receipt || payment.transaction_reference,
  mpesaReceiptNumber: payment.mpesa_receipt,
  createdAt: payment.created_at,
  paidAt: payment.payment_date || payment.verified_at,
  isLate: false,
  student: {
    id: payment.student_id,
    name: payment.student_name,
    user: {
      firstName: payment.student_name,
      lastName: '',
      email: payment.student_email || '',
      avatar: null
    }
  }
});

// Per-student outstanding balances using the same rules as the student portal:
// active global fees + department-matched fees − allocated/unallocated completed
// payments − active waivers. Returned sorted by balance desc; zero balances dropped.
const computeOutstanding = async () => {
  const [rows] = await db.query(`
    SELECT u.id, u.name, u.student_id, u.email,
           fs.id as fee_id, fs.name as fee_name, fs.amount, fs.due_date,
           COALESCE(pay.paid_total, 0) as paid_total,
           (SELECT COALESCE(SUM(p2.amount), 0) FROM payments p2
             WHERE p2.student_id = u.id AND p2.status = 'completed' AND p2.fee_structure_id IS NULL) as unallocated,
           (SELECT COALESCE(SUM(w.amount), 0) FROM waivers w
             WHERE w.student_id = u.id AND w.status = 'active') as waivers
    FROM users u
    JOIN fee_structures fs
      ON fs.is_active = 1
     AND (fs.department IS NULL OR fs.department = '' OR EXISTS (
           SELECT 1 FROM enrollments e2
           JOIN courses c2 ON e2.course_id = c2.id
           WHERE e2.student_id = u.id AND c2.department = fs.department))
    LEFT JOIN (
      SELECT student_id, fee_structure_id, SUM(amount) as paid_total
      FROM payments
      WHERE status = 'completed' AND fee_structure_id IS NOT NULL
      GROUP BY student_id, fee_structure_id
    ) pay ON pay.student_id = u.id AND pay.fee_structure_id = fs.id
    WHERE u.role_id = 2 AND u.is_active = 1
  `);
  const byStudent = new Map();
  for (const r of rows) {
    if (!byStudent.has(r.id)) {
      byStudent.set(r.id, {
        id: r.id, name: r.name, student_id: r.student_id, email: r.email,
        totalDue: 0, paidAllocated: 0,
        unallocated: Number(r.unallocated || 0),
        waivers: Number(r.waivers || 0),
        oldestAgeDays: null
      });
    }
    const s = byStudent.get(r.id);
    const amount = Number(r.amount || 0);
    const paid = Number(r.paid_total || 0);
    s.totalDue += amount;
    s.paidAllocated += paid;
    if (amount - paid > 0 && r.due_date) {
      const age = Math.floor((Date.now() - new Date(r.due_date).getTime()) / 86400000);
      if (s.oldestAgeDays === null || age > s.oldestAgeDays) s.oldestAgeDays = age;
    }
  }
  const result = [];
  for (const s of byStudent.values()) {
    const balance = Math.max(0, s.totalDue - s.paidAllocated - s.unallocated - s.waivers);
    if (balance <= 0) continue;
    result.push({ ...s, balance, ageDays: s.oldestAgeDays });
  }
  return result.sort((a, b) => b.balance - a.balance);
};

const agingBucket = (days) => {
  if (days === null || days === undefined) return 'unknown';
  if (days <= 30) return '0-30';
  if (days <= 60) return '31-60';
  if (days <= 90) return '61-90';
  return '90+';
};

// Quote-aware single-line CSV parser
const parseCsvLine = (line) => {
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

const financeController = {
// Finance dashboard
  dashboard: async (req, res) => {
    const timeframe = req.query.timeframe || 'month';
    try {
      const [financialOverview, recentPayments, feeStructures, outstandingSummary] = await Promise.all([
        FinanceOfficer.getFinancialOverview(timeframe),
        db.query(`
          SELECT
            p.*,
            u.name as student_name,
            u.student_id,
            fs.name as fee_name,
            fs.fee_type
          FROM payments p
          JOIN users u ON p.student_id = u.id
          LEFT JOIN fee_structures fs ON p.fee_structure_id = fs.id
          ORDER BY p.created_at DESC
          LIMIT 10
        `).then(([r]) => r),
        FinanceOfficer.getFeeStructures({ is_active: 1 }, 1, 5),
        db.query(`
          SELECT
            COUNT(DISTINCT u.id) as students_with_balance,
            SUM(fs.amount) as total_fees_due,
            COALESCE(SUM(CASE WHEN p.status = 'completed' THEN p.amount ELSE 0 END), 0) as total_collected,
            (SUM(fs.amount) - COALESCE(SUM(CASE WHEN p.status = 'completed' THEN p.amount ELSE 0 END), 0)) as total_outstanding
          FROM users u
          CROSS JOIN fee_structures fs
          LEFT JOIN payments p ON u.id = p.student_id AND p.fee_structure_id = fs.id
          WHERE u.role_id = (SELECT id FROM roles WHERE name = 'student')
            AND u.is_active = 1
            AND fs.is_active = 1
        `).then(([r]) => r)
      ]);

      // The dashboard template expects revenue buckets and chart series
      const summary = (financialOverview.summary && financialOverview.summary[0]) || {};
      const trends = financialOverview.paymentTrends || [];
      const revenue = {
        today: Number(summary.recent_revenue || 0),
        week: 0,
        month: Number(summary.total_revenue || 0),
        total: Number(summary.total_revenue || 0)
      };
      const weekRows = trends.filter((row) => {
        const date = new Date(row.date || row.day || row.created_at);
        return !Number.isNaN(date.getTime()) && date >= new Date(Date.now() - 7 * 86400000);
      });
      revenue.week = weekRows.reduce((sum, row) => sum + Number(row.revenue || row.amount || row.total || 0), 0);

      const paymentStats = {
        labels: trends.map((row) => Helpers.formatDate(row.date || row.day || row.created_at)),
        revenue: trends.map((row) => Number(row.revenue || row.amount || row.total || 0)),
        counts: trends.map((row) => Number(row.count || row.transactions || row.transaction_count || 0))
      };
      const paymentMethods = (financialOverview.feeTypeSummary || []).map((row) => ({
        label: row.payment_method || row.fee_type || 'other',
        value: Number(row.count || row.total || row.amount || 0)
      }));

      // count of payments still awaiting action (dashboard quick link)
      const [pendingPaymentsResult] = await db.query(
        "SELECT COUNT(*) as count FROM payments WHERE status = 'pending'"
      );
      const pendingPayments = pendingPaymentsResult[0].count;

      // students with the largest outstanding balances (dashboard list)
      const [outstandingFeesResult] = await db.query(`
        SELECT
          u.id as student_id,
          u.name as student_name,
          u.student_id as student_number,
          u.email,
          COALESCE(SUM(fs.amount), 0) as total_due,
          COALESCE(SUM(CASE WHEN p.status = 'completed' THEN p.amount ELSE 0 END), 0) as total_paid,
          COALESCE(SUM(fs.amount), 0) - COALESCE(SUM(CASE WHEN p.status = 'completed' THEN p.amount ELSE 0 END), 0) as feeBalance
        FROM users u
        CROSS JOIN fee_structures fs
        LEFT JOIN payments p ON u.id = p.student_id AND p.fee_structure_id = fs.id
        WHERE u.role_id = (SELECT id FROM roles WHERE name = 'student')
          AND u.is_active = 1
          AND fs.is_active = 1
        GROUP BY u.id, u.name, u.student_id, u.email
        HAVING feeBalance > 0
        ORDER BY feeBalance DESC
        LIMIT 5
      `);
      // the template expects student.user.* and student.studentId
      const outstandingFees = outstandingFeesResult.map((row) => ({
        ...row,
        studentId: row.student_number,
        program: row.department || '-',
        user: { firstName: row.student_name, lastName: '', email: row.email || '' }
      }));

      res.render('finance/dashboard', {
        title: 'Finance Dashboard - EduLMS',
        layout: 'layouts/finance-layout',
        financialOverview,
        recentPayments: recentPayments.map(shapePayment),
        feeStructures: feeStructures.feeStructures,
        outstandingSummary: outstandingSummary[0] || {},
        timeframe,
        revenue,
        paymentStats,
        paymentMethods,
        pendingPayments,
        outstandingFees,
        currentPage: 'dashboard'
      });
    } catch (error) {
      console.error('Finance dashboard error:', error);
      req.flash('error_msg', 'Error loading dashboard');
      res.render('finance/dashboard', {
        title: 'Finance Dashboard - EduLMS',
        layout: 'layouts/finance-layout',
        financialOverview: {},
        recentPayments: [],
        feeStructures: [],
        outstandingSummary: {},
        revenue: { today: 0, week: 0, month: 0, total: 0 },
        paymentStats: { labels: [], revenue: [], counts: [] },
        paymentMethods: [],
        pendingPayments: 0,
        outstandingFees: [],
        timeframe,
        currentPage: 'dashboard'
      });
    }
  },

  // Payment records
  paymentRecords: async (req, res) => {
    try {
      const page = parseInt(req.query.page) || 1;
      const limit = parseInt(req.query.limit) || 20;
      const status = req.query.status || '';
      const payment_method = req.query.payment_method || '';
      const fee_type = req.query.fee_type || '';
      const start_date = req.query.start_date || '';
      const end_date = req.query.end_date || '';
      const search = req.query.search || '';

      let query = `
        SELECT 
          p.*,
          u.name as student_name,
          u.student_id,
          u.email as student_email,
          fs.name as fee_name,
          fs.fee_type,
          verifier.name as verified_by_name,
          CASE 
            WHEN p.status = 'completed' THEN 'success'
            WHEN p.status = 'pending' THEN 'warning'
            WHEN p.status = 'failed' THEN 'danger'
            ELSE 'secondary'
          END as status_class
        FROM payments p
        JOIN users u ON p.student_id = u.id
        LEFT JOIN fee_structures fs ON p.fee_structure_id = fs.id
        LEFT JOIN users verifier ON p.verified_by = verifier.id
      `;

      let countQuery = `SELECT COUNT(*) as total FROM payments p JOIN users u ON p.student_id = u.id LEFT JOIN fee_structures fs ON p.fee_structure_id = fs.id`;
      const params = [];
      const whereConditions = [];

      // Apply filters
      if (status) {
        whereConditions.push('p.status = ?');
        params.push(status);
      }

      if (payment_method) {
        whereConditions.push('p.payment_method = ?');
        params.push(payment_method);
      }

      if (fee_type) {
        whereConditions.push('fs.fee_type = ?');
        params.push(fee_type);
      }

      if (start_date) {
        whereConditions.push('DATE(p.created_at) >= ?');
        params.push(start_date);
      }

      if (end_date) {
        whereConditions.push('DATE(p.created_at) <= ?');
        params.push(end_date);
      }

      if (search) {
        whereConditions.push('(u.name LIKE ? OR u.student_id LIKE ? OR u.email LIKE ? OR p.mpesa_receipt LIKE ?)');
        params.push(`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`);
      }

      // Build WHERE clause
      if (whereConditions.length > 0) {
        const whereClause = ' WHERE ' + whereConditions.join(' AND ');
        query += whereClause;
        countQuery += whereClause;
      }

      query += ` ORDER BY p.created_at DESC LIMIT ? OFFSET ?`;
      params.push(limit, (page - 1) * limit);

      const [payments, countResult] = await Promise.all([
        db.query(query, params).then(([r]) => r),
        db.query(countQuery, params.slice(0, -2)).then(([r]) => r)
      ]);

      // Get payment summary (mirrors the main query's joins so filter conditions resolve)
      const [summary] = await db.query(`
        SELECT 
          p.status,
          COUNT(*) as count,
          SUM(p.amount) as total_amount
        FROM payments p
        JOIN users u ON p.student_id = u.id
        LEFT JOIN fee_structures fs ON p.fee_structure_id = fs.id
        LEFT JOIN users verifier ON p.verified_by = verifier.id
        ${whereConditions.length > 0 ? 'WHERE ' + whereConditions.join(' AND ') : ''}
        GROUP BY p.status
      `, params.slice(0, -2));

      res.render('finance/payments/records', {
        title: 'Payment Records - EduLMS',
        layout: 'layouts/finance-layout',
        payments: payments.map(shapePayment),
        total: countResult[0].total,
        limit,
        pagination: {
          current: page,
          pages: Math.max(1, Math.ceil(countResult[0].total / limit)),
          total: countResult[0].total
        },
        filters: { status, payment_method, fee_type, start_date, end_date, search },
        summary,
        currentPage: 'payments'
      });
    } catch (error) {
      console.error('Payment records error:', error);
      req.flash('error_msg', 'Error loading payment records');
      res.render('finance/payments/records', {
        title: 'Payment Records - EduLMS',
        layout: 'layouts/finance-layout',
        payments: [],
        pagination: { current: 1, pages: 0, total: 0 },
        filters: {},
        summary: [],
        currentPage: 'payments'
      });
    }
  },

  // Pending payments
  pendingPayments: async (req, res) => {
    try {
      const page = parseInt(req.query.page) || 1;
      const limit = parseInt(req.query.limit) || 20;

      const [payments, countResult] = await Promise.all([
        db.query(`
          SELECT 
            p.*,
            u.name as student_name,
            u.student_id,
            u.email as student_email,
            fs.name as fee_name,
            fs.fee_type,
            TIMESTAMPDIFF(HOUR, p.created_at, NOW()) as hours_pending
          FROM payments p
          JOIN users u ON p.student_id = u.id
          LEFT JOIN fee_structures fs ON p.fee_structure_id = fs.id
          WHERE p.status = 'pending'
          ORDER BY p.created_at ASC
          LIMIT ? OFFSET ?
        `, [limit, (page - 1) * limit]).then(([r]) => r),

        db.query(`SELECT COUNT(*) as total FROM payments WHERE status = 'pending'`).then(([r]) => r)
      ]);

      res.render('finance/payments/pending', {
        title: 'Pending Payments - EduLMS',
        layout: 'layouts/finance-layout',
        payments,
        pagination: {
          current: page,
          pages: Math.ceil(countResult[0].total / limit),
          total: countResult[0].total
        },
        currentPage: 'payments'
      });
    } catch (error) {
      console.error('Pending payments error:', error);
      req.flash('error_msg', 'Error loading pending payments');
      res.render('finance/payments/pending', {
        title: 'Pending Payments - EduLMS',
        layout: 'layouts/finance-layout',
        payments: [],
        pagination: { current: 1, pages: 0, total: 0 },
        currentPage: 'payments'
      });
    }
  },

  // Verified payments
  verifiedPayments: async (req, res) => {
    try {
      const page = parseInt(req.query.page) || 1;
      const limit = parseInt(req.query.limit) || 20;
      const start_date = req.query.start_date || '';
      const end_date = req.query.end_date || '';

      let query = `
        SELECT 
          p.*,
          u.name as student_name,
          u.student_id,
          fs.name as fee_name,
          fs.fee_type,
          verifier.name as verified_by_name,
          TIMESTAMPDIFF(HOUR, p.created_at, p.verified_at) as verification_time_hours
        FROM payments p
        JOIN users u ON p.student_id = u.id
        LEFT JOIN fee_structures fs ON p.fee_structure_id = fs.id
        LEFT JOIN users verifier ON p.verified_by = verifier.id
        WHERE p.status = 'completed'
      `;

      let countQuery = `SELECT COUNT(*) as total FROM payments WHERE status = 'completed'`;
      const params = [];
      const whereConditions = [];

      if (start_date) {
        whereConditions.push('DATE(p.verified_at) >= ?');
        params.push(start_date);
      }

      if (end_date) {
        whereConditions.push('DATE(p.verified_at) <= ?');
        params.push(end_date);
      }

      if (whereConditions.length > 0) {
        const whereClause = ' AND ' + whereConditions.join(' AND ');
        query += whereClause;
        countQuery += whereClause;
      }

      query += ` ORDER BY p.verified_at DESC LIMIT ? OFFSET ?`;
      params.push(limit, (page - 1) * limit);

      const [payments, countResult] = await Promise.all([
        db.query(query, params).then(([r]) => r),
        db.query(countQuery, params.slice(0, -2)).then(([r]) => r)
      ]);

      res.render('finance/payments/verified', {
        title: 'Verified Payments - EduLMS',
        layout: 'layouts/finance-layout',
        payments,
        pagination: {
          current: page,
          pages: Math.ceil(countResult[0].total / limit),
          total: countResult[0].total
        },
        filters: { start_date, end_date },
        currentPage: 'payments'
      });
    } catch (error) {
      console.error('Verified payments error:', error);
      req.flash('error_msg', 'Error loading verified payments');
      res.render('finance/payments/verified', {
        title: 'Verified Payments - EduLMS',
        layout: 'layouts/finance-layout',
        payments: [],
        pagination: { current: 1, pages: 0, total: 0 },
        filters: {},
        currentPage: 'payments'
      });
    }
  },

  // Verify payment
  verifyPayment: async (req, res) => {
    try {
      const financeOfficerId = req.user.id;
      const paymentId = req.params.id;
      const { status, notes } = req.body;

      const result = await FinanceOfficer.verifyPayment(paymentId, financeOfficerId, status, notes);

      req.flash('success_msg', `Payment ${status} successfully`);
      res.redirect('/finance/payments/pending');

    } catch (error) {
      console.error('Verify payment error:', error);
      req.flash('error_msg', error.message || 'Error verifying payment');
      res.redirect('/finance/payments/pending');
    }
  },

  // Bulk verify payments
  bulkVerifyPayments: async (req, res) => {
    try {
      const financeOfficerId = req.user.id;
      const { payment_ids, status, notes } = req.body;

      if (!payment_ids || !Array.isArray(payment_ids)) {
        req.flash('error_msg', 'No payments selected');
        return res.redirect('/finance/payments/pending');
      }

      let successCount = 0;
      let errorCount = 0;

      for (const paymentId of payment_ids) {
        try {
          await FinanceOfficer.verifyPayment(paymentId, financeOfficerId, status, notes);
          successCount++;
        } catch (error) {
          console.error(`Error verifying payment ${paymentId}:`, error);
          errorCount++;
        }
      }

      if (errorCount > 0) {
        req.flash('warning_msg', `${successCount} payments verified, ${errorCount} failed`);
      } else {
        req.flash('success_msg', `${successCount} payments verified successfully`);
      }

      res.redirect('/finance/payments/pending');

    } catch (error) {
      console.error('Bulk verify payments error:', error);
      req.flash('error_msg', 'Error processing bulk verification');
      res.redirect('/finance/payments/pending');
    }
  },

  // Fee structures management
  feeStructures: async (req, res) => {
    try {
      const page = parseInt(req.query.page) || 1;
      const limit = parseInt(req.query.limit) || 20;
      const fee_type = req.query.fee_type || '';
      const academic_year = req.query.academic_year || '';
      const semester = req.query.semester || '';
      const is_active = req.query.is_active !== undefined ? parseInt(req.query.is_active) : undefined;
      const search = req.query.search || '';

      const filters = {};
      if (fee_type) filters.fee_type = fee_type;
      if (academic_year) filters.academic_year = academic_year;
      if (semester) filters.semester = semester;
      if (is_active !== undefined) filters.is_active = is_active;
      if (search) filters.search = search;

      const feeStructuresData = await FinanceOfficer.getFeeStructures(filters, page, limit);

      // Get unique academic years and semesters for filters
      const [academicYears, semesters] = await Promise.all([
        db.query(`SELECT DISTINCT academic_year FROM fee_structures WHERE academic_year IS NOT NULL ORDER BY academic_year DESC`).then(([r]) => r),
        db.query(`SELECT DISTINCT semester FROM fee_structures WHERE semester IS NOT NULL ORDER BY semester`).then(([r]) => r)
      ]);

      res.render('finance/fees/structure', {
        title: 'Fee Structures - EduLMS',
        layout: 'layouts/finance-layout',
        feeStructures: feeStructuresData.feeStructures,
        pagination: {
          current: page,
          pages: feeStructuresData.totalPages,
          total: feeStructuresData.total
        },
        filters,
        feeTypes: Object.values(FEE_TYPES),
        academicYears: academicYears.map(row => row.academic_year),
        semesters: semesters.map(row => row.semester),
        currentPage: 'fees'
      });
    } catch (error) {
      console.error('Fee structures error:', error);
      req.flash('error_msg', 'Error loading fee structures');
      res.render('finance/fees/structure', {
        title: 'Fee Structures - EduLMS',
        layout: 'layouts/finance-layout',
        feeStructures: [],
        pagination: { current: 1, pages: 0, total: 0 },
        filters: {},
        feeTypes: Object.values(FEE_TYPES),
        academicYears: [],
        semesters: [],
        currentPage: 'fees'
      });
    }
  },

  // Show create fee structure form
  showCreateFee: (req, res) => {
    res.render('finance/fees/create', {
      title: 'Create Fee Structure - EduLMS',
      layout: 'layouts/finance-layout',
      feeTypes: Object.values(FEE_TYPES),
      semesters: ['spring', 'summer', 'fall', 'winter'],
      currentYear: new Date().getFullYear(),
      currentPage: 'fees'
    });
  },

  // Create new fee structure
  createFee: async (req, res) => {
    try {
      const financeOfficerId = req.user.id;
      const {
        name,
        description,
        amount,
        fee_type,
        academic_year,
        semester,
        due_date
      } = req.body;

      // Validation
      const errors = [];

      if (!name || !amount || !fee_type) {
        errors.push({ msg: 'Please fill in all required fields' });
      }

      if (isNaN(amount) || parseFloat(amount) <= 0) {
        errors.push({ msg: 'Amount must be a positive number' });
      }

      if (!Object.values(FEE_TYPES).includes(fee_type)) {
        errors.push({ msg: 'Invalid fee type' });
      }

      if (errors.length > 0) {
        return res.render('finance/fees/create', {
          title: 'Create Fee Structure - EduLMS',
          layout: 'layouts/finance-layout',
          errors,
          formData: req.body,
          feeTypes: Object.values(FEE_TYPES),
          semesters: ['spring', 'summer', 'fall', 'winter'],
          currentYear: new Date().getFullYear(),
          currentPage: 'fees'
        });
      }

      const feeData = {
        name,
        description: description || null,
        amount: parseFloat(amount),
        fee_type,
        academic_year: academic_year ? parseInt(academic_year) : null,
        semester: semester || null,
        due_date: due_date || null,
        created_by: financeOfficerId
      };

      const feeId = await FinanceOfficer.createFeeStructure(feeData);

      req.flash('success_msg', 'Fee structure created successfully');
      res.redirect('/finance/fees');

    } catch (error) {
      console.error('Create fee error:', error);
      req.flash('error_msg', 'Error creating fee structure');
      res.redirect('/finance/fees/create');
    }
  },

  // Show edit fee structure form
  showEditFee: async (req, res) => {
    try {
      const feeId = req.params.id;

      const feeStructures = await FinanceOfficer.getFeeStructures({}, 1, 1);
      const feeStructure = feeStructures.feeStructures.find(fee => fee.id == feeId);

      if (!feeStructure) {
        req.flash('error_msg', 'Fee structure not found');
        return res.redirect('/finance/fees');
      }

      res.render('finance/fees/edit', {
        title: 'Edit Fee Structure - EduLMS',
        layout: 'layouts/finance-layout',
        feeStructure,
        feeTypes: Object.values(FEE_TYPES),
        semesters: ['spring', 'summer', 'fall', 'winter'],
        currentPage: 'fees'
      });
    } catch (error) {
      console.error('Show edit fee error:', error);
      req.flash('error_msg', 'Error loading fee structure');
      res.redirect('/finance/fees');
    }
  },

  // Update fee structure
  updateFee: async (req, res) => {
    const feeId = req.params.id;
    try {
      const {
        name,
        description,
        amount,
        fee_type,
        academic_year,
        semester,
        due_date,
        is_active
      } = req.body;

      const updateData = {
        name,
        description: description || null,
        amount: parseFloat(amount),
        fee_type,
        academic_year: academic_year ? parseInt(academic_year) : null,
        semester: semester || null,
        due_date: due_date || null,
        is_active: is_active === '1'
      };

      await FinanceOfficer.updateFeeStructure(feeId, updateData);

      req.flash('success_msg', 'Fee structure updated successfully');
      res.redirect('/finance/fees');

    } catch (error) {
      console.error('Update fee error:', error);
      req.flash('error_msg', error.message || 'Error updating fee structure');
      res.redirect(`/finance/fees/edit/${feeId}`);
    }
  },

  // Delete fee structure
  deleteFee: async (req, res) => {
    try {
      const feeId = req.params.id;

      await FinanceOfficer.deleteFeeStructure(feeId);

      req.flash('success_msg', 'Fee structure deleted successfully');
      res.redirect('/finance/fees');

    } catch (error) {
      console.error('Delete fee error:', error);
      req.flash('error_msg', error.message || 'Error deleting fee structure');
      res.redirect('/finance/fees');
    }
  },

  // Student fee statements
  studentFeeStatements: async (req, res) => {
    try {
      const page = parseInt(req.query.page) || 1;
      const limit = parseInt(req.query.limit) || 20;
      const outstanding_only = req.query.outstanding_only === '1';
      const search = req.query.search || '';

      const filters = {};
      if (outstanding_only) filters.outstanding_only = true;
      if (search) filters.student_search = search;

      const statementsData = await FinanceOfficer.getStudentFeeStatements(filters, page, limit);

      res.render('finance/students/fee-statements', {
        title: 'Student Fee Statements - EduLMS',
        layout: 'layouts/finance-layout',
        statements: statementsData.statements,
        pagination: {
          current: page,
          pages: statementsData.totalPages,
          total: statementsData.total
        },
        filters: { outstanding_only, search },
        currentPage: 'students'
      });
    } catch (error) {
      console.error('Student fee statements error:', error);
      req.flash('error_msg', 'Error loading student fee statements');
      res.render('finance/students/fee-statements', {
        title: 'Student Fee Statements - EduLMS',
        layout: 'layouts/finance-layout',
        statements: [],
        pagination: { current: 1, pages: 0, total: 0 },
        filters: {},
        currentPage: 'students'
      });
    }
  },

  // View student payment history
  // Students grouped with their transaction summaries
  groupedStudents: async (req, res) => {
    try {
      const [students] = await db.query(`
        SELECT u.id, u.name, u.student_id, u.email, u.phone, u.profile_image,
               (SELECT COUNT(*) FROM enrollments e WHERE e.student_id = u.id AND e.status = 'active') as active_enrollments,
               (SELECT COUNT(*) FROM payments p WHERE p.student_id = u.id) as payment_count,
               (SELECT COUNT(*) FROM payments p WHERE p.student_id = u.id AND p.status = 'completed') as completed_count,
               (SELECT COALESCE(SUM(p.amount), 0) FROM payments p WHERE p.student_id = u.id AND p.status = 'completed') as total_paid,
               (SELECT COALESCE(SUM(p.amount), 0) FROM payments p WHERE p.student_id = u.id AND p.status = 'pending') as total_pending,
               (SELECT MAX(p.created_at) FROM payments p WHERE p.student_id = u.id) as last_payment
        FROM users u
        WHERE u.role_id = 2 AND u.is_active = 1
        ORDER BY u.name
      `);
      res.render('finance/students/list', {
        title: 'Students - EduLMS',
        layout: 'layouts/finance-layout',
        students: students || [],
        currentPage: 'students',
        pageTitle: 'Students',
        breadcrumbs: [{ title: 'Students', url: '/finance/students', active: true }]
      });
    } catch (error) {
      console.error('Grouped students error:', error);
      req.flash('error_msg', 'Error loading students');
      res.redirect('/finance/dashboard');
    }
  },

  viewStudentPayments: async (req, res) => {
    try {
      const studentId = req.params.id;

      const paymentHistory = await FinanceOfficer.getStudentPaymentHistory(studentId);

      res.render('finance/students/payment-history', {
        title: `Payment History - ${paymentHistory.student.name}`,
        layout: 'layouts/finance-layout',
        ...paymentHistory,
        currentPage: 'students'
      });
    } catch (error) {
      console.error('View student payments error:', error);
      req.flash('error_msg', 'Error loading student payment history');
      res.redirect('/finance/students/fee-statements');
    }
  },

  // Outstanding fees
  outstandingFees: async (req, res) => {
    try {
      const page = parseInt(req.query.page) || 1;
      const limit = parseInt(req.query.limit) || 20;
      const department = req.query.department || '';
      const min_balance = req.query.min_balance || '';

      const filters = {};
      if (department) filters.department = department;
      if (min_balance) filters.min_balance = parseFloat(min_balance);

      const outstandingData = await FinanceOfficer.generateOutstandingFeesReport(filters);

      // Get unique departments for filter
      const [departments] = await db.query(`
        SELECT DISTINCT c.department 
        FROM courses c 
        WHERE c.department IS NOT NULL 
        ORDER BY c.department
      `);

      res.render('finance/students/outstanding', {
        title: 'Outstanding Fees - EduLMS',
        layout: 'layouts/finance-layout',
        outstandingFees: outstandingData.outstandingFees,
        summary: outstandingData.summary,
        filters,
        departments: departments.map(row => row.department),
        currentPage: 'students'
      });
    } catch (error) {
      console.error('Outstanding fees error:', error);
      req.flash('error_msg', 'Error loading outstanding fees');
      res.render('finance/students/outstanding', {
        title: 'Outstanding Fees - EduLMS',
        layout: 'layouts/finance-layout',
        outstandingFees: [],
        summary: {},
        filters: {},
        departments: [],
        currentPage: 'students'
      });
    }
  },

  // Generate financial reports
  generateReport: async (req, res) => {
    try {
      const { report_type, format, start_date, end_date, fee_type, department, academic_year, semester } = req.query;

      if (!report_type) {
        return renderReportsForm(req, res, req.query);
      }

      const filters = {};
      if (start_date) filters.start_date = start_date;
      if (end_date) filters.end_date = end_date;
      if (fee_type) filters.fee_type = fee_type;
      if (department) filters.department = department;
      if (academic_year) filters.academic_year = academic_year;
      if (semester) filters.semester = semester;

      const reportData = await FinanceOfficer.generateFinancialReport(report_type, filters);
      const rows = reportService.buildRows(reportData, report_type);
      const stamp = new Date().toISOString().slice(0, 10);

      if (format === 'csv') {
        const csv = rows.length > 0 ? await reportService.toCsv(reportData, report_type) : 'No records for the selected period\r\n';
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${reportService.safeFilename(`${report_type}-${stamp}`)}.csv"`);
        return res.send(csv);
      }

      if (format === 'excel') {
        const buffer = await reportService.toExcel(reportData, report_type);
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="${reportService.safeFilename(`${report_type}-${stamp}`)}.xlsx"`);
        return res.send(Buffer.from(buffer));
      }

      if (format === 'pdf') {
        const buffer = await pdfService.generateFinancialReport({
          title: `${report_type.replace(/_/g, ' ')} report`,
          period: {
            from: start_date ? Helpers.formatDate(start_date) : 'All time',
            to: end_date ? Helpers.formatDate(end_date) : 'Today'
          },
          summary: reportData.summary || {},
          rows
        });
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="${reportService.safeFilename(`${report_type}-${stamp}`)}.pdf"`);
        return res.send(Buffer.from(buffer));
      }

      // Display in browser
      res.render('finance/reports/financial', {
        title: `${report_type.replace(/_/g, ' ')} report - EduLMS`,
        layout: 'layouts/finance-layout',
        reportData,
        rows,
        reportType: report_type,
        reportLabel: REPORT_TYPES.find((type) => type.value === report_type)?.label || report_type,
        filters,
        recordCount: rows.length,
        generatedAt: reportData.generated_at || new Date(),
        currentPage: 'reports'
      });

    } catch (error) {
      console.error('Generate report error:', error);
      req.flash('error_msg', 'Error generating report');
      res.redirect('/finance/reports');
    }
  },

  // Show report generation form
  showReports: async (req, res) => {
    await renderReportsForm(req, res, {});
  },

  // Notifications (finance officer's own)
  listNotifications: async (req, res) => {
    try {
      const [notifications] = await db.query(
        'SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC',
        [req.user.id]
      );
      res.render('finance/notifications/list', {
        title: 'Notifications - EduLMS',
        layout: 'layouts/finance-layout',
        currentUser: req.user,
        currentPage: 'notifications',
        notifications
      });
    } catch (error) {
      console.error('Finance notifications error:', error);
      req.flash('error_msg', 'Error loading notifications');
      res.redirect('/finance/dashboard');
    }
  },

  viewNotification: async (req, res) => {
    try {
      const [rows] = await db.query(
        'SELECT * FROM notifications WHERE id = ? AND user_id = ?',
        [req.params.notificationId, req.user.id]
      );
      if (!rows.length) {
        req.flash('error_msg', 'Notification not found');
        return res.redirect('/finance/notifications');
      }
      if ((rows[0].status || 'unread') === 'unread') {
        await db.query('UPDATE notifications SET status = ? WHERE id = ?', ['read', rows[0].id]);
        rows[0].status = 'read';
      }
      res.render('finance/notifications/view', {
        title: rows[0].title,
        layout: 'layouts/finance-layout',
        currentUser: req.user,
        currentPage: 'notifications',
        notification: rows[0]
      });
    } catch (error) {
      console.error('Finance view notification error:', error);
      req.flash('error_msg', 'Error loading notification');
      res.redirect('/finance/notifications');
    }
  },

  markReadNotification: async (req, res) => {
    try {
      await db.query(
        'UPDATE notifications SET status = ? WHERE id = ? AND user_id = ?',
        ['read', req.params.notificationId, req.user.id]
      );
      res.json({ success: true });
    } catch (error) {
      console.error('Finance mark notification read error:', error);
      res.status(500).json({ success: false, message: 'Error updating notification' });
    }
  },

  // Payment reconciliation
  paymentReconciliation: async (req, res) => {
    try {
      const page = parseInt(req.query.page) || 1;
      const limit = parseInt(req.query.limit) || 20;

      // Get payments that need reconciliation (MPesa payments without receipt numbers)
      const [unreconciledPayments, countResult] = await Promise.all([
        db.query(`
          SELECT 
            p.*,
            u.name as student_name,
            u.student_id,
            fs.name as fee_name,
            TIMESTAMPDIFF(HOUR, p.created_at, NOW()) as hours_pending
          FROM payments p
          JOIN users u ON p.student_id = u.id
          LEFT JOIN fee_structures fs ON p.fee_structure_id = fs.id
          WHERE p.payment_method = 'mpesa' 
            AND p.status = 'pending'
            AND p.mpesa_receipt IS NULL
            AND p.created_at >= DATE_SUB(NOW(), INTERVAL 24 HOUR)
          ORDER BY p.created_at DESC
          LIMIT ? OFFSET ?
        `, [limit, (page - 1) * limit]).then(([r]) => r),

        db.query(`
          SELECT COUNT(*) as total 
          FROM payments 
          WHERE payment_method = 'mpesa' 
            AND status = 'pending'
            AND mpesa_receipt IS NULL
            AND created_at >= DATE_SUB(NOW(), INTERVAL 24 HOUR)
        `).then(([r]) => r)
      ]);

      const [recCountRows, unrecCountRows] = await Promise.all([
        db.query("SELECT COUNT(*) as n FROM payments WHERE status = 'completed' AND reconciled = 1").then(([r]) => r),
        db.query("SELECT COUNT(*) as n FROM payments WHERE status = 'completed' AND (reconciled IS NULL OR reconciled = 0)").then(([r]) => r)
      ]);

      res.render('finance/payments/reconciliation', {
        title: 'Payment Reconciliation - EduLMS',
        layout: 'layouts/finance-layout',
        payments: unreconciledPayments,
        pagination: {
          current: page,
          pages: Math.ceil(countResult[0].total / limit),
          total: countResult[0].total
        },
        reconciledCount: Number(recCountRows[0].n || 0),
        unreconciledCount: Number(unrecCountRows[0].n || 0),
        currentPage: 'payments'
      });
    } catch (error) {
      console.error('Payment reconciliation error:', error);
      req.flash('error_msg', 'Error loading payment reconciliation');
      res.render('finance/payments/reconciliation', {
        title: 'Payment Reconciliation - EduLMS',
        layout: 'layouts/finance-layout',
        payments: [],
        pagination: { current: 1, pages: 0, total: 0 },
        currentPage: 'payments'
      });
    }
  },

  // Manual payment entry
  // Student search (JSON) for the manual payment entry autocomplete
  searchStudents: async (req, res) => {
    try {
      const q = String(req.query.q || '').trim();
      if (q.length < 2) return res.json([]);

      const like = `%${q}%`;
      const [rows] = await db.query(`
        SELECT u.id, u.name, u.student_id, u.email
        FROM users u
        WHERE u.role_id = (SELECT id FROM roles WHERE name = 'student')
          AND u.is_active = 1
          AND (u.name LIKE ? OR u.student_id LIKE ? OR u.email LIKE ?)
        ORDER BY u.name
        LIMIT 10
      `, [like, like, like]);

      res.json(rows);
    } catch (error) {
      console.error('Student search error:', error);
      res.status(500).json([]);
    }
  },

  // Payments overview page (summary + recent payments)
  paymentsOverview: async (req, res) => {
    try {
      const [payments] = await db.query(`
        SELECT p.*, u.name as student_name, u.student_id, u.email as student_email,
               fs.name as fee_name
        FROM payments p
        LEFT JOIN users u ON p.student_id = u.id
        LEFT JOIN fee_structures fs ON p.fee_structure_id = fs.id
        ORDER BY p.created_at DESC
        LIMIT 100
      `);

      const shaped = payments.map(shapePayment);
      const completed = shaped.filter(p => p.status === 'completed');
      const totalAmount = completed.reduce((s, p) => s + Number(p.amount || 0), 0);

      const summary = {
        totalAmount,
        totalPayments: shaped.length,
        pendingPayments: shaped.filter(p => p.status === 'pending').length,
        averagePayment: completed.length ? totalAmount / completed.length : 0
      };

      res.render('finance/payments/overview', {
        title: 'Payments Overview - EduLMS',
        layout: 'layouts/finance-layout',
        currentUser: req.user,
        currentPage: 'payments',
        payments: shaped,
        summary,
        filters: {},
        pageTitle: 'Payments Overview',
        breadcrumbs: [
          { title: 'Payment Ledger', url: '/finance/payments/records' },
          { title: 'Overview', url: '/finance/payments/overview', active: true }]
      });
    } catch (error) {
      console.error('Payments overview error:', error);
      req.flash('error_msg', 'Error loading payments overview');
      res.redirect('/finance/payments/records');
    }
  },

  showManualPayment: async (req, res) => {
    try {
      const studentId = req.query.student_id || '';

      const [feeStructures, students] = await Promise.all([
        db.query('SELECT * FROM fee_structures WHERE is_active = 1 ORDER BY fee_type, name').then(([r]) => r),
        studentId ? db.query('SELECT id, name, student_id FROM users WHERE id = ? AND role_id = (SELECT id FROM roles WHERE name = "student")', [studentId]).then(([r]) => r) : []
      ]);

      res.render('finance/payments/manual-entry', {
        title: 'Manual Payment Entry - EduLMS',
        layout: 'layouts/finance-layout',
        feeStructures,
        student: students[0] || null,
        paymentMethods: ['cash', 'bank_transfer', 'card'],
        currentPage: 'payments'
      });
    } catch (error) {
      console.error('Show manual payment error:', error);
      req.flash('error_msg', 'Error loading manual payment form');
      res.redirect('/finance/payments/records');
    }
  },

  // Process manual payment
  processManualPayment: async (req, res) => {
    try {
      const financeOfficerId = req.user.id;
      const { student_id, fee_structure_id, amount, payment_method, receipt_number, notes } = req.body;

      // Validation
      const errors = [];

      if (!student_id || !fee_structure_id || !amount || !payment_method) {
        errors.push({ msg: 'Please fill in all required fields' });
      }

      if (isNaN(amount) || parseFloat(amount) <= 0) {
        errors.push({ msg: 'Amount must be a positive number' });
      }

      if (errors.length > 0) {
        const [feeStructures] = await db.query('SELECT * FROM fee_structures WHERE is_active = 1 ORDER BY fee_type, name');

        return res.render('finance/payments/manual-entry', {
          title: 'Manual Payment Entry - EduLMS',
          layout: 'layouts/finance-layout',
          errors,
          formData: req.body,
          feeStructures,
          paymentMethods: ['cash', 'bank_transfer', 'card'],
          currentPage: 'payments'
        });
      }

      // Create payment record (keep the receipt number in the description trail)
      const descParts = [notes, receipt_number ? `Receipt: ${receipt_number}` : ''].filter(Boolean);
      const [paymentResult] = await db.query(`
        INSERT INTO payments (student_id, fee_structure_id, amount, payment_method, status, description, verified_by, verified_at, payment_date)
        VALUES (?, ?, ?, ?, 'completed', ?, ?, NOW(), NOW())
      `, [student_id, fee_structure_id, amount, payment_method, descParts.join(' | ') || 'Manual entry', financeOfficerId]);

      // Log the manual payment
      await db.query(`
        INSERT INTO audit_logs (user_id, action, table_name, record_id, details)
        VALUES (?, 'manual_payment_entry', 'payments', ?, ?)
      `, [financeOfficerId, paymentResult.insertId, JSON.stringify(req.body)]);

      req.flash('success_msg', 'Manual payment recorded successfully');
      res.redirect('/finance/payments/records');

    } catch (error) {
      console.error('Process manual payment error:', error);
      req.flash('error_msg', 'Error recording manual payment');
      res.redirect('/finance/payments/manual-entry');
    }
  },

  // View finance profile
  // ==================== PAYMENT PLANS ====================

  listPlans: async (req, res) => {
    try {
      const [plans] = await db.query(`
        SELECT pl.*, u.name as student_name, u.student_id as student_code, u.email as student_email,
               fs.name as fee_name,
               (SELECT COUNT(*) FROM plan_installments pi WHERE pi.plan_id = pl.id AND pi.status = 'paid') as paid_count,
               (SELECT COALESCE(SUM(pi.amount), 0) FROM plan_installments pi WHERE pi.plan_id = pl.id AND pi.status = 'paid') as paid_amount,
               (SELECT MIN(pi.due_date) FROM plan_installments pi WHERE pi.plan_id = pl.id AND pi.status = 'due') as next_due
        FROM payment_plans pl
        JOIN users u ON pl.student_id = u.id
        LEFT JOIN fee_structures fs ON pl.fee_structure_id = fs.id
        ORDER BY (pl.status = 'active') DESC, pl.created_at DESC
      `);
      for (const p of plans) {
        const [inst] = await db.query(
          'SELECT * FROM plan_installments WHERE plan_id = ? ORDER BY installment_no',
          [p.id]
        );
        p.installments = inst;
      }
      const [students] = await db.query(
        'SELECT id, name, student_id FROM users WHERE role_id = 2 AND is_active = 1 ORDER BY name'
      );
      const [fees] = await db.query(
        'SELECT id, name, amount, department FROM fee_structures WHERE is_active = 1 ORDER BY name'
      );
      res.render('finance/plans', {
        title: 'Payment Plans - EduLMS',
        layout: 'layouts/finance-layout',
        currentUser: req.user,
        currentPage: 'plans',
        plans,
        students,
        fees,
        pageTitle: 'Payment Plans',
        breadcrumbs: [{ title: 'Payment Plans', url: '/finance/plans', active: true }]
      });
    } catch (error) {
      console.error('List plans error:', error);
      req.flash('error_msg', 'Error loading payment plans');
      res.redirect('/finance/dashboard');
    }
  },

  createPlan: async (req, res) => {
    try {
      const studentId = parseInt(req.body.student_id, 10);
      const feeStructureId = parseInt(req.body.fee_structure_id, 10) || null;
      const total = parseFloat(req.body.total_amount);
      const count = parseInt(req.body.installments_count, 10);
      const firstDue = String(req.body.first_due_date || '').trim();
      if (!studentId || isNaN(total) || total <= 0 || !count || count < 2 || count > 24) {
        req.flash('error_msg', 'Student, a positive total and 2–24 installments are required');
        return res.redirect('/finance/plans');
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(firstDue)) {
        req.flash('error_msg', 'A valid first due date is required');
        return res.redirect('/finance/plans');
      }
      const [sRows] = await db.query(
        'SELECT id, name FROM users WHERE id = ? AND role_id = 2 AND is_active = 1',
        [studentId]
      );
      if (!sRows.length) {
        req.flash('error_msg', 'Student not found');
        return res.redirect('/finance/plans');
      }
      const per = Math.floor((total / count) * 100) / 100;
      const remainder = Math.round((total - per * (count - 1)) * 100) / 100;
      const [result] = await db.query(
        'INSERT INTO payment_plans (student_id, fee_structure_id, total_amount, installments_count, created_by) VALUES (?, ?, ?, ?, ?)',
        [studentId, feeStructureId, total, count, req.user.id]
      );
      const first = new Date(firstDue + 'T00:00:00');
      for (let i = 0; i < count; i++) {
        const due = new Date(first.getFullYear(), first.getMonth(), first.getDate() + 30 * i);
        const dueStr = `${due.getFullYear()}-${String(due.getMonth() + 1).padStart(2, '0')}-${String(due.getDate()).padStart(2, '0')}`;
        const amount = i === count - 1 ? remainder : per;
        await db.query(
          'INSERT INTO plan_installments (plan_id, installment_no, due_date, amount) VALUES (?, ?, ?, ?)',
          [result.insertId, i + 1, dueStr, amount]
        );
      }
      await db.query(
        'INSERT INTO notifications (user_id, title, message, type, related_id, related_type) VALUES (?, ?, ?, ?, ?, ?)',
        [studentId, 'Payment plan created', `A ${count}-installment payment plan of KES ${Number(total).toLocaleString()} was set up for you.`, 'info', result.insertId, 'plan']
      ).catch(() => {});
      req.flash('success_msg', `Payment plan created for ${sRows[0].name}`);
      res.redirect('/finance/plans');
    } catch (error) {
      console.error('Create plan error:', error);
      req.flash('error_msg', 'Error creating payment plan');
      res.redirect('/finance/plans');
    }
  },

  payInstallment: async (req, res) => {
    try {
      const { id, installmentId } = req.params;
      const [instRows] = await db.query(`
        SELECT pi.*, pl.student_id, pl.fee_structure_id, pl.installments_count
        FROM plan_installments pi
        JOIN payment_plans pl ON pi.plan_id = pl.id
        WHERE pi.id = ? AND pi.plan_id = ?
      `, [installmentId, id]);
      if (!instRows.length) {
        req.flash('error_msg', 'Installment not found');
        return res.redirect('/finance/plans');
      }
      const inst = instRows[0];
      if (inst.status !== 'due') {
        req.flash('error_msg', 'This installment is already settled');
        return res.redirect('/finance/plans');
      }
      const [payResult] = await db.query(`
        INSERT INTO payments
          (student_id, fee_structure_id, amount, payment_method, transaction_reference,
           status, payment_date, verified_by, verified_at, description, plan_installment_id)
        VALUES (?, ?, ?, 'installment', ?, 'completed', NOW(), ?, NOW(), ?, ?)
      `, [
        inst.student_id, inst.fee_structure_id || null, inst.amount,
        `PLAN-${id}-${inst.installment_no}`, String(req.user.id),
        `Installment ${inst.installment_no}/${inst.installments_count} — plan #${id}`, inst.id
      ]);
      await db.query(
        "UPDATE plan_installments SET status = 'paid', paid_at = NOW(), payment_id = ? WHERE id = ?",
        [payResult.insertId, inst.id]
      );
      const [remaining] = await db.query(
        "SELECT COUNT(*) as n FROM plan_installments WHERE plan_id = ? AND status = 'due'",
        [id]
      );
      if (!remaining.length || Number(remaining[0].n) === 0) {
        await db.query("UPDATE payment_plans SET status = 'completed' WHERE id = ?", [id]);
      }
      await db.query(
        'INSERT INTO notifications (user_id, title, message, type, related_id, related_type) VALUES (?, ?, ?, ?, ?, ?)',
        [inst.student_id, 'Installment payment recorded', `Installment ${inst.installment_no}/${inst.installments_count} of KES ${Number(inst.amount).toLocaleString()} was recorded — thank you.`, 'success', inst.id, 'plan']
      ).catch(() => {});
      req.flash('success_msg', 'Installment recorded as paid');
    } catch (error) {
      console.error('Pay installment error:', error);
      req.flash('error_msg', 'Error recording installment payment');
    }
    res.redirect('/finance/plans');
  },

  cancelPlan: async (req, res) => {
    try {
      const [rows] = await db.query('SELECT id, status FROM payment_plans WHERE id = ?', [req.params.id]);
      if (!rows.length) {
        req.flash('error_msg', 'Plan not found');
        return res.redirect('/finance/plans');
      }
      if (rows[0].status !== 'active') {
        req.flash('error_msg', 'Only active plans can be cancelled');
        return res.redirect('/finance/plans');
      }
      await db.query("UPDATE payment_plans SET status = 'cancelled' WHERE id = ?", [req.params.id]);
      await db.query("UPDATE plan_installments SET status = 'cancelled' WHERE plan_id = ? AND status = 'due'", [req.params.id]);
      req.flash('success_msg', 'Plan cancelled');
    } catch (error) {
      console.error('Cancel plan error:', error);
      req.flash('error_msg', 'Error cancelling plan');
    }
    res.redirect('/finance/plans');
  },

  // ==================== AGING (ARREARS) REPORT ====================

  agingReport: async (req, res) => {
    try {
      const rows = await computeOutstanding();
      const buckets = { '0-30': [], '31-60': [], '61-90': [], '90+': [], unknown: [] };
      rows.forEach(r => { buckets[agingBucket(r.ageDays)].push(r); });
      const totals = {};
      Object.keys(buckets).forEach(k => {
        totals[k] = buckets[k].reduce((s, r) => s + Number(r.balance || 0), 0);
      });
      res.render('finance/reports-aging', {
        title: 'Aging Report - EduLMS',
        layout: 'layouts/finance-layout',
        currentUser: req.user,
        currentPage: 'reports',
        buckets,
        totals,
        grandTotal: rows.reduce((s, r) => s + Number(r.balance || 0), 0),
        studentCount: rows.length,
        pageTitle: 'Aging / Arrears Report',
        breadcrumbs: [{ title: 'Aging Report', url: '/finance/reports/aging', active: true }]
      });
    } catch (error) {
      console.error('Aging report error:', error);
      req.flash('error_msg', 'Error loading aging report');
      res.redirect('/finance/dashboard');
    }
  },

  // ==================== EXPENSES & NET POSITION ====================

  listExpenses: async (req, res) => {
    try {
      const [expenses] = await db.query(`
        SELECT e.*, u.name as recorded_by_name
        FROM expenses e
        LEFT JOIN users u ON e.recorded_by = u.id
        ORDER BY e.expense_date DESC, e.id DESC
        LIMIT 300
      `);
      const [incomeRows, expenseRows] = await Promise.all([
        db.query("SELECT COALESCE(SUM(amount), 0) as total FROM payments WHERE status = 'completed'").then(([r]) => r),
        db.query('SELECT COALESCE(SUM(amount), 0) as total FROM expenses').then(([r]) => r)
      ]);
      const income = Number(incomeRows[0].total || 0);
      const spent = Number(expenseRows[0].total || 0);
      res.render('finance/expenses', {
        title: 'Expenses - EduLMS',
        layout: 'layouts/finance-layout',
        currentUser: req.user,
        currentPage: 'expenses',
        expenses,
        income,
        spent,
        net: income - spent,
        today: localToday(),
        pageTitle: 'Expenses & Net Position',
        breadcrumbs: [{ title: 'Expenses', url: '/finance/expenses', active: true }]
      });
    } catch (error) {
      console.error('List expenses error:', error);
      req.flash('error_msg', 'Error loading expenses');
      res.redirect('/finance/dashboard');
    }
  },

  createExpense: async (req, res) => {
    try {
      const expenseDate = String(req.body.expense_date || '').trim();
      const category = String(req.body.category || '').trim().slice(0, 100) || null;
      const description = String(req.body.description || '').trim().slice(0, 255) || null;
      const amount = parseFloat(req.body.amount);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(expenseDate)) {
        req.flash('error_msg', 'A valid expense date is required');
        return res.redirect('/finance/expenses');
      }
      if (isNaN(amount) || amount <= 0) {
        req.flash('error_msg', 'Amount must be a positive number');
        return res.redirect('/finance/expenses');
      }
      await db.query(
        'INSERT INTO expenses (expense_date, category, description, amount, recorded_by) VALUES (?, ?, ?, ?, ?)',
        [expenseDate, category, description, amount, req.user.id]
      );
      req.flash('success_msg', 'Expense recorded');
    } catch (error) {
      console.error('Create expense error:', error);
      req.flash('error_msg', 'Error recording expense');
    }
    res.redirect('/finance/expenses');
  },

  deleteExpense: async (req, res) => {
    try {
      await db.query('DELETE FROM expenses WHERE id = ?', [req.params.id]);
      req.flash('success_msg', 'Expense deleted');
    } catch (error) {
      console.error('Delete expense error:', error);
      req.flash('error_msg', 'Error deleting expense');
    }
    res.redirect('/finance/expenses');
  },

  // ==================== M-PESA CALLBACK & ERROR LOGS ====================

  mpesaLogs: async (req, res) => {
    try {
      const [callbacks] = await db.query(
        'SELECT * FROM mpesa_callbacks ORDER BY received_at DESC LIMIT 100'
      );
      const [errors] = await db.query(
        'SELECT * FROM mpesa_errors ORDER BY occurred_at DESC LIMIT 100'
      );
      const [cbCountRows, errCountRows] = await Promise.all([
        db.query('SELECT COUNT(*) as n FROM mpesa_callbacks').then(([r]) => r),
        db.query('SELECT COUNT(*) as n FROM mpesa_errors').then(([r]) => r)
      ]);
      const parsed = callbacks.map(c => {
        let data = c.callback_data;
        if (typeof data === 'string') {
          try { data = JSON.parse(data); } catch { data = null; }
        }
        const stk = (data && data.Body && data.Body.stkCallback) ? data.Body.stkCallback : data;
        let receipt = '';
        let amount = '';
        let summary = '';
        const items = (stk && stk.CallbackMetadata && stk.CallbackMetadata.Item) ? stk.CallbackMetadata.Item : [];
        items.forEach(it => {
          if (it.Name === 'MpesaReceiptNumber') receipt = String(it.Value);
          if (it.Name === 'Amount') amount = String(it.Value);
          if (it.Name === 'TransID') summary = 'TransID ' + it.Value;
        });
        return {
          id: c.id,
          received_at: c.received_at,
          result_code: stk && stk.ResultCode != null ? String(stk.ResultCode) : '—',
          result_desc: (stk && stk.ResultDesc) || '—',
          merchant_request_id: (stk && stk.MerchantRequestID) || '—',
          receipt,
          amount,
          summary,
          raw: JSON.stringify(data || c.callback_data || {})
        };
      });
      res.render('finance/mpesa-logs', {
        title: 'M-Pesa Logs - EduLMS',
        layout: 'layouts/finance-layout',
        currentUser: req.user,
        currentPage: 'mpesaLogs',
        callbacks: parsed,
        errors,
        callbackCount: Number(cbCountRows[0].n || 0),
        errorCount: Number(errCountRows[0].n || 0),
        pageTitle: 'M-Pesa Callback & Error Logs',
        breadcrumbs: [{ title: 'M-Pesa Logs', url: '/finance/mpesa-logs', active: true }]
      });
    } catch (error) {
      console.error('M-Pesa logs error:', error);
      req.flash('error_msg', 'Error loading M-Pesa logs');
      res.redirect('/finance/dashboard');
    }
  },

  // ==================== PAYMENT REMINDERS ====================

  remindersPage: async (req, res) => {
    try {
      const rows = await computeOutstanding();
      const [lastRows] = await db.query(
        "SELECT MAX(created_at) as last_sent FROM notifications WHERE related_type = 'reminder'"
      );
      const [recent] = await db.query(`
        SELECT related_id FROM notifications
        WHERE related_type = 'reminder' AND created_at >= DATE_SUB(NOW(), INTERVAL 7 DAY)
      `);
      const recentSet = new Set(recent.map(r => Number(r.related_id)));
      res.render('finance/reminders', {
        title: 'Payment Reminders - EduLMS',
        layout: 'layouts/finance-layout',
        currentUser: req.user,
        currentPage: 'reminders',
        debtors: rows,
        eligibleCount: rows.filter(r => !recentSet.has(Number(r.id))).length,
        lastSent: lastRows[0] ? lastRows[0].last_sent : null,
        pageTitle: 'Payment Reminders',
        breadcrumbs: [{ title: 'Reminders', url: '/finance/reminders', active: true }]
      });
    } catch (error) {
      console.error('Reminders page error:', error);
      req.flash('error_msg', 'Error loading reminders');
      res.redirect('/finance/dashboard');
    }
  },

  sendReminders: async (req, res) => {
    try {
      const rows = await computeOutstanding();
      const [recent] = await db.query(`
        SELECT related_id FROM notifications
        WHERE related_type = 'reminder' AND created_at >= DATE_SUB(NOW(), INTERVAL 7 DAY)
      `);
      const recentSet = new Set(recent.map(r => Number(r.related_id)));
      let sent = 0;
      let skipped = 0;
      for (const r of rows) {
        if (recentSet.has(Number(r.id))) { skipped++; continue; }
        await db.query(
          'INSERT INTO notifications (user_id, title, message, type, related_id, related_type) VALUES (?, ?, ?, ?, ?, ?)',
          [r.id, 'Payment reminder', `Your outstanding balance is KES ${Number(r.balance).toLocaleString()}. Please clear it at your earliest convenience from your student portal.`, 'warning', r.id, 'reminder']
        ).catch(() => {});
        sent++;
      }
      req.flash('success_msg', sent > 0
        ? `Reminders sent to ${sent} student${sent === 1 ? '' : 's'}${skipped ? ` (${skipped} already reminded in the last 7 days)` : ''}`
        : 'No new reminders — everyone with a balance was reminded in the last 7 days');
    } catch (error) {
      console.error('Send reminders error:', error);
      req.flash('error_msg', 'Error sending reminders');
    }
    res.redirect('/finance/reminders');
  },

  // ==================== RECEIPT PRINTING ====================

  printReceipt: async (req, res) => {
    try {
      const [rows] = await db.query(`
        SELECT p.*, u.name as student_name, u.student_id as student_code, u.email as student_email,
               fs.name as fee_name
        FROM payments p
        JOIN users u ON p.student_id = u.id
        LEFT JOIN fee_structures fs ON p.fee_structure_id = fs.id
        WHERE p.id = ?
      `, [req.params.paymentId]);
      if (!rows.length) {
        req.flash('error_msg', 'Payment not found');
        return res.redirect('/finance/payments/records');
      }
      let schoolName = process.env.SITE_NAME || 'EduLMS';
      try {
        const [setRows] = await db.query("SELECT setting_value FROM system_settings WHERE setting_key = 'system_name'");
        if (setRows.length && setRows[0].setting_value) schoolName = setRows[0].setting_value;
      } catch { /* fall back to env name */ }
      res.render('finance/payments/receipt', {
        title: `Receipt RCP-${rows[0].id} - EduLMS`,
        layout: false,
        payment: rows[0],
        schoolName
      });
    } catch (error) {
      console.error('Print receipt error:', error);
      req.flash('error_msg', 'Error loading receipt');
      res.redirect('/finance/payments/records');
    }
  },

  // ==================== STATEMENT RECONCILIATION IMPORT ====================

  importStatement: async (req, res) => {
    try {
      if (!req.file) {
        req.flash('error_msg', 'Choose a statement CSV file');
        return res.redirect('/finance/payments/reconciliation');
      }
      const text = fs.readFileSync(req.file.path, 'utf8');
      fs.unlink(req.file.path, () => {});
      const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
      if (!lines.length) {
        req.flash('error_msg', 'The statement file is empty');
        return res.redirect('/finance/payments/reconciliation');
      }
      const first = parseCsvLine(lines[0]).map(v => v.toLowerCase());
      const hasHeader = first.some(v => v.includes('date') || v.includes('amount'));
      const dataLines = hasHeader ? lines.slice(1) : lines;

      const [candidates] = await db.query(`
        SELECT id, amount, transaction_reference, mpesa_receipt, payment_date
        FROM payments
        WHERE status = 'completed' AND (reconciled IS NULL OR reconciled = 0)
      `);

      let matched = 0;
      const unmatched = [];
      for (const line of dataLines) {
        const [dateStr, amountStr, refStr] = parseCsvLine(line);
        const amount = parseFloat(String(amountStr || '').replace(/[^0-9.-]/g, ''));
        if (isNaN(amount)) {
          unmatched.push(line.slice(0, 60));
          continue;
        }
        const ref = String(refStr || '').trim().toLowerCase();
        const rowDate = dateStr ? new Date(dateStr) : null;
        let hitIndex = -1;
        for (let i = 0; i < candidates.length; i++) {
          const c = candidates[i];
          if (Math.abs(Number(c.amount) - amount) > 0.01) continue;
          if (ref) {
            const tr = String(c.transaction_reference || '').toLowerCase();
            const mr = String(c.mpesa_receipt || '').toLowerCase();
            if (tr === ref || mr === ref) { hitIndex = i; break; }
          } else if (rowDate && !isNaN(rowDate.getTime())) {
            // A dated statement row must never match a payment without a date
            // (amount alone is too weak) — skip those candidates entirely.
            if (!c.payment_date) continue;
            const pd = new Date(c.payment_date);
            if (Math.abs(pd.getTime() - rowDate.getTime()) <= 3 * 86400000) { hitIndex = i; break; }
          } else {
            hitIndex = i; break;
          }
        }
        if (hitIndex >= 0) {
          const hit = candidates.splice(hitIndex, 1)[0];
          await db.query('UPDATE payments SET reconciled = 1, reconciled_at = NOW() WHERE id = ?', [hit.id]);
          matched++;
        } else {
          unmatched.push(line.slice(0, 60));
        }
      }
      req.flash('success_msg', `Statement import: ${matched} payment(s) matched and marked reconciled${unmatched.length ? `, ${unmatched.length} row(s) unmatched` : ''}`);
      if (unmatched.length) {
        req.flash('error_msg', `Unmatched rows: ${unmatched.slice(0, 5).join(' | ')}${unmatched.length > 5 ? ' | ...' : ''}`);
      }
      res.redirect('/finance/payments/reconciliation');
    } catch (error) {
      console.error('Import statement error:', error);
      req.flash('error_msg', 'Error importing statement');
      res.redirect('/finance/payments/reconciliation');
    }
  },

  profile: async (req, res) => {
    try {
      const financeOfficerId = req.user.id;
      const user = await User.findById(financeOfficerId);

      // Get finance officer statistics
      const [statsResult] = await db.query(`
        SELECT 
          COUNT(*) as total_payments_processed,
          SUM(amount) as total_amount_processed,
          COUNT(CASE WHEN verified_by = ? THEN 1 END) as payments_verified_by_me
        FROM payments 
        WHERE status = 'completed'
      `, [financeOfficerId]);

      res.render('finance/profile/view', {
        title: 'My Profile - EduLMS',
        layout: 'layouts/finance-layout',
        user,
        stats: statsResult[0] || {},
        currentPage: 'profile'
      });
    } catch (error) {
      console.error('Finance profile error:', error);
      req.flash('error_msg', 'Error loading profile');
      res.render('finance/profile/view', {
        title: 'My Profile - EduLMS',
        layout: 'layouts/finance-layout',
        user: {},
        stats: {},
        currentPage: 'profile'
      });
    }
  }
};

module.exports = financeController;
const db = require('../../config/database');

class Payment {
  // Record a new payment (pending until verified)
  static async create(paymentData) {
    const {
      student_id,
      fee_structure_id = null,
      amount,
      payment_method = 'M-Pesa',
      transaction_reference = null,
      mpesa_receipt = null,
      checkout_request_id = null,
      merchant_request_id = null,
      status = 'pending',
      payer_phone = null,
      description = null
    } = paymentData;

    const result = await db.query(`
      INSERT INTO payments (
        student_id, fee_structure_id, amount, payment_method, transaction_reference,
        mpesa_receipt, checkout_request_id, merchant_request_id, status, payer_phone, description
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [
      student_id, fee_structure_id, amount, payment_method, transaction_reference,
      mpesa_receipt, checkout_request_id, merchant_request_id, status, payer_phone, description
    ]);

    return result.insertId;
  }

  // Find payment by ID with student and fee-structure context
  static async findById(id) {
    const payments = await db.query(`
      SELECT
        p.*,
        u.name as student_name,
        u.email as student_email,
        fs.name as fee_structure_name
      FROM payments p
      JOIN users u ON p.student_id = u.id
      LEFT JOIN fee_structures fs ON p.fee_structure_id = fs.id
      WHERE p.id = ?
    `, [id]);

    return payments[0] || null;
  }

  // Find a payment by its M-Pesa checkout request ID
  static async findByCheckoutRequestId(checkoutRequestId) {
    const payments = await db.query(`
      SELECT * FROM payments WHERE checkout_request_id = ?
    `, [checkoutRequestId]);

    return payments[0] || null;
  }

  // Find one payment by a simple filter object
  static async findOne(filter = {}) {
    const allowed = ['student_id', 'status', 'checkout_request_id', 'mpesa_receipt', 'transaction_reference'];
    const whereConditions = [];
    const params = [];

    for (const [key, value] of Object.entries(filter)) {
      if (allowed.includes(key) && value !== undefined) {
        whereConditions.push(`${key} = ?`);
        params.push(value);
      }
    }

    if (whereConditions.length === 0) return null;

    const payments = await db.query(
      `SELECT * FROM payments WHERE ${whereConditions.join(' AND ')} LIMIT 1`,
      params
    );

    return payments[0] || null;
  }

  // Find payments with filtering and pagination
  static async findAll(filters = {}, page = 1, limit = 20) {
    const offset = (page - 1) * limit;

    let query = `
      SELECT
        p.*,
        u.name as student_name,
        fs.name as fee_structure_name
      FROM payments p
      JOIN users u ON p.student_id = u.id
      LEFT JOIN fee_structures fs ON p.fee_structure_id = fs.id
    `;

    let countQuery = `SELECT COUNT(*) as total FROM payments p JOIN users u ON p.student_id = u.id`;
    const params = [];
    const whereConditions = [];

    if (filters.student_id) {
      whereConditions.push('p.student_id = ?');
      params.push(filters.student_id);
    }
    if (filters.status) {
      whereConditions.push('p.status = ?');
      params.push(filters.status);
    }
    if (filters.fee_structure_id) {
      whereConditions.push('p.fee_structure_id = ?');
      params.push(filters.fee_structure_id);
    }
    if (filters.payment_method) {
      whereConditions.push('p.payment_method = ?');
      params.push(filters.payment_method);
    }
    if (filters.start_date) {
      whereConditions.push('p.payment_date >= ?');
      params.push(filters.start_date);
    }
    if (filters.end_date) {
      whereConditions.push('p.payment_date <= ?');
      params.push(filters.end_date);
    }
    if (filters.search) {
      whereConditions.push('(u.name LIKE ? OR p.mpesa_receipt LIKE ? OR p.transaction_reference LIKE ?)');
      params.push(`%${filters.search}%`, `%${filters.search}%`, `%${filters.search}%`);
    }

    if (whereConditions.length > 0) {
      const whereClause = ` WHERE ${whereConditions.join(' AND ')}`;
      query += whereClause;
      countQuery += whereClause;
    }

    query += ` ORDER BY p.created_at DESC LIMIT ${Number(limit)} OFFSET ${Number(offset)}`;

    const [payments, countResult] = await Promise.all([
      db.query(query, params),
      db.query(countQuery, params)
    ]);

    return { payments, total: countResult[0].total };
  }

  // Count payments matching a filter
  static async count(filters = {}) {
    const params = [];
    const whereConditions = [];

    if (filters.student_id) {
      whereConditions.push('student_id = ?');
      params.push(filters.student_id);
    }
    if (filters.status) {
      whereConditions.push('status = ?');
      params.push(filters.status);
    }
    if (filters.payment_date) {
      whereConditions.push('DATE(payment_date) = ?');
      params.push(filters.payment_date);
    }

    const whereClause = whereConditions.length > 0 ? ` WHERE ${whereConditions.join(' AND ')}` : '';
    const result = await db.query(`SELECT COUNT(*) as count FROM payments${whereClause}`, params);
    return result[0].count;
  }

  // Update a payment's status / verification fields
  static async updateStatus(id, fields = {}) {
    const allowed = ['status', 'verified_by', 'verified_at', 'failure_reason', 'failed_at', 'description', 'payment_date', 'mpesa_receipt', 'transaction_reference'];
    const updates = {};
    for (const field of allowed) {
      if (fields[field] !== undefined) updates[field] = fields[field];
    }

    if (Object.keys(updates).length === 0) return { affectedRows: 0 };

    const setClause = Object.keys(updates).map((field) => `${field} = ?`).join(', ');
    const result = await db.query(
      `UPDATE payments SET ${setClause} WHERE id = ?`,
      [...Object.values(updates), id]
    );
    return result;
  }

  // Payment statistics for dashboards and reports
  static async getStats(filters = {}) {
    const params = [];
    const whereConditions = [];

    if (filters.start_date) {
      whereConditions.push('payment_date >= ?');
      params.push(filters.start_date);
    }
    if (filters.end_date) {
      whereConditions.push('payment_date <= ?');
      params.push(filters.end_date);
    }
    if (filters.status) {
      whereConditions.push('status = ?');
      params.push(filters.status);
    }

    const whereClause = whereConditions.length > 0 ? ` WHERE ${whereConditions.join(' AND ')}` : '';
    const rows = await db.query(`
      SELECT
        COUNT(*) as total_count,
        COALESCE(SUM(CASE WHEN status = 'completed' THEN amount ELSE 0 END), 0) as total_amount,
        COALESCE(SUM(CASE WHEN status = 'pending' THEN amount ELSE 0 END), 0) as pending_amount,
        COALESCE(SUM(CASE WHEN status = 'failed' THEN amount ELSE 0 END), 0) as failed_amount,
        COALESCE(AVG(CASE WHEN status = 'completed' THEN amount END), 0) as average_amount
      FROM payments${whereClause}
    `, params);

    return rows[0];
  }

  // Payments for a single student
  static async getStudentPayments(studentId, page = 1, limit = 20) {
    return await Payment.findAll({ student_id: studentId }, page, limit);
  }

  // Recent payments across all students (dashboards)
  static async getRecent(limit = 10) {
    const rows = await db.query(`
      SELECT
        p.*,
        u.name as student_name
      FROM payments p
      JOIN users u ON p.student_id = u.id
      ORDER BY p.created_at DESC
      LIMIT ?
    `, [Number(limit)]);

    return rows;
  }
}

module.exports = Payment;
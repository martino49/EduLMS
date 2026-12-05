const db = require('../../config/database');

class AuditLog {
  // Record an audit entry
  static async create(logData) {
    const {
      user_id = null,
      action,
      table_name = null,
      record_id = null,
      details = null,
      ip_address = null,
      user_agent = null
    } = logData;

    const result = await db.query(`
      INSERT INTO audit_logs (user_id, action, table_name, record_id, details, ip_address, user_agent)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `, [
      user_id,
      action,
      table_name,
      record_id,
      details ? JSON.stringify(details) : null,
      ip_address,
      user_agent
    ]);

    return result.insertId;
  }

  // Audit entry by ID
  static async findById(id) {
    const logs = await db.query(`
      SELECT
        al.*,
        u.name as user_name,
        u.email as user_email
      FROM audit_logs al
      LEFT JOIN users u ON al.user_id = u.id
      WHERE al.id = ?
    `, [id]);

    return logs[0] || null;
  }

  // Audit entries with filtering and pagination
  static async findAll(filters = {}, page = 1, limit = 50) {
    const offset = (page - 1) * limit;

    let query = `
      SELECT
        al.*,
        u.name as user_name
      FROM audit_logs al
      LEFT JOIN users u ON al.user_id = u.id
    `;

    let countQuery = `SELECT COUNT(*) as total FROM audit_logs al`;
    const params = [];
    const whereConditions = [];

    if (filters.user_id) {
      whereConditions.push('al.user_id = ?');
      params.push(filters.user_id);
    }
    if (filters.action) {
      whereConditions.push('al.action = ?');
      params.push(filters.action);
    }
    if (filters.table_name) {
      whereConditions.push('al.table_name = ?');
      params.push(filters.table_name);
    }
    if (filters.start_date) {
      whereConditions.push('al.created_at >= ?');
      params.push(filters.start_date);
    }
    if (filters.end_date) {
      whereConditions.push('al.created_at <= ?');
      params.push(filters.end_date);
    }
    if (filters.search) {
      whereConditions.push('(al.action LIKE ? OR al.table_name LIKE ? OR al.details LIKE ?)');
      params.push(`%${filters.search}%`, `%${filters.search}%`, `%${filters.search}%`);
    }

    if (whereConditions.length > 0) {
      const whereClause = ` WHERE ${whereConditions.join(' AND ')}`;
      query += whereClause;
      countQuery += whereClause;
    }

    query += ` ORDER BY al.created_at DESC LIMIT ${Number(limit)} OFFSET ${Number(offset)}`;

    const [logs, countResult] = await Promise.all([
      db.query(query, params),
      db.query(countQuery, params)
    ]);

    return { logs, total: countResult[0].total };
  }

  // Count audit entries
  static async count(filters = {}) {
    const result = await AuditLog.findAll(filters, 1, 1);
    return result.total;
  }

  // Aggregate statistics for dashboards
  static async getStats(filters = {}) {
    const params = [];
    const whereConditions = [];

    if (filters.start_date) {
      whereConditions.push('created_at >= ?');
      params.push(filters.start_date);
    }
    if (filters.end_date) {
      whereConditions.push('created_at <= ?');
      params.push(filters.end_date);
    }

    const whereClause = whereConditions.length > 0 ? ` WHERE ${whereConditions.join(' AND ')}` : '';
    const [byAction, byTable, totals] = await Promise.all([
      db.query(`
        SELECT action, COUNT(*) as count
        FROM audit_logs${whereClause}
        GROUP BY action
        ORDER BY count DESC
        LIMIT 10
      `, params),
      db.query(`
        SELECT table_name, COUNT(*) as count
        FROM audit_logs${whereClause}
        GROUP BY table_name
        ORDER BY count DESC
        LIMIT 10
      `, params),
      db.query(`SELECT COUNT(*) as total FROM audit_logs${whereClause}`, params)
    ]);

    return { byAction, byTable, total: totals[0].total };
  }

  // Delete entries older than the cutoff (or a specific list of ids)
  static async deleteMany(filter = {}) {
    if (Array.isArray(filter)) {
      if (filter.length === 0) return { affectedRows: 0 };
      const placeholders = filter.map(() => '?').join(', ');
      return await db.query(`DELETE FROM audit_logs WHERE id IN (${placeholders})`, filter);
    }

    if (filter.before) {
      return await db.query('DELETE FROM audit_logs WHERE created_at < ?', [filter.before]);
    }

    throw new Error('deleteMany expects an array of ids or { before: date }');
  }
}

module.exports = AuditLog;
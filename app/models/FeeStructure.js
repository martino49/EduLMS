const db = require('../../config/database');

class FeeStructure {
  // Create a fee structure
  static async create(feeData) {
    const {
      name,
      description = null,
      amount,
      fee_type = 'tuition',
      academic_year = null,
      semester = null,
      due_date = null,
      created_by = null
    } = feeData;

    const result = await db.query(`
      INSERT INTO fee_structures (name, description, amount, fee_type, academic_year, semester, due_date, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `, [name, description, amount, fee_type, academic_year, semester, due_date, created_by]);

    return result.insertId;
  }

  // Fee structure by ID with creator info
  static async findById(id) {
    const fees = await db.query(`
      SELECT
        fs.*,
        u.name as created_by_name,
        COUNT(p.id) as payment_count,
        COALESCE(SUM(CASE WHEN p.status = 'completed' THEN p.amount ELSE 0 END), 0) as total_collected
      FROM fee_structures fs
      LEFT JOIN users u ON fs.created_by = u.id
      LEFT JOIN payments p ON fs.id = p.fee_structure_id
      WHERE fs.id = ?
      GROUP BY fs.id
    `, [id]);

    return fees[0] || null;
  }

  // List fee structures with filtering
  static async findAll(filters = {}, page = 1, limit = 20) {
    const offset = (page - 1) * limit;

    let query = `
      SELECT
        fs.*,
        u.name as created_by_name,
        COUNT(p.id) as payment_count,
        COALESCE(SUM(CASE WHEN p.status = 'completed' THEN p.amount ELSE 0 END), 0) as total_collected
      FROM fee_structures fs
      LEFT JOIN users u ON fs.created_by = u.id
      LEFT JOIN payments p ON fs.id = p.fee_structure_id
    `;

    let countQuery = `SELECT COUNT(*) as total FROM fee_structures fs`;
    const params = [];
    const whereConditions = [];

    if (filters.fee_type) {
      whereConditions.push('fs.fee_type = ?');
      params.push(filters.fee_type);
    }
    if (filters.academic_year) {
      whereConditions.push('fs.academic_year = ?');
      params.push(filters.academic_year);
    }
    if (filters.semester) {
      whereConditions.push('fs.semester = ?');
      params.push(filters.semester);
    }
    if (filters.is_active !== undefined) {
      whereConditions.push('fs.is_active = ?');
      params.push(filters.is_active ? 1 : 0);
    }
    if (filters.search) {
      whereConditions.push('(fs.name LIKE ? OR fs.description LIKE ?)');
      params.push(`%${filters.search}%`, `%${filters.search}%`);
    }

    if (whereConditions.length > 0) {
      const whereClause = ` WHERE ${whereConditions.join(' AND ')}`;
      query += whereClause;
      countQuery += whereClause;
    }

    query += ` GROUP BY fs.id ORDER BY fs.created_at DESC LIMIT ${Number(limit)} OFFSET ${Number(offset)}`;

    const [fees, countResult] = await Promise.all([
      db.query(query, params),
      db.query(countQuery, params)
    ]);

    return { feeStructures: fees, total: countResult[0].total };
  }

  // Update a fee structure (allowlisted fields)
  static async update(id, updateData) {
    const allowed = ['name', 'description', 'amount', 'fee_type', 'academic_year', 'semester', 'due_date', 'is_active'];
    const updates = {};
    for (const field of allowed) {
      if (updateData[field] !== undefined) updates[field] = updateData[field];
    }

    if (Object.keys(updates).length === 0) throw new Error('No valid fields to update');

    const setClause = Object.keys(updates).map((field) => `${field} = ?`).join(', ');
    await db.query(
      `UPDATE fee_structures SET ${setClause} WHERE id = ?`,
      [...Object.values(updates), id]
    );

    return { success: true };
  }

  // Delete a fee structure (blocked while payments reference it)
  static async delete(id) {
    const payments = await db.query(
      'SELECT COUNT(*) as count FROM payments WHERE fee_structure_id = ?',
      [id]
    );

    if (payments[0].count > 0) {
      throw new Error('Cannot delete fee structure with associated payments. Deactivate instead.');
    }

    await db.query('DELETE FROM fee_structures WHERE id = ?', [id]);
    return { success: true };
  }

  // Active fee structures for an academic period
  static async findActive(academicYear = null, semester = null) {
    const params = [1];
    let where = 'fs.is_active = ?';
    if (academicYear) {
      where += ' AND fs.academic_year = ?';
      params.push(academicYear);
    }
    if (semester) {
      where += ' AND fs.semester = ?';
      params.push(semester);
    }

    return await db.query(`SELECT * FROM fee_structures fs WHERE ${where} ORDER BY fs.name`, params);
  }
}

module.exports = FeeStructure;
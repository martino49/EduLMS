const db = require('../../config/database');

class SystemSetting {
  // One setting by key
  static async findOne(key) {
    const rows = await db.query(
      'SELECT * FROM system_settings WHERE setting_key = ?',
      [key]
    );
    return rows[0] || null;
  }

  // All settings, optionally filtered by key prefix / search
  static async findAll(filters = {}) {
    const whereConditions = [];
    const params = [];

    if (filters.search) {
      whereConditions.push('(setting_key LIKE ? OR description LIKE ? OR setting_value LIKE ?)');
      params.push(`%${filters.search}%`, `%${filters.search}%`, `%${filters.search}%`);
    }
    if (filters.prefix) {
      whereConditions.push('setting_key LIKE ?');
      params.push(`${filters.prefix}%`);
    }

    const whereClause = whereConditions.length > 0 ? ` WHERE ${whereConditions.join(' AND ')}` : '';
    return await db.query(`SELECT * FROM system_settings${whereClause} ORDER BY setting_key`, params);
  }

  // Count settings
  static async count() {
    const rows = await db.query('SELECT COUNT(*) as count FROM system_settings');
    return rows[0].count;
  }

  // Set (create or update) a setting
  static async set(key, value, description = null) {
    await db.query(`
      INSERT INTO system_settings (setting_key, setting_value, description)
      VALUES (?, ?, ?)
      ON DUPLICATE KEY UPDATE
        setting_value = VALUES(setting_value),
        description = COALESCE(VALUES(description), description)
    `, [key, typeof value === 'object' ? JSON.stringify(value) : String(value), description]);

    return { success: true };
  }

  // Set many settings in one call
  static async bulkSet(entries = {}) {
    for (const [key, value] of Object.entries(entries)) {
      await SystemSetting.set(key, value);
    }
    return { success: true };
  }

  // Get a value with a default
  static async get(key, defaultValue = null) {
    const row = await SystemSetting.findOne(key);
    if (!row) return defaultValue;

    try {
      return JSON.parse(row.setting_value);
    } catch {
      return row.setting_value;
    }
  }

  // Delete a setting
  static async delete(key) {
    await db.query('DELETE FROM system_settings WHERE setting_key = ?', [key]);
    return { success: true };
  }
}

module.exports = SystemSetting;
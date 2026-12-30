// Program controller — course tracks bundled under a department.
// A program groups related courses (e.g. "Software Engineering" → Kotlin, Swift,
// Web Development); students can enroll into a whole program at once.
const { pool: db } = require('../../../config/database');

const programController = {
  // GET /admin/programs
  adminPrograms: async (req, res) => {
    try {
      const [programs] = await db.query(`
        SELECT p.*,
               (SELECT COUNT(*) FROM program_courses pc WHERE pc.program_id = p.id) as course_count
        FROM programs p
        ORDER BY p.name
      `);
      for (const p of programs) {
        const [courses] = await db.query(`
          SELECT c.id, c.title, c.course_code
          FROM program_courses pc
          JOIN courses c ON pc.course_id = c.id
          WHERE pc.program_id = ?
          ORDER BY c.title
        `, [p.id]);
        p.courses = courses;
      }
      const [courses] = await db.query(
        "SELECT id, title, course_code, department FROM courses WHERE status = 'active' ORDER BY department, title"
      );
      const [deptRows] = await db.query('SELECT name FROM departments WHERE is_active = 1 ORDER BY name');
      res.render('admin/programs', {
        title: 'Programs & Tracks - EduLMS',
        layout: 'layouts/admin-layout',
        currentUser: req.user,
        currentPage: 'programs',
        programs: programs || [],
        courses: courses || [],
        departments: deptRows.map(r => r.name)
      });
    } catch (error) {
      console.error('Admin programs error:', error);
      req.flash('error', 'Error loading programs');
      res.redirect('/admin/dashboard');
    }
  },

  // POST /admin/programs/create
  createProgram: async (req, res) => {
    const name = String(req.body.name || '').trim().slice(0, 150);
    const department = String(req.body.department || '').trim().slice(0, 100) || null;
    const description = String(req.body.description || '').trim().slice(0, 1000) || null;
    const durationWeeks = parseInt(req.body.duration_weeks, 10) || null;
    const courseIds = [].concat(req.body.courses || []).map(v => parseInt(v, 10)).filter(Boolean);
    try {
      if (!name) {
        req.flash('error', 'Program name is required');
        return res.redirect('/admin/programs');
      }
      const [result] = await db.query(
        'INSERT INTO programs (name, department, description, duration_weeks) VALUES (?, ?, ?, ?)',
        [name, department, description, durationWeeks]
      );
      for (const cid of courseIds) {
        await db.query(
          'INSERT IGNORE INTO program_courses (program_id, course_id) VALUES (?, ?)',
          [result.insertId, cid]
        ).catch(() => {});
      }
      req.flash('success', `Program "${name}" created`);
    } catch (error) {
      if (error.code === 'ER_DUP_ENTRY') {
        req.flash('error', 'A program with that name already exists');
      } else {
        console.error('Create program error:', error);
        req.flash('error', 'Error creating program');
      }
    }
    res.redirect('/admin/programs');
  },

  // POST /admin/programs/:id/edit — course selection is re-synced
  updateProgram: async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const name = String(req.body.name || '').trim().slice(0, 150);
    const department = String(req.body.department || '').trim().slice(0, 100) || null;
    const description = String(req.body.description || '').trim().slice(0, 1000) || null;
    const durationWeeks = parseInt(req.body.duration_weeks, 10) || null;
    const isActive = req.body.is_active ? 1 : 0;
    const courseIds = [].concat(req.body.courses || []).map(v => parseInt(v, 10)).filter(Boolean);
    try {
      if (!name) {
        req.flash('error', 'Program name is required');
        return res.redirect('/admin/programs');
      }
      const [rows] = await db.query('SELECT id FROM programs WHERE id = ?', [id]);
      if (!rows.length) {
        req.flash('error', 'Program not found');
        return res.redirect('/admin/programs');
      }
      await db.query(
        'UPDATE programs SET name = ?, department = ?, description = ?, duration_weeks = ?, is_active = ? WHERE id = ?',
        [name, department, description, durationWeeks, isActive, id]
      );
      await db.query('DELETE FROM program_courses WHERE program_id = ?', [id]);
      for (const cid of courseIds) {
        await db.query(
          'INSERT IGNORE INTO program_courses (program_id, course_id) VALUES (?, ?)',
          [id, cid]
        ).catch(() => {});
      }
      req.flash('success', 'Program updated');
    } catch (error) {
      if (error.code === 'ER_DUP_ENTRY') {
        req.flash('error', 'Another program already uses that name');
      } else {
        console.error('Update program error:', error);
        req.flash('error', 'Error updating program');
      }
    }
    res.redirect('/admin/programs');
  },

  // POST /admin/programs/:id/delete
  deleteProgram: async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      const [rows] = await db.query('SELECT name FROM programs WHERE id = ?', [id]);
      if (!rows.length) {
        req.flash('error', 'Program not found');
        return res.redirect('/admin/programs');
      }
      await db.query('DELETE FROM programs WHERE id = ?', [id]);
      req.flash('success', 'Program deleted — individual course enrolments are unaffected');
    } catch (error) {
      console.error('Delete program error:', error);
      req.flash('error', 'Error deleting program');
    }
    res.redirect('/admin/programs');
  }
};

module.exports = programController;
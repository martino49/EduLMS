// Department controller — course catalogue departments (skills-school structure).
// Departments group related course tracks (e.g. App Development → Kotlin, Swift,
// React Native). Courses reference departments by name (courses.department).
const { pool: db } = require('../../../config/database');

const departmentController = {
  // GET /admin/departments
  adminDepartments: async (req, res) => {
    try {
      const [departments] = await db.query(`
        SELECT d.*, (SELECT COUNT(*) FROM courses c WHERE c.department = d.name) as course_count
        FROM departments d
        ORDER BY d.name
      `);
      res.render('admin/departments', {
        title: 'Departments - EduLMS',
        layout: 'layouts/admin-layout',
        currentUser: req.user,
        currentPage: 'departments',
        departments: departments || []
      });
    } catch (error) {
      console.error('Admin departments error:', error);
      req.flash('error', 'Error loading departments');
      res.redirect('/admin/dashboard');
    }
  },

  // POST /admin/departments/create
  createDepartment: async (req, res) => {
    const name = String(req.body.name || '').trim().slice(0, 100);
    const description = String(req.body.description || '').trim().slice(0, 500) || null;
    try {
      if (!name) {
        req.flash('error', 'Department name is required');
        return res.redirect('/admin/departments');
      }
      await db.query('INSERT INTO departments (name, description) VALUES (?, ?)', [name, description]);
      req.flash('success', `Department "${name}" created`);
    } catch (error) {
      if (error.code === 'ER_DUP_ENTRY') {
        req.flash('error', `Department "${name}" already exists`);
      } else {
        console.error('Create department error:', error);
        req.flash('error', 'Error creating department');
      }
    }
    res.redirect('/admin/departments');
  },

  // POST /admin/departments/:id/edit — renaming cascades to courses.department
  updateDepartment: async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const name = String(req.body.name || '').trim().slice(0, 100);
    const description = String(req.body.description || '').trim().slice(0, 500) || null;
    try {
      if (!name) {
        req.flash('error', 'Department name is required');
        return res.redirect('/admin/departments');
      }
      const [rows] = await db.query('SELECT name FROM departments WHERE id = ?', [id]);
      if (!rows.length) {
        req.flash('error', 'Department not found');
        return res.redirect('/admin/departments');
      }
      const oldName = rows[0].name;
      await db.query('UPDATE departments SET name = ?, description = ? WHERE id = ?', [name, description, id]);
      if (oldName !== name) {
        await db.query('UPDATE courses SET department = ? WHERE department = ?', [name, oldName]);
      }
      req.flash('success', oldName !== name
        ? 'Department updated — courses re-linked to the new name'
        : 'Department updated');
    } catch (error) {
      if (error.code === 'ER_DUP_ENTRY') {
        req.flash('error', 'Another department already uses that name');
      } else {
        console.error('Update department error:', error);
        req.flash('error', 'Error updating department');
      }
    }
    res.redirect('/admin/departments');
  },

  // POST /admin/departments/:id/delete
  deleteDepartment: async (req, res) => {
    const id = parseInt(req.params.id, 10);
    try {
      const [rows] = await db.query('SELECT name FROM departments WHERE id = ?', [id]);
      if (!rows.length) {
        req.flash('error', 'Department not found');
        return res.redirect('/admin/departments');
      }
      const [used] = await db.query('SELECT COUNT(*) as n FROM courses WHERE department = ?', [rows[0].name]);
      if (used.length && Number(used[0].n) > 0) {
        req.flash('error', `Cannot delete: ${used[0].n} course(s) still use "${rows[0].name}". Re-assign them first.`);
        return res.redirect('/admin/departments');
      }
      await db.query('DELETE FROM departments WHERE id = ?', [id]);
      req.flash('success', 'Department deleted');
    } catch (error) {
      console.error('Delete department error:', error);
      req.flash('error', 'Error deleting department');
    }
    res.redirect('/admin/departments');
  }
};

module.exports = departmentController;
// Cohort controller — course sections / intake groups.
// Supports after-school style offerings: the same course taught to several
// groups (cohorts) across multiple enrolment periods, each with its own
// teacher assignment, schedule, and enrolments.
const { pool: db } = require('../../../config/database');

const COHORT_STATUSES = ['open', 'active', 'completed', 'archived'];

const cleanDate = (v) => {
  const s = String(v || '').trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
};

const cohortController = {
  // GET /admin/cohorts
  adminCohorts: async (req, res) => {
    try {
      const [cohorts] = await db.query(`
        SELECT co.*, c.title as course_title, c.course_code, u.name as teacher_name,
               (SELECT COUNT(*) FROM enrollments e WHERE e.cohort_id = co.id) as enrollment_count
        FROM cohorts co
        JOIN courses c ON co.course_id = c.id
        LEFT JOIN users u ON co.teacher_id = u.id
        ORDER BY c.title, co.intake_period, co.name
      `);
      const [courses] = await db.query(
        "SELECT id, title, course_code, teacher_id FROM courses WHERE status = 'active' ORDER BY title"
      );

      // Members per cohort + the student pool for manual assignment
      const [memberRows] = await db.query(`
        SELECT e.id as enrollment_id, e.cohort_id, e.status as enrollment_status,
               u.id as user_id, u.name, u.email, u.student_id
        FROM enrollments e
        JOIN users u ON e.student_id = u.id
        WHERE e.cohort_id IS NOT NULL AND e.status IN ('active', 'completed')
        ORDER BY u.name
      `);
      const membersByCohort = {};
      (memberRows || []).forEach(m => {
        const key = Number(m.cohort_id);
        if (!membersByCohort[key]) membersByCohort[key] = [];
        membersByCohort[key].push(m);
      });
      const [studentRows] = await db.query(
        'SELECT id, name, student_id FROM users WHERE role_id = 2 AND is_active = 1 ORDER BY name'
      );

      res.render('admin/cohorts', {
        title: 'Cohorts & Groups - EduLMS',
        layout: 'layouts/admin-layout',
        currentUser: req.user,
        currentPage: 'cohorts',
        cohorts: cohorts || [],
        courses: courses || [],
        statuses: COHORT_STATUSES,
        cohortMembers: membersByCohort,
        allStudents: studentRows || []
      });
    } catch (error) {
      console.error('Admin cohorts error:', error);
      req.flash('error', 'Error loading cohorts');
      res.redirect('/admin/dashboard');
    }
  },

  // POST /admin/cohorts/create
  createCohort: async (req, res) => {
    try {
      const b = req.body;
      const courseId = parseInt(b.course_id, 10);
      const name = String(b.name || '').trim().slice(0, 100);
      const intakePeriod = String(b.intake_period || '').trim().slice(0, 50) || null;
      const startDate = cleanDate(b.start_date);
      const endDate = cleanDate(b.end_date);
      const status = COHORT_STATUSES.includes(b.status) ? b.status : 'active';

      if (!courseId) {
        req.flash('error', 'Course is required');
        return res.redirect('/admin/cohorts');
      }
      if (!name) {
        req.flash('error', 'Group name is required (e.g. "Group A" or "Morning Batch")');
        return res.redirect('/admin/cohorts');
      }

      const [courses] = await db.query(
        "SELECT id, teacher_id FROM courses WHERE id = ? AND status = 'active'",
        [courseId]
      );
      if (!courses.length) {
        req.flash('error', 'Course not found or not active');
        return res.redirect('/admin/cohorts');
      }

      await db.query(
        'INSERT INTO cohorts (course_id, teacher_id, name, intake_period, start_date, end_date, status) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [courseId, courses[0].teacher_id, name, intakePeriod, startDate, endDate, status]
      );
      req.flash('success', 'Cohort created');
      res.redirect('/admin/cohorts');
    } catch (error) {
      console.error('Create cohort error:', error);
      req.flash('error', 'Error creating cohort');
      res.redirect('/admin/cohorts');
    }
  },

  // POST /admin/cohorts/:id/edit
  updateCohort: async (req, res) => {
    try {
      const b = req.body;
      const id = parseInt(req.params.id, 10);
      const name = String(b.name || '').trim().slice(0, 100);
      const intakePeriod = String(b.intake_period || '').trim().slice(0, 50) || null;
      const startDate = cleanDate(b.start_date);
      const endDate = cleanDate(b.end_date);
      const status = COHORT_STATUSES.includes(b.status) ? b.status : 'active';

      if (!name) {
        req.flash('error', 'Group name is required');
        return res.redirect('/admin/cohorts');
      }

      const [rows] = await db.query('SELECT id FROM cohorts WHERE id = ?', [id]);
      if (!rows.length) {
        req.flash('error', 'Cohort not found');
        return res.redirect('/admin/cohorts');
      }

      await db.query(
        'UPDATE cohorts SET name = ?, intake_period = ?, start_date = ?, end_date = ?, status = ? WHERE id = ?',
        [name, intakePeriod, startDate, endDate, status, id]
      );
      req.flash('success', 'Cohort updated');
      res.redirect('/admin/cohorts');
    } catch (error) {
      console.error('Update cohort error:', error);
      req.flash('error', 'Error updating cohort');
      res.redirect('/admin/cohorts');
    }
  },

  // POST /admin/cohorts/:id/extend — extend the open window by N days
  extendCohort: async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const days = Math.min(90, Math.max(1, parseInt(req.body.days, 10) || 7));
    try {
      const [rows] = await db.query('SELECT id, name, end_date FROM cohorts WHERE id = ?', [id]);
      if (!rows.length) {
        req.flash('error', 'Cohort not found');
        return res.redirect('/admin/cohorts');
      }
      const c = rows[0];
      const base = new Date();
      if (c.end_date) {
        const end = new Date(c.end_date);
        if (!isNaN(end.getTime()) && end > base) base.setTime(end.getTime());
      }
      base.setDate(base.getDate() + days);
      const endStr = `${base.getFullYear()}-${String(base.getMonth() + 1).padStart(2, '0')}-${String(base.getDate()).padStart(2, '0')}`;
      await db.query(
        "UPDATE cohorts SET end_date = ?, status = CASE WHEN status IN ('completed', 'archived') THEN 'open' ELSE status END WHERE id = ?",
        [endStr, id]
      );
      req.flash('success', `Cohort "${c.name}" is now open until ${endStr} (+${days} day${days === 1 ? '' : 's'})`);
    } catch (error) {
      console.error('Extend cohort error:', error);
      req.flash('error', 'Error extending cohort');
    }
    res.redirect('/admin/cohorts');
  },

  // POST /admin/cohorts/:id/students — enrol (or move) a student into this cohort
  addCohortStudent: async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const studentId = parseInt(req.body.student_id, 10);
    try {
      const [cohorts] = await db.query('SELECT id, course_id, name FROM cohorts WHERE id = ?', [id]);
      if (!cohorts.length) {
        req.flash('error', 'Cohort not found');
        return res.redirect('/admin/cohorts');
      }
      const [students] = await db.query(
        'SELECT id, name FROM users WHERE id = ? AND role_id = 2 AND is_active = 1',
        [studentId]
      );
      if (!students.length) {
        req.flash('error', 'Student not found or inactive');
        return res.redirect('/admin/cohorts');
      }
      const [existing] = await db.query(
        "SELECT id FROM enrollments WHERE student_id = ? AND course_id = ? AND status IN ('active', 'completed') ORDER BY (status = 'active') DESC, id ASC LIMIT 1",
        [studentId, cohorts[0].course_id]
      );
      if (existing.length) {
        await db.query('UPDATE enrollments SET cohort_id = ? WHERE id = ?', [id, existing[0].id]);
        req.flash('success', `${students[0].name} moved into cohort "${cohorts[0].name}"`);
      } else {
        await db.query(
          "INSERT INTO enrollments (student_id, course_id, cohort_id, status) VALUES (?, ?, ?, 'active')",
          [studentId, cohorts[0].course_id, id]
        );
        req.flash('success', `${students[0].name} added to cohort "${cohorts[0].name}"`);
      }
    } catch (error) {
      console.error('Add cohort student error:', error);
      req.flash('error', 'Error updating cohort membership');
    }
    res.redirect('/admin/cohorts');
  },

  // POST /admin/cohorts/:id/students/:enrollmentId/remove — drop a student from the cohort
  removeCohortStudent: async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const enrollmentId = parseInt(req.params.enrollmentId, 10);
    try {
      const [rows] = await db.query(
        'SELECT e.id, u.name FROM enrollments e JOIN users u ON e.student_id = u.id WHERE e.id = ? AND e.cohort_id = ?',
        [enrollmentId, id]
      );
      if (!rows.length) {
        req.flash('error', 'Enrollment not found in this cohort');
        return res.redirect('/admin/cohorts');
      }
      await db.query('DELETE FROM enrollments WHERE id = ?', [enrollmentId]);
      req.flash('success', `${rows[0].name} removed from the cohort`);
    } catch (error) {
      console.error('Remove cohort student error:', error);
      req.flash('error', 'Error removing student from cohort');
    }
    res.redirect('/admin/cohorts');
  },

  // POST /admin/cohorts/:id/delete
  deleteCohort: async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      const [enrolled] = await db.query('SELECT COUNT(*) as n FROM enrollments WHERE cohort_id = ?', [id]);
      if (enrolled.length && Number(enrolled[0].n) > 0) {
        req.flash('error', 'Cannot delete: students are enrolled in this cohort. Move or complete their enrolments first.');
        return res.redirect('/admin/cohorts');
      }
      // Detach schedule entries and assignments (they fall back to course-level), then delete.
      await db.query('UPDATE timetable_entries SET cohort_id = NULL WHERE cohort_id = ?', [id]);
      await db.query('UPDATE assignments SET cohort_id = NULL WHERE cohort_id = ?', [id]);
      await db.query('DELETE FROM cohorts WHERE id = ?', [id]);
      req.flash('success', 'Cohort deleted');
    } catch (error) {
      console.error('Delete cohort error:', error);
      req.flash('error', 'Error deleting cohort');
    }
    res.redirect('/admin/cohorts');
  }
};

module.exports = cohortController;
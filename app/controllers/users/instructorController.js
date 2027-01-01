const { pool: db } = require('../../../config/database');
const Instructor = require('../../models/Instructor');
const Attendance = require('../../models/Attendance');
const { asyncHandler } = require('../../middleware/errorHandler');
const path = require('path');
const storageService = require('../../services/storageService');

// Letter grade from a percentage, aligned with the grade-points bands
const letterFor = (points, max) => {
  const pct = max > 0 ? (points / max) * 100 : 0;
  if (pct >= 90) return 'A';
  if (pct >= 85) return 'A-';
  if (pct >= 80) return 'B+';
  if (pct >= 75) return 'B';
  if (pct >= 70) return 'B-';
  if (pct >= 65) return 'C+';
  if (pct >= 60) return 'C';
  if (pct >= 55) return 'D';
  return 'F';
};

const DEFAULT_DEPARTMENTS = ['business', 'computer-science', 'engineering', 'english', 'mathematics', 'physics'];

const parseJson = (v, fallback) => {
  if (v == null) return fallback;
  if (typeof v === 'object') return v;
  try { return JSON.parse(v); } catch { return fallback; }
};

const fmtD = (d) => {
  if (!d) return '';
  if (d instanceof Date) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
  return String(d).slice(0, 10);
};

const getDepartmentOptions = async () => {
  try {
    const [rows] = await db.query('SELECT name FROM departments WHERE is_active = 1 ORDER BY name');
    if (rows.length) return rows.map((row) => row.name);
    const [courseRows] = await db.query("SELECT DISTINCT department FROM courses WHERE department IS NOT NULL AND department <> '' ORDER BY department");
    if (courseRows.length) return courseRows.map((row) => row.department);
  } catch {
    // fall through to legacy defaults
  }
  return DEFAULT_DEPARTMENTS;
};

// Shared submissions listing (full list + per-assignment screen)
async function renderSubmissionsPage(req, res, forced = {}) {
  const instructorId = req.user.id;
  const assignmentId = forced.assignmentId || req.query.assignmentId || '';
  const status = forced.status !== undefined ? forced.status : (req.query.status || '');

  const [assignments] = await db.query(
    'SELECT id, title FROM assignments WHERE teacher_id = ? ORDER BY created_at DESC',
    [instructorId]
  );

  let query = `
    SELECT s.id, s.submitted_at, s.status, s.is_late,
           u.name as student_name, u.student_id,
           a.title as assignment_title, a.max_points,
           c.title as course_title, c.course_code,
           g.points_earned as grade, g.feedback, g.graded_at
    FROM submissions s
    JOIN assignments a ON s.assignment_id = a.id
    JOIN courses c ON a.course_id = c.id
    JOIN users u ON s.student_id = u.id
    LEFT JOIN grades g ON g.submission_id = s.id
    WHERE c.teacher_id = ? AND s.status != 'draft'
  `;
  const params = [instructorId];

  if (assignmentId) {
    query += ' AND a.id = ?';
    params.push(assignmentId);
  }
  if (status === 'graded') {
    query += " AND s.status = 'graded'";
  } else if (status === 'pending') {
    query += " AND s.status IN ('submitted', 'late')";
  }

  query += ' ORDER BY s.submitted_at DESC LIMIT 200';

  const [submissions] = await db.query(query, params);

  res.render('instructor/assignments/submissions', {
    title: 'Submissions - EduLMS',
    layout: 'layouts/instructor-layout',
    currentUser: req.user,
    currentPage: 'submissions',
    assignments,
    filters: { assignmentId: assignmentId || '', status: status || '' },
    submissions,
    pageTitle: 'Submissions',
    breadcrumbs: [{ title: 'Submissions', url: '/instructor/submissions', active: true }]
  });
}

module.exports = {
  // Instructor Dashboard
  dashboard: asyncHandler(async (req, res) => {
    try {
      const instructorId = req.user.id;

      const [profile, recentSubmissions, coursesForGrading, loadRowsRaw, gradeRows, enrollRows] = await Promise.all([
        Instructor.getProfile(instructorId),
        db.query(`
          SELECT s.*, u.name as student_name, a.title as assignment_title, c.title as course_title
          FROM submissions s
          JOIN users u ON s.student_id = u.id
          JOIN assignments a ON s.assignment_id = a.id
          JOIN courses c ON a.course_id = c.id
          WHERE c.teacher_id = ?
          ORDER BY s.submitted_at DESC
          LIMIT 5
        `, [instructorId]).then(([r]) => r),
        Instructor.getAssignmentsForGrading(instructorId, 1, 5),
        db.query(`
          SELECT c.id, c.title, c.course_code,
                 COUNT(t.id) as sessions,
                 COALESCE(SUM(TIME_TO_SEC(t.end_time) - TIME_TO_SEC(t.start_time)), 0) as seconds
          FROM timetable_entries t
          JOIN courses c ON t.course_id = c.id
          WHERE t.teacher_id = ? OR c.teacher_id = ?
          GROUP BY c.id
          ORDER BY c.title
        `, [instructorId, instructorId]).then(([r]) => r),
        db.query(`
          SELECT 'grade' as kind, g.graded_at as at, u.name as student_name,
                 a.title as assignment_title, c.title as course_title
          FROM grades g
          JOIN submissions s ON g.submission_id = s.id
          JOIN users u ON s.student_id = u.id
          JOIN assignments a ON s.assignment_id = a.id
          JOIN courses c ON a.course_id = c.id
          WHERE c.teacher_id = ? AND g.graded_at IS NOT NULL
          ORDER BY g.graded_at DESC
          LIMIT 5
        `, [instructorId]).then(([r]) => r),
        db.query(`
          SELECT 'enrollment' as kind, e.enrolled_at as at, u.name as student_name,
                 c.title as course_title
          FROM enrollments e
          JOIN users u ON e.student_id = u.id
          JOIN courses c ON e.course_id = c.id
          WHERE c.teacher_id = ?
          ORDER BY e.enrolled_at DESC
          LIMIT 5
        `, [instructorId]).then(([r]) => r)
      ]);

      const activity = [
        ...(recentSubmissions || []).map((s) => ({
          kind: 'submission', at: s.submitted_at, student_name: s.student_name,
          detail: s.assignment_title, course_title: s.course_title
        })),
        ...(gradeRows || []),
        ...(enrollRows || [])
      ].sort((a, b) => new Date(b.at) - new Date(a.at)).slice(0, 8);

      const teachingLoad = loadRowsRaw || [];
      const totalHours = Math.round(
        teachingLoad.reduce((sum, r) => sum + Number(r.seconds || 0), 0) / 3600 * 10
      ) / 10;

      res.render('instructor/dashboard', {
        title: 'Instructor Dashboard - EduLMS',
        layout: 'layouts/instructor-layout',
        currentUser: req.user,
        currentPage: 'dashboard',
        profile,
        recentSubmissions,
        coursesForGrading: coursesForGrading.assignments || [],
        teachingLoad,
        totalHours,
        activity
      });
    } catch (error) {
      console.error('Instructor dashboard error:', error);
      req.flash('error_msg', 'Error loading dashboard');
      res.redirect('/');
    }
  }),

  // Course Management
  listCourses: asyncHandler(async (req, res) => {
    try {
      const instructorId = req.user.id;
      const page = parseInt(req.query.page) || 1;
      const limit = 10;

      const coursesData = await Instructor.getCourses(instructorId, req.query, page, limit);

      const [globalStats, optionRows] = await Promise.all([
        db.query(`
          SELECT COUNT(*) as total_courses,
                 COALESCE(SUM(c.status = 'active'), 0) as active_courses,
                 COALESCE(SUM(ec.cnt), 0) as total_students,
                 COALESCE(SUM(ac.cnt), 0) as total_assignments
          FROM courses c
          LEFT JOIN (
            SELECT course_id, COUNT(*) as cnt FROM enrollments WHERE status = 'active' GROUP BY course_id
          ) ec ON ec.course_id = c.id
          LEFT JOIN (
            SELECT course_id, COUNT(*) as cnt FROM assignments GROUP BY course_id
          ) ac ON ac.course_id = c.id
          WHERE c.teacher_id = ?
        `, [instructorId]).then(([r]) => r[0]),
        db.query('SELECT department, semester, academic_year, status FROM courses WHERE teacher_id = ?', [instructorId]).then(([r]) => r)
      ]);

      const uniq = (key) => [...new Set(optionRows.map((row) => row[key]).filter(Boolean))].sort();

      res.render('instructor/courses/list', {
        title: 'My Courses - EduLMS',
        layout: 'layouts/instructor-layout',
        currentUser: req.user,
        currentPage: 'courses',
        ...coursesData,
        limit,
        stats: {
          totalCourses: globalStats.total_courses,
          activeCourses: Number(globalStats.active_courses),
          totalStudents: Number(globalStats.total_students),
          totalAssignments: Number(globalStats.total_assignments)
        },
        filterOptions: {
          departments: uniq('department'),
          semesters: uniq('semester'),
          academicYears: uniq('academic_year'),
          statuses: uniq('status')
        },
        filters: req.query
      });
    } catch (error) {
      console.error('List courses error:', error);
      req.flash('error_msg', 'Error loading courses');
      res.redirect('/instructor/dashboard');
    }
  }),

  showCreateCourse: asyncHandler(async (req, res) => {
    const departments = await getDepartmentOptions();
    res.render('instructor/courses/create', {
      title: 'Create Course - EduLMS',
      layout: 'layouts/instructor-layout',
      currentUser: req.user,
      currentPage: 'courses',
      departments,
      pageTitle: 'Create New Course',
      breadcrumbs: [
        { title: 'Courses', url: '/instructor/courses' },
        { title: 'Create', url: '/instructor/courses/create', active: true }
      ]
    });
  }),

  createCourse: asyncHandler(async (req, res) => {
    try {
      const courseId = await Instructor.createCourse({
        ...req.body,
        teacher_id: req.user.id,
        course_code: req.body.code // Validator uses 'code', DB uses 'course_code'
      });

      req.flash('success_msg', 'Course created successfully and is pending approval.');
      res.redirect(`/instructor/courses/${courseId}`);
    } catch (error) {
      console.error('Create course error:', error);
      req.flash('error_msg', 'Error creating course: ' + error.message);
      res.redirect('/instructor/courses/create');
    }
  }),

  viewCourse: asyncHandler(async (req, res) => {
    try {
      const { courseId } = req.params;
      const instructorId = req.user.id;

      const [courseResult, studentsData, materials, assignments] = await Promise.all([
        db.query(`
          SELECT c.*, COUNT(DISTINCT e.id) as student_count
          FROM courses c
          LEFT JOIN enrollments e ON c.id = e.course_id AND e.status = 'active'
          WHERE c.id = ? AND c.teacher_id = ?
          GROUP BY c.id
        `, [courseId, instructorId]).then(([r]) => r),
        Instructor.getCourseStudents(courseId, instructorId),
        db.query('SELECT * FROM course_materials WHERE course_id = ?', [courseId]).then(([r]) => r),
        db.query('SELECT * FROM assignments WHERE course_id = ?', [courseId]).then(([r]) => r)
      ]);

      if (courseResult.length === 0) {
        req.flash('error_msg', 'Course not found or access denied');
        return res.redirect('/instructor/courses');
      }

      const [evalRows] = await db.query(
        'SELECT ROUND(AVG(rating), 1) as avg_rating, COUNT(*) as rating_count FROM course_evaluations WHERE course_id = ?',
        [courseId]
      );
      const [evalComments] = await db.query(
        `SELECT ce.rating, ce.comment, ce.created_at, u.name as student_name
         FROM course_evaluations ce JOIN users u ON ce.student_id = u.id
         WHERE ce.course_id = ? ORDER BY ce.created_at DESC LIMIT 5`,
        [courseId]
      );

      res.render('instructor/courses/view', {
        title: `${courseResult[0].title} - EduLMS`,
        layout: 'layouts/instructor-layout',
        currentUser: req.user,
        currentPage: 'courses',
        course: courseResult[0],
        students: studentsData.students,
        materials,
        assignments,
        avgRating: evalRows[0] && evalRows[0].avg_rating !== null ? Number(evalRows[0].avg_rating) : null,
        ratingCount: evalRows[0] ? Number(evalRows[0].rating_count) : 0,
        evaluations: evalComments,
        pageTitle: 'Course Details',
        breadcrumbs: [
          { title: 'Courses', url: '/instructor/courses' },
          { title: courseResult[0].course_code, url: `/instructor/courses/${courseId}`, active: true }
        ]
      });
    } catch (error) {
      console.error('View course error:', error);
      req.flash('error_msg', 'Error loading course details');
      res.redirect('/instructor/courses');
    }
  }),

  showEditCourse: asyncHandler(async (req, res) => {
    try {
      const { courseId } = req.params;
      const instructorId = req.user.id;

      const [course] = await db.query('SELECT * FROM courses WHERE id = ? AND teacher_id = ?', [courseId, instructorId]);

      if (course.length === 0) {
        req.flash('error_msg', 'Course not found or access denied');
        return res.redirect('/instructor/courses');
      }

      const departments = await getDepartmentOptions();

      res.render('instructor/courses/edit', {
        title: `Edit Course - ${course[0].title}`,
        layout: 'layouts/instructor-layout',
        currentUser: req.user,
        currentPage: 'courses',
        course: course[0],
        departments,
        pageTitle: 'Edit Course',
        breadcrumbs: [
          { title: 'Courses', url: '/instructor/courses' },
          { title: course[0].course_code, url: `/instructor/courses/${courseId}` },
          { title: 'Edit', url: `/instructor/courses/${courseId}/edit`, active: true }
        ]
      });
    } catch (error) {
      console.error('Show edit course error:', error);
      req.flash('error_msg', 'Error loading course for editing');
      res.redirect('/instructor/courses');
    }
  }),

  updateCourse: asyncHandler(async (req, res) => {
    try {
      const { courseId } = req.params;
      const instructorId = req.user.id;

      const updated = await Instructor.updateCourse(courseId, {
        ...req.body,
        course_code: req.body.code // If code changed
      });

      if (!updated) {
        req.flash('error_msg', 'Course not found or no changes made');
      } else {
        req.flash('success_msg', 'Course updated successfully');
      }
      res.redirect(`/instructor/courses/${courseId}`);
    } catch (error) {
      console.error('Update course error:', error);
      req.flash('error_msg', 'Error updating course: ' + error.message);
      res.redirect(`/instructor/courses/${req.params.courseId}/edit`);
    }
  }),

  updateCourseStatus: asyncHandler(async (req, res) => {
    try {
      const { courseId } = req.params;
      const instructorId = req.user.id;
      const { status } = req.body;

      const valid = ['pending', 'active', 'inactive', 'completed'];
      if (!valid.includes(status)) {
        req.flash('error_msg', 'Invalid course status');
        return res.redirect(`/instructor/courses/${courseId}`);
      }

      const [rows] = await db.query(
        'SELECT id FROM courses WHERE id = ? AND teacher_id = ?',
        [courseId, instructorId]
      );
      if (!rows.length) {
        req.flash('error_msg', 'Course not found or access denied');
        return res.redirect('/instructor/courses');
      }

      await db.query('UPDATE courses SET status = ? WHERE id = ?', [status, courseId]);
      req.flash('success_msg', `Course marked as ${status}`);
      res.redirect(`/instructor/courses/${courseId}`);
    } catch (error) {
      console.error('Update course status error:', error);
      req.flash('error_msg', 'Error updating course status');
      res.redirect('/instructor/courses');
    }
  }),

  courseStudents: asyncHandler(async (req, res) => {
    try {
      const { courseId } = req.params;
      const instructorId = req.user.id;

      const studentsData = await Instructor.getCourseStudents(courseId, instructorId);

      const [certRows] = await db.query(
        'SELECT student_id, status FROM certificates WHERE course_id = ?',
        [courseId]
      );
      const certMap = new Map(certRows.map((row) => [Number(row.student_id), row.status]));
      const [noteRows] = await db.query(
        'SELECT student_id, note, at_risk FROM student_notes WHERE instructor_id = ? AND course_id = ?',
        [instructorId, courseId]
      );
      const noteMap = new Map(noteRows.map((row) => [Number(row.student_id), row]));
      const [attRows] = await db.query(`
        SELECT student_id, COUNT(*) as sessions,
               SUM(CASE WHEN status IN ('present', 'late') THEN 1 ELSE 0 END) as attended
        FROM attendance
        WHERE course_id = ?
        GROUP BY student_id
      `, [courseId]);
      const attMap = new Map(attRows.map((row) => [Number(row.student_id), row]));
      studentsData.students.forEach((student) => {
        student.certificate_status = certMap.get(Number(student.id)) || null;
        const published = Number(student.total_assignments) || 0;
        const submitted = Number(student.real_submissions) || 0;
        student.cert_eligible = published > 0 && submitted >= published;
        const n = noteMap.get(Number(student.id));
        student.note = n ? n.note : null;
        student.at_risk = n ? !!Number(n.at_risk) : false;
        const att = attMap.get(Number(student.id));
        student.attendance_sessions = att ? Number(att.sessions) : 0;
        student.attendance_rate = att && Number(att.sessions) > 0
          ? Math.round((Number(att.attended) / Number(att.sessions)) * 100)
          : null;
      });

      res.render('instructor/courses/students', {
        title: `Students - ${studentsData.course.title}`,
        layout: 'layouts/instructor-layout',
        currentUser: req.user,
        currentPage: 'courses',
        course: studentsData.course,
        students: studentsData.students,
        pageTitle: 'Enrolled Students',
        breadcrumbs: [
          { title: 'Courses', url: '/instructor/courses' },
          { title: studentsData.course.course_code || 'Course', url: `/instructor/courses/${courseId}` },
          { title: 'Students', url: `/instructor/courses/${courseId}/students`, active: true }
        ]
      });
    } catch (error) {
      console.error('Course students error:', error);
      req.flash('error_msg', error.message || 'Error loading students');
      res.redirect('/instructor/courses');
    }
  }),

  issueCourseCertificates: asyncHandler(async (req, res) => {
    try {
      const { courseId } = req.params;
      const instructorId = req.user.id;
      const issueAll = req.body.all === '1' || req.body.all === 'on' || req.body.all === true;

      const [courseRows] = await db.query(
        'SELECT id, title FROM courses WHERE id = ? AND teacher_id = ?',
        [courseId, instructorId]
      );
      if (!courseRows.length) {
        req.flash('error_msg', 'Course not found or access denied');
        return res.redirect('/instructor/courses');
      }

      const [eligRows] = await db.query(`
        SELECT e.student_id, e.status AS enrollment_status,
               (SELECT COUNT(*) FROM assignments a WHERE a.course_id = e.course_id AND a.status = 'published') AS published,
               (SELECT COUNT(DISTINCT s.assignment_id) FROM submissions s
                  JOIN assignments a2 ON s.assignment_id = a2.id
                 WHERE a2.course_id = e.course_id AND s.student_id = e.student_id
                   AND s.status IN ('submitted','graded','late')) AS submitted
        FROM enrollments e
        WHERE e.course_id = ? AND e.status IN ('active', 'completed')
      `, [courseId]);

      const [certRows] = await db.query(
        'SELECT student_id, status FROM certificates WHERE course_id = ?',
        [courseId]
      );
      const certMap = new Map(certRows.map((row) => [Number(row.student_id), row.status]));

      let issued = 0;
      let skipped = 0;
      for (const row of eligRows) {
        const studentId = Number(row.student_id);
        if (!issueAll && String(req.body.student_id || '') !== String(studentId)) continue;
        const existing = certMap.get(studentId);
        if (existing === 'approved' || existing === 'pending') {
          skipped++;
          continue;
        }
        const eligible = row.enrollment_status === 'completed' ||
          (Number(row.published) > 0 && Number(row.submitted) >= Number(row.published));
        if (!eligible) {
          skipped++;
          continue;
        }
        try {
          if (existing === 'declined') {
            await db.query(
              "UPDATE certificates SET status = 'pending', issued_by = ?, issued_at = CURRENT_TIMESTAMP, approved_by = NULL, approved_at = NULL WHERE course_id = ? AND student_id = ?",
              [instructorId, courseId, studentId]
            );
          } else {
            await db.query(
              'INSERT INTO certificates (course_id, student_id, issued_by, status) VALUES (?, ?, ?, ?)',
              [courseId, studentId, instructorId, 'pending']
            );
          }
          issued++;
        } catch (insertError) {
          if (insertError.code === 'ER_DUP_ENTRY') skipped++;
          else throw insertError;
        }
      }

      if (issued === 0) {
        req.flash('error_msg', issueAll
          ? 'No eligible students to issue certificates to'
          : 'No certificate issued — the student is not eligible or already has one pending/approved');
      } else {
        req.flash('success_msg', `Certificate request${issued === 1 ? '' : 's'} sent for admin approval (${issued} issued${skipped ? `, ${skipped} skipped` : ''})`);
      }
      res.redirect(`/instructor/courses/${courseId}/students`);
    } catch (error) {
      console.error('Issue certificates error:', error);
      req.flash('error_msg', 'Error issuing certificates');
      res.redirect(`/instructor/courses/${req.params.courseId}/students`);
    }
  }),

  courseMaterials: asyncHandler(async (req, res) => {
    try {
      const { courseId } = req.params;
      const instructorId = req.user.id;

      const [course, materials] = await Promise.all([
        db.query('SELECT id, title, course_code FROM courses WHERE id = ? AND teacher_id = ?', [courseId, instructorId]).then(([r]) => r),
        db.query('SELECT * FROM course_materials WHERE course_id = ? ORDER BY created_at DESC', [courseId]).then(([r]) => r)
      ]);

      if (course.length === 0) {
        req.flash('error_msg', 'Course not found or access denied');
        return res.redirect('/instructor/courses');
      }

      res.render('instructor/courses/materials', {
        title: `Materials - ${course[0].title}`,
        layout: 'layouts/instructor-layout',
        currentUser: req.user,
        currentPage: 'courses',
        course: course[0],
        materials,
        pageTitle: 'Course Materials',
        breadcrumbs: [
          { title: 'Courses', url: '/instructor/courses' },
          { title: course[0].course_code, url: `/instructor/courses/${courseId}` },
          { title: 'Materials', url: `/instructor/courses/${courseId}/materials`, active: true }
        ]
      });
    } catch (error) {
      console.error('Course materials error:', error);
      req.flash('error_msg', 'Error loading materials');
      res.redirect('/instructor/courses');
    }
  }),

  deleteCourseMaterial: asyncHandler(async (req, res) => {
    try {
      const [courses] = await db.query(
        'SELECT id FROM courses WHERE id = ? AND teacher_id = ?',
        [req.params.courseId, req.user.id]
      );
      if (!courses.length) {
        req.flash('error_msg', 'Course not found or access denied');
        return res.redirect('/instructor/courses');
      }
      const [matRows] = await db.query(
        'SELECT file_path, is_external FROM course_materials WHERE id = ? AND course_id = ?',
        [req.params.materialId, req.params.courseId]
      );
      await db.query(
        'DELETE FROM course_materials WHERE id = ? AND course_id = ?',
        [req.params.materialId, req.params.courseId]
      );
      if (matRows.length && !matRows[0].is_external && matRows[0].file_path) {
        // Removes from the blob store (blob URLs) or from disk (local paths)
        await storageService.deleteStored(matRows[0].file_path);
      }
      req.flash('success_msg', 'Material deleted');
      res.redirect(`/instructor/courses/${req.params.courseId}/materials`);
    } catch (error) {
      console.error('Delete material error:', error);
      req.flash('error_msg', 'Error deleting material');
      res.redirect('/instructor/courses');
    }
  }),

  uploadCourseMaterial: asyncHandler(async (req, res) => {
    try {
      const { courseId } = req.params;
      const instructorId = req.user.id;
      const { title, description } = req.body;

      const [course] = await db.query(
        'SELECT id FROM courses WHERE id = ? AND teacher_id = ?',
        [courseId, instructorId]
      );
      if (!course.length) {
        req.flash('error_msg', 'Course not found or access denied');
        return res.redirect('/instructor/courses');
      }

      if (!title || !req.file) {
        req.flash('error_msg', 'A title and a resource file are required');
        return res.redirect(`/instructor/courses/${courseId}/materials`);
      }

      // Persist into permanent storage: blob URL on Vercel, uploads path locally
      const stored = await storageService.persistUpload(req.file, 'materials');
      const fileRef = stored.storage === 'blob' ? stored.ref : 'uploads/' + stored.ref;
      const ext = path.extname(req.file.originalname || '').toLowerCase();

      await db.query(
        `INSERT INTO course_materials (course_id, title, description, file_type, file_path, file_size, is_external)
         VALUES (?, ?, ?, ?, ?, ?, 0)`,
        [courseId, title, description || null, ext ? ext.slice(1) : 'file', fileRef, stored.size || req.file.size || null]
      );

      req.flash('success_msg', 'Material uploaded');
      res.redirect(`/instructor/courses/${courseId}/materials`);
    } catch (error) {
      console.error('Upload course material error:', error);
      req.flash('error_msg', 'Error uploading material');
      res.redirect(`/instructor/courses/${req.params.courseId}/materials`);
    }
  }),

  // Bulk material upload (multiple files in one go)
  uploadCourseMaterialsBulk: asyncHandler(async (req, res) => {
    try {
      const { courseId } = req.params;
      const instructorId = req.user.id;
      const description = String(req.body.description || '').trim().slice(0, 500) || null;
      const titlePrefix = String(req.body.titlePrefix || '').trim().slice(0, 100) || null;

      const [course] = await db.query(
        'SELECT id FROM courses WHERE id = ? AND teacher_id = ?',
        [courseId, instructorId]
      );
      if (!course.length) {
        req.flash('error_msg', 'Course not found or access denied');
        return res.redirect('/instructor/courses');
      }

      const files = req.files || [];
      if (!files.length) {
        req.flash('error_msg', 'Choose at least one file to upload');
        return res.redirect(`/instructor/courses/${courseId}/materials`);
      }

      let count = 0;
      for (const file of files) {
        const stored = await storageService.persistUpload(file, 'materials');
        const fileRef = stored.storage === 'blob' ? stored.ref : 'uploads/' + stored.ref;
        const ext = path.extname(file.originalname || '').toLowerCase();
        const baseName = path.basename(file.originalname || 'resource', ext) || 'resource';
        const title = titlePrefix ? `${titlePrefix} — ${baseName}` : baseName;
        await db.query(
          `INSERT INTO course_materials (course_id, title, description, file_type, file_path, file_size, is_external)
           VALUES (?, ?, ?, ?, ?, ?, 0)`,
          [courseId, title.slice(0, 255), description, ext ? ext.slice(1) : 'file', fileRef, stored.size || file.size || null]
        );
        count++;
      }

      req.flash('success_msg', `${count} material${count === 1 ? '' : 's'} uploaded`);
      res.redirect(`/instructor/courses/${courseId}/materials`);
    } catch (error) {
      console.error('Bulk material upload error:', error);
      req.flash('error_msg', 'Error uploading materials');
      res.redirect(`/instructor/courses/${req.params.courseId}/materials`);
    }
  }),

  // Course announcements (visible to enrolled students)
  courseAnnouncements: asyncHandler(async (req, res) => {
    try {
      const { courseId } = req.params;
      const instructorId = req.user.id;

      const [course] = await db.query(
        'SELECT id, title, course_code FROM courses WHERE id = ? AND teacher_id = ?',
        [courseId, instructorId]
      );
      if (!course.length) {
        req.flash('error_msg', 'Course not found or access denied');
        return res.redirect('/instructor/courses');
      }

      const [announcements] = await db.query(`
        SELECT an.*, u.name as author_name
        FROM announcements an
        LEFT JOIN users u ON an.created_by = u.id
        WHERE an.course_id = ?
        ORDER BY an.created_at DESC
      `, [courseId]);

      res.render('instructor/courses/announcements', {
        title: `Announcements - ${course[0].title}`,
        layout: 'layouts/instructor-layout',
        currentUser: req.user,
        currentPage: 'courses',
        course: course[0],
        announcements: announcements || [],
        pageTitle: 'Course Announcements',
        breadcrumbs: [
          { title: 'Courses', url: '/instructor/courses' },
          { title: course[0].course_code || 'Course', url: `/instructor/courses/${courseId}` },
          { title: 'Announcements', active: true }
        ]
      });
    } catch (error) {
      console.error('Course announcements error:', error);
      req.flash('error_msg', 'Error loading announcements');
      res.redirect('/instructor/courses');
    }
  }),

  createCourseAnnouncement: asyncHandler(async (req, res) => {
    try {
      const { courseId } = req.params;
      const instructorId = req.user.id;
      const title = String(req.body.title || '').trim().slice(0, 255);
      const content = String(req.body.content || '').trim();
      const type = ['general', 'academic', 'financial', 'urgent'].includes(req.body.type) ? req.body.type : 'general';

      const [course] = await db.query(
        'SELECT id, title FROM courses WHERE id = ? AND teacher_id = ?',
        [courseId, instructorId]
      );
      if (!course.length) {
        req.flash('error_msg', 'Course not found or access denied');
        return res.redirect('/instructor/courses');
      }
      if (!title || !content) {
        req.flash('error_msg', 'A title and content are required');
        return res.redirect(`/instructor/courses/${courseId}/announcements`);
      }

      const [result] = await db.query(
        'INSERT INTO announcements (title, content, type, audience, course_id, created_by) VALUES (?, ?, ?, ?, ?, ?)',
        [title, content, type, 'students', courseId, instructorId]
      );

      await db.query(`
        INSERT INTO notifications (user_id, title, message, type, related_id, related_type)
        SELECT e.student_id, ?, ?, 'info', ?, 'announcement'
        FROM enrollments e
        WHERE e.course_id = ? AND e.status = 'active'
      `, [`New announcement: ${course[0].title}`, title, result.insertId, courseId]).catch(() => {});

      req.flash('success_msg', 'Announcement posted');
      res.redirect(`/instructor/courses/${courseId}/announcements`);
    } catch (error) {
      console.error('Create announcement error:', error);
      req.flash('error_msg', 'Error posting announcement');
      res.redirect(`/instructor/courses/${req.params.courseId}/announcements`);
    }
  }),

  deleteCourseAnnouncement: asyncHandler(async (req, res) => {
    try {
      const { courseId, announcementId } = req.params;
      const [rows] = await db.query(`
        SELECT an.id FROM announcements an
        JOIN courses c ON an.course_id = c.id
        WHERE an.id = ? AND an.course_id = ? AND c.teacher_id = ?
      `, [announcementId, courseId, req.user.id]);
      if (!rows.length) {
        req.flash('error_msg', 'Announcement not found or access denied');
        return res.redirect(`/instructor/courses/${courseId}/announcements`);
      }
      await db.query('DELETE FROM announcements WHERE id = ?', [announcementId]);
      req.flash('success_msg', 'Announcement deleted');
    } catch (error) {
      console.error('Delete announcement error:', error);
      req.flash('error_msg', 'Error deleting announcement');
    }
    res.redirect(`/instructor/courses/${req.params.courseId}/announcements`);
  }),

  // Assignment Management
  listAssignments: asyncHandler(async (req, res) => {
    try {
      const instructorId = req.user.id;
      const page = parseInt(req.query.page) || 1;
      const limit = 10;

      const filterConditions = [];
      const filterParams = [];
      if (req.query.courseId) {
        filterConditions.push(' AND a.course_id = ?');
        filterParams.push(req.query.courseId);
      }
      if (req.query.status) {
        filterConditions.push(' AND a.status = ?');
        filterParams.push(req.query.status);
      }
      const filterSql = filterConditions.join('');

      const [assignments, courses, countResult] = await Promise.all([
        db.query(`
        SELECT a.*, c.title as course_title, c.course_code, co.name as cohort_name
        FROM assignments a
        JOIN courses c ON a.course_id = c.id
        LEFT JOIN cohorts co ON a.cohort_id = co.id
        WHERE c.teacher_id = ?${filterSql}
        ORDER BY a.created_at DESC
        LIMIT ? OFFSET ?
      `, [instructorId, ...filterParams, limit, (page - 1) * limit]).then(([r]) => r),
        db.query('SELECT id, title, course_code FROM courses WHERE teacher_id = ?', [instructorId]).then(([r]) => r),
        db.query(`
        SELECT COUNT(*) as total FROM assignments a
        JOIN courses c ON a.course_id = c.id
        WHERE c.teacher_id = ?${filterSql}
      `, [instructorId, ...filterParams]).then(([r]) => r)
      ]);

      const total = countResult[0].total;
      const filters = { courseId: req.query.courseId || '', status: req.query.status || '' };

      res.render('instructor/assignments/list', {
        title: 'Assignments - EduLMS',
        layout: 'layouts/instructor-layout',
        currentUser: req.user,
        currentPage: 'assignments',
        assignments,
        courses,
        filters,
        pagination: { current: page, totalPages: Math.max(1, Math.ceil(total / limit)), total }
      });
    } catch (error) {
      console.error('List assignments error:', error);
      req.flash('error_msg', 'Error loading assignments');
      res.redirect('/instructor/dashboard');
    }
  }),

  showCreateAssignment: asyncHandler(async (req, res) => {
    try {
      const instructorId = req.user.id;
      const [courses] = await db.query('SELECT id, title, course_code FROM courses WHERE teacher_id = ?', [instructorId]);
      const [cohorts] = await db.query(`
        SELECT co.id, co.name, co.intake_period, co.course_id
        FROM cohorts co
        JOIN courses c ON co.course_id = c.id
        WHERE c.teacher_id = ? AND co.status IN ('open', 'active')
        ORDER BY co.name
      `, [instructorId]);

      res.render('instructor/assignments/create', {
        title: 'Create Assignment - EduLMS',
        layout: 'layouts/instructor-layout',
        currentUser: req.user,
        currentPage: 'assignments',
        courses,
        cohorts,
        selectedCourseId: req.query.courseId,
        pageTitle: 'Create New Assignment',
        breadcrumbs: [
          { title: 'Assignments', url: '/instructor/assignments' },
          { title: 'Create', url: '/instructor/assignments/create', active: true }
        ]
      });
    } catch (error) {
      console.error('Show create assignment error:', error);
      req.flash('error_msg', 'Error loading courses for assignment');
      res.redirect('/instructor/assignments');
    }
  }),

  createAssignment: asyncHandler(async (req, res) => {
    try {
      const cohortId = req.body.cohort_id ? parseInt(req.body.cohort_id, 10) : null;
      if (cohortId) {
        const [cohortRows] = await db.query(
          'SELECT id FROM cohorts WHERE id = ? AND course_id = ?',
          [cohortId, req.body.course_id]
        );
        if (!cohortRows.length) {
          req.flash('error_msg', 'The selected group does not belong to this course');
          return res.redirect('/instructor/assignments/create');
        }
      }

      const assignmentId = await Instructor.createAssignment({
        ...req.body,
        cohort_id: cohortId,
        teacher_id: req.user.id
      });

      const publishNow = req.body.publish_immediately === 'true';
      if (publishNow) {
        await Instructor.publishAssignment(assignmentId, req.user.id);
      }

      req.flash('success_msg', publishNow
        ? 'Assignment created and published successfully'
        : 'Assignment created successfully');
      res.redirect(`/instructor/assignments/${assignmentId}`);
    } catch (error) {
      console.error('Create assignment error:', error);
      req.flash('error_msg', 'Error creating assignment: ' + error.message);
      res.redirect('/instructor/assignments/create');
    }
  }),

  viewAssignment: asyncHandler(async (req, res) => {
    try {
      const { assignmentId } = req.params;
      const instructorId = req.user.id;

      const [assignmentResult] = await db.query(`
        SELECT a.*, c.title as course_title, c.course_code, co.name as cohort_name
        FROM assignments a
        JOIN courses c ON a.course_id = c.id
        LEFT JOIN cohorts co ON a.cohort_id = co.id
        WHERE a.id = ? AND c.teacher_id = ?
      `, [assignmentId, instructorId]);

      if (assignmentResult.length === 0) {
        req.flash('error_msg', 'Assignment not found or access denied');
        return res.redirect('/instructor/assignments');
      }

      const submissions = await Instructor.getAssignmentSubmissions(assignmentId, instructorId);

      res.render('instructor/assignments/view', {
        title: `${assignmentResult[0].title} - EduLMS`,
        layout: 'layouts/instructor-layout',
        currentUser: req.user,
        currentPage: 'assignments',
        assignment: assignmentResult[0],
        submissions: submissions.submissions || [],
        pageTitle: 'Assignment Details',
        breadcrumbs: [
          { title: 'Assignments', url: '/instructor/assignments' },
          { title: assignmentResult[0].title, url: `/instructor/assignments/${assignmentId}`, active: true }
        ]
      });
    } catch (error) {
      console.error('View assignment error:', error);
      req.flash('error_msg', 'Error loading assignment details');
      res.redirect('/instructor/assignments');
    }
  }),

  showEditAssignment: asyncHandler(async (req, res) => {
    try {
      const { assignmentId } = req.params;
      const instructorId = req.user.id;

      const [assignmentResult] = await db.query(`
        SELECT a.*, c.title as course_title, c.course_code
        FROM assignments a
        JOIN courses c ON a.course_id = c.id
        WHERE a.id = ? AND c.teacher_id = ?
      `, [assignmentId, instructorId]);

      if (assignmentResult.length === 0) {
        req.flash('error_msg', 'Assignment not found or access denied');
        return res.redirect('/instructor/assignments');
      }

      const [courses] = await db.query('SELECT id, title, course_code FROM courses WHERE teacher_id = ?', [instructorId]);
      const [cohorts] = await db.query(`
        SELECT co.id, co.name, co.intake_period, co.course_id
        FROM cohorts co
        JOIN courses c ON co.course_id = c.id
        WHERE c.teacher_id = ? AND co.status IN ('open', 'active')
        ORDER BY co.name
      `, [instructorId]);

      res.render('instructor/assignments/edit', {
        title: `Edit Assignment - ${assignmentResult[0].title}`,
        layout: 'layouts/instructor-layout',
        currentUser: req.user,
        currentPage: 'assignments',
        assignment: assignmentResult[0],
        courses,
        cohorts,
        pageTitle: 'Edit Assignment',
        breadcrumbs: [
          { title: 'Assignments', url: '/instructor/assignments' },
          { title: assignmentResult[0].title, url: `/instructor/assignments/${assignmentId}` },
          { title: 'Edit', url: `/instructor/assignments/${assignmentId}/edit`, active: true }
        ]
      });
    } catch (error) {
      console.error('Show edit assignment error:', error);
      req.flash('error_msg', 'Error loading assignment for editing');
      res.redirect('/instructor/assignments');
    }
  }),

  updateAssignment: asyncHandler(async (req, res) => {
    try {
      const { assignmentId } = req.params;
      const instructorId = req.user.id;

      const [ownRows] = await db.query(
        'SELECT a.id, a.course_id FROM assignments a JOIN courses c ON a.course_id = c.id WHERE a.id = ? AND c.teacher_id = ?',
        [assignmentId, instructorId]
      );
      if (!ownRows.length) {
        req.flash('error_msg', 'Assignment not found or access denied');
        return res.redirect('/instructor/assignments');
      }

      const cohortId = req.body.cohort_id ? parseInt(req.body.cohort_id, 10) : null;
      if (cohortId) {
        const [cohortRows] = await db.query(
          'SELECT id FROM cohorts WHERE id = ? AND course_id = ?',
          [cohortId, ownRows[0].course_id]
        );
        if (!cohortRows.length) {
          req.flash('error_msg', 'The selected group does not belong to this course');
          return res.redirect(`/instructor/assignments/${assignmentId}/edit`);
        }
      }

      const updated = await Instructor.updateAssignment(assignmentId, {
        ...req.body,
        cohort_id: cohortId
      });

      if (!updated) {
        req.flash('error_msg', 'Assignment not found or no changes made');
      } else {
        req.flash('success_msg', 'Assignment updated successfully');
      }
      res.redirect(`/instructor/assignments/${assignmentId}`);
    } catch (error) {
      console.error('Update assignment error:', error);
      req.flash('error_msg', 'Error updating assignment: ' + error.message);
      res.redirect(`/instructor/assignments/${req.params.assignmentId}/edit`);
    }
  }),

  updateAssignmentStatus: asyncHandler(async (req, res) => {
    try {
      const { assignmentId } = req.params;
      const instructorId = req.user.id;
      const { status } = req.body;

      const valid = ['draft', 'published', 'closed'];
      if (!valid.includes(status)) {
        req.flash('error_msg', 'Invalid assignment status');
        return res.redirect(`/instructor/assignments/${assignmentId}`);
      }

      const [rows] = await db.query(
        'SELECT a.id FROM assignments a JOIN courses c ON a.course_id = c.id WHERE a.id = ? AND c.teacher_id = ?',
        [assignmentId, instructorId]
      );
      if (!rows.length) {
        req.flash('error_msg', 'Assignment not found or access denied');
        return res.redirect('/instructor/assignments');
      }

      await db.query('UPDATE assignments SET status = ? WHERE id = ?', [status, assignmentId]);
      req.flash('success_msg', `Assignment marked as ${status}`);
      res.redirect(`/instructor/assignments/${assignmentId}`);
    } catch (error) {
      console.error('Update assignment status error:', error);
      req.flash('error_msg', 'Error updating assignment status');
      res.redirect('/instructor/assignments');
    }
  }),

  deleteAssignment: asyncHandler(async (req, res) => {
    try {
      const { assignmentId } = req.params;
      const instructorId = req.user.id;

      const [rows] = await db.query(
        'SELECT a.id FROM assignments a JOIN courses c ON a.course_id = c.id WHERE a.id = ? AND c.teacher_id = ?',
        [assignmentId, instructorId]
      );
      if (!rows.length) {
        req.flash('error_msg', 'Assignment not found or access denied');
        return res.redirect('/instructor/assignments');
      }

      const [subs] = await db.query(
        'SELECT COUNT(*) as count FROM submissions WHERE assignment_id = ?',
        [assignmentId]
      );
      if (subs[0].count > 0) {
        req.flash('error_msg', `Cannot delete: ${subs[0].count} submission(s) already exist for this assignment`);
        return res.redirect('/instructor/assignments');
      }

      await db.query('DELETE FROM assignments WHERE id = ?', [assignmentId]);
      req.flash('success_msg', 'Assignment deleted');
      res.redirect('/instructor/assignments');
    } catch (error) {
      console.error('Delete assignment error:', error);
      req.flash('error_msg', 'Error deleting assignment');
      res.redirect('/instructor/assignments');
    }
  }),

  // Submission management
  listSubmissions: asyncHandler(async (req, res) => {
    try {
      await renderSubmissionsPage(req, res);
    } catch (error) {
      console.error('List submissions error:', error);
      req.flash('error_msg', 'Error loading submissions');
      res.redirect('/instructor/dashboard');
    }
  }),

  assignmentSubmissions: asyncHandler(async (req, res) => {
    try {
      await renderSubmissionsPage(req, res, { assignmentId: req.params.assignmentId });
    } catch (error) {
      console.error('Assignment submissions error:', error);
      req.flash('error_msg', 'Error loading assignment submissions');
      res.redirect('/instructor/submissions');
    }
  }),

  viewSubmission: asyncHandler(async (req, res) => {
    try {
      const { submissionId } = req.params;
      const instructorId = req.user.id;

      const [rows] = await db.query(`
        SELECT s.id, s.submitted_at, s.status, s.is_late, s.submission_text,
               s.file_name, s.file_size,
               CASE WHEN s.file_path IS NULL THEN NULL WHEN s.file_path LIKE 'http%' THEN s.file_path ELSE CONCAT('uploads/', s.file_path) END as file_path,
               u.name as student_name, u.email as student_email, u.student_id,
               a.id as assignment_id, a.title as assignment_title, a.max_points, a.due_date,
               c.id as course_id, c.title as course_title, c.course_code,
               g.points_earned as grade, g.feedback, g.graded_at, g.grade as letter_grade
        FROM submissions s
        JOIN users u ON s.student_id = u.id
        JOIN assignments a ON s.assignment_id = a.id
        JOIN courses c ON a.course_id = c.id
        LEFT JOIN grades g ON g.submission_id = s.id
        WHERE s.id = ? AND c.teacher_id = ?
      `, [submissionId, instructorId]);

      if (!rows.length) {
        req.flash('error_msg', 'Submission not found or access denied');
        return res.redirect('/instructor/submissions');
      }

      res.render('instructor/submissions/view', {
        title: 'Submission - EduLMS',
        layout: 'layouts/instructor-layout',
        currentUser: req.user,
        currentPage: 'submissions',
        submission: rows[0],
        pageTitle: 'Submission Details',
        breadcrumbs: [
          { title: 'Submissions', url: '/instructor/submissions' },
          { title: `Submission #${submissionId}`, url: `/instructor/submissions/${submissionId}`, active: true }
        ]
      });
    } catch (error) {
      console.error('View submission error:', error);
      req.flash('error_msg', 'Error loading submission');
      res.redirect('/instructor/submissions');
    }
  }),

  showGradeSubmission: asyncHandler(async (req, res) => {
    try {
      const { submissionId } = req.params;
      const instructorId = req.user.id;

      // Single query with ownership enforced; file_path exposed as a web path
      // so views can link it directly (uploads are served at /uploads/...)
      const [rows] = await db.query(`
        SELECT s.id, s.submitted_at, s.status, s.is_late, s.submission_text,
               s.file_name, s.file_size,
               CASE WHEN s.file_path IS NULL THEN NULL WHEN s.file_path LIKE 'http%' THEN s.file_path ELSE CONCAT('uploads/', s.file_path) END as file_path,
               u.name as student_name, u.email as student_email, u.student_id,
               a.id as assignment_id, a.title as assignment_title, a.max_points, a.due_date,
               c.id as course_id, c.title as course_title, c.course_code,
               g.points_earned as grade, g.feedback, g.graded_at, g.grade as letter_grade
        FROM submissions s
        JOIN users u ON s.student_id = u.id
        JOIN assignments a ON s.assignment_id = a.id
        JOIN courses c ON a.course_id = c.id
        LEFT JOIN grades g ON g.submission_id = s.id
        WHERE s.id = ? AND c.teacher_id = ?
      `, [submissionId, instructorId]);

      if (!rows.length) {
        req.flash('error_msg', 'Submission not found or access denied');
        return res.redirect('/instructor/submissions');
      }

      const submission = rows[0];

      const [rubricRows] = await db.query(
        'SELECT id, title, description, criteria FROM grading_rubrics WHERE instructor_id = ? ORDER BY title',
        [instructorId]
      );
      const rubrics = rubricRows.map(r => ({ ...r, criteria: parseJson(r.criteria, []) }));
      const [rubricScoreRows] = await db.query(`
        SELECT rs.criterion, rs.score, rs.max_score, rs.rubric_id
        FROM rubric_scores rs
        JOIN grades g ON rs.grade_id = g.id
        WHERE g.submission_id = ?
      `, [submissionId]);

      res.render('instructor/assignments/grade', {
        title: 'Grade Submission - EduLMS',
        layout: 'layouts/instructor-layout',
        currentUser: req.user,
        currentPage: 'submissions',
        submission,
        rubrics,
        rubricScores: rubricScoreRows,
        pageTitle: 'Grade Assignment',
        breadcrumbs: [
          { title: 'Submissions', url: '/instructor/submissions' },
          { title: 'Grading', url: `/instructor/submissions/${submissionId}/grade`, active: true }
        ]
      });
    } catch (error) {
      console.error('Show grade submission error:', error);
      req.flash('error_msg', 'Error loading submission for grading');
      res.redirect('/instructor/submissions');
    }
  }),

  gradeSubmission: asyncHandler(async (req, res) => {
    try {
      const { submissionId } = req.params;
      const instructorId = req.user.id;
      const { grade, feedback } = req.body;
      const points = Number(grade);

      if (grade === undefined || grade === '' || isNaN(points) || points < 0) {
        req.flash('error_msg', 'Enter a valid grade (numeric points)');
        return res.redirect(`/instructor/submissions/${submissionId}/grade`);
      }

      const [aRows] = await db.query(
        `SELECT a.max_points, a.course_id, c.teacher_id
         FROM submissions s
         JOIN assignments a ON s.assignment_id = a.id
         JOIN courses c ON a.course_id = c.id
         WHERE s.id = ?`,
        [submissionId]
      );
      if (!aRows.length || aRows[0].teacher_id !== instructorId) {
        req.flash('error_msg', 'Submission not found or access denied');
        return res.redirect('/instructor/submissions');
      }
      if (points > aRows[0].max_points) {
        req.flash('error_msg', `Points cannot exceed the maximum (${aRows[0].max_points})`);
        return res.redirect(`/instructor/submissions/${submissionId}/grade`);
      }

      await Instructor.gradeSubmission(submissionId, instructorId, {
        points_earned: points,
        grade: letterFor(points, aRows[0].max_points),
        feedback: feedback || ''
      });

      // Optional rubric breakdown saved with the grade
      const rubricId = parseInt(req.body.rubric_id, 10) || null;
      const criteria = req.body.rubric_criteria;
      if (rubricId && Array.isArray(criteria) && criteria.length) {
        const [gradeRows] = await db.query(
          'SELECT id FROM grades WHERE submission_id = ? ORDER BY id DESC LIMIT 1',
          [submissionId]
        );
        const [ownedRubric] = await db.query(
          'SELECT id FROM grading_rubrics WHERE id = ? AND instructor_id = ?',
          [rubricId, instructorId]
        );
        if (gradeRows.length && ownedRubric.length) {
          const gradeId = gradeRows[0].id;
          await db.query('DELETE FROM rubric_scores WHERE grade_id = ?', [gradeId]);
          const maxima = Array.isArray(req.body.rubric_maxima) ? req.body.rubric_maxima : [];
          const pointsArr = Array.isArray(req.body.rubric_points) ? req.body.rubric_points : [];
          for (let i = 0; i < criteria.length; i++) {
            const label = String(criteria[i] || '').trim().slice(0, 150);
            const score = Number(pointsArr[i]);
            const maxScore = Number(maxima[i]);
            if (!label || isNaN(score) || score < 0 || isNaN(maxScore) || maxScore <= 0) continue;
            await db.query(
              'INSERT INTO rubric_scores (grade_id, rubric_id, criterion, score, max_score) VALUES (?, ?, ?, ?, ?)',
              [gradeId, rubricId, label, score, maxScore]
            );
          }
        }
      }

      req.flash('success_msg', 'Submission graded successfully');
      res.redirect(`/instructor/submissions`);
    } catch (error) {
      console.error('Grade submission error:', error);
      req.flash('error_msg', 'Error grading submission: ' + error.message);
      res.redirect(`/instructor/submissions/${req.params.submissionId}/grade`);
    }
  }),

  bulkGradeSubmissions: asyncHandler(async (req, res) => {
    try {
      const instructorId = req.user.id;
      const { submission_ids, grade, feedback } = req.body;

      const ids = Array.isArray(submission_ids) ? submission_ids : (submission_ids ? [submission_ids] : []);
      const points = Number(grade);
      if (!ids.length || grade === undefined || grade === '' || isNaN(points) || points < 0) {
        req.flash('error_msg', 'Select submissions and enter a valid grade');
        return res.redirect('/instructor/submissions');
      }

      let graded = 0;
      let firstError = null;
      for (const id of ids) {
        try {
          const [aRows] = await db.query(
            `SELECT a.max_points, c.teacher_id
             FROM submissions s
             JOIN assignments a ON s.assignment_id = a.id
             JOIN courses c ON a.course_id = c.id
             WHERE s.id = ?`,
            [id]
          );
          if (!aRows.length || aRows[0].teacher_id !== instructorId) {
            throw new Error('not your student');
          }
          if (points > aRows[0].max_points) {
            throw new Error(`points exceed max (${aRows[0].max_points})`);
          }
          await Instructor.gradeSubmission(id, instructorId, {
            points_earned: points,
            grade: letterFor(points, aRows[0].max_points),
            feedback: feedback || ''
          });
          graded++;
        } catch (e) {
          if (!firstError) firstError = e.message;
        }
      }

      if (graded > 0) {
        req.flash('success_msg', `${graded} submission(s) graded`);
      } else {
        req.flash('error_msg', `Nothing graded: ${firstError || 'no valid submissions'}`);
      }
      res.redirect('/instructor/submissions');
    } catch (error) {
      console.error('Bulk grade error:', error);
      req.flash('error_msg', 'Error bulk grading submissions');
      res.redirect('/instructor/submissions');
    }
  }),

  // Duplicate an assignment (same course by default, optional target course/cohort)
  duplicateAssignment: asyncHandler(async (req, res) => {
    try {
      const { assignmentId } = req.params;
      const instructorId = req.user.id;
      const [rows] = await db.query(
        'SELECT * FROM assignments WHERE id = ? AND teacher_id = ?',
        [assignmentId, instructorId]
      );
      if (!rows.length) {
        req.flash('error_msg', 'Assignment not found or access denied');
        return res.redirect('/instructor/assignments');
      }
      const src = rows[0];
      let targetCourseId = parseInt(req.body.course_id, 10) || src.course_id;
      if (targetCourseId !== src.course_id) {
        const [owned] = await db.query(
          'SELECT id FROM courses WHERE id = ? AND teacher_id = ?',
          [targetCourseId, instructorId]
        );
        if (!owned.length) {
          req.flash('error_msg', 'Target course not found or access denied');
          return res.redirect(`/instructor/assignments/${assignmentId}`);
        }
      }
      let cohortId = parseInt(req.body.cohort_id, 10) || null;
      if (cohortId) {
        const [co] = await db.query(
          'SELECT id FROM cohorts WHERE id = ? AND course_id = ?',
          [cohortId, targetCourseId]
        );
        if (!co.length) cohortId = null;
      }
      const title = String(req.body.title || '').trim().slice(0, 255) || `Copy of ${src.title}`;
      const [result] = await db.query(`
        INSERT INTO assignments (course_id, teacher_id, title, description, due_date, max_points, instructions,
          allowed_extensions, submission_type, file_path, status, max_file_size, cohort_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?)
      `, [targetCourseId, instructorId, title, src.description, src.due_date, src.max_points, src.instructions,
        src.allowed_extensions, src.submission_type, src.file_path, src.max_file_size, cohortId]);
      req.flash('success_msg', `Duplicated as draft: ${title}`);
      res.redirect(`/instructor/assignments/${result.insertId}`);
    } catch (error) {
      console.error('Duplicate assignment error:', error);
      req.flash('error_msg', 'Error duplicating assignment');
      res.redirect('/instructor/assignments');
    }
  }),

  // Grading rubrics (reusable criteria templates)
  listRubrics: asyncHandler(async (req, res) => {
    try {
      const [rubricRows] = await db.query(`
        SELECT gr.*,
               (SELECT COUNT(*) FROM rubric_scores rs JOIN grades g ON rs.grade_id = g.id WHERE rs.rubric_id = gr.id) as usage_count
        FROM grading_rubrics gr
        WHERE gr.instructor_id = ?
        ORDER BY gr.title
      `, [req.user.id]);
      res.render('instructor/rubrics', {
        title: 'Grading Rubrics - EduLMS',
        layout: 'layouts/instructor-layout',
        currentUser: req.user,
        currentPage: 'rubrics',
        rubrics: rubricRows.map(r => ({ ...r, criteria: parseJson(r.criteria, []) })),
        pageTitle: 'Grading Rubrics',
        breadcrumbs: [{ title: 'Grading Rubrics', active: true }]
      });
    } catch (error) {
      console.error('List rubrics error:', error);
      req.flash('error_msg', 'Error loading rubrics');
      res.redirect('/instructor/dashboard');
    }
  }),

  createRubric: asyncHandler(async (req, res) => {
    try {
      const title = String(req.body.title || '').trim().slice(0, 150);
      const description = String(req.body.description || '').trim().slice(0, 500) || null;
      const labels = Array.isArray(req.body.criteria_label) ? req.body.criteria_label : (req.body.criteria_label ? [req.body.criteria_label] : []);
      const maxima = Array.isArray(req.body.criteria_max) ? req.body.criteria_max : (req.body.criteria_max ? [req.body.criteria_max] : []);
      if (!title) {
        req.flash('error_msg', 'Rubric title is required');
        return res.redirect('/instructor/rubrics');
      }
      const criteria = [];
      for (let i = 0; i < labels.length; i++) {
        const label = String(labels[i] || '').trim().slice(0, 150);
        const max = Number(maxima[i]);
        if (!label || isNaN(max) || max <= 0) continue;
        criteria.push({ label, max });
      }
      if (!criteria.length) {
        req.flash('error_msg', 'Add at least one criterion with a positive maximum');
        return res.redirect('/instructor/rubrics');
      }
      await db.query(
        'INSERT INTO grading_rubrics (instructor_id, title, description, criteria) VALUES (?, ?, ?, ?)',
        [req.user.id, title, description, JSON.stringify(criteria)]
      );
      req.flash('success_msg', 'Rubric created');
    } catch (error) {
      console.error('Create rubric error:', error);
      req.flash('error_msg', 'Error creating rubric');
    }
    res.redirect('/instructor/rubrics');
  }),

  deleteRubric: asyncHandler(async (req, res) => {
    try {
      const [rows] = await db.query(
        'SELECT id FROM grading_rubrics WHERE id = ? AND instructor_id = ?',
        [req.params.id, req.user.id]
      );
      if (!rows.length) {
        req.flash('error_msg', 'Rubric not found');
        return res.redirect('/instructor/rubrics');
      }
      await db.query('DELETE FROM grading_rubrics WHERE id = ?', [req.params.id]);
      req.flash('success_msg', 'Rubric deleted');
    } catch (error) {
      console.error('Delete rubric error:', error);
      req.flash('error_msg', 'Error deleting rubric');
    }
    res.redirect('/instructor/rubrics');
  }),

  // At-risk flag + private note on a roster student
  saveStudentNote: asyncHandler(async (req, res) => {
    try {
      const { courseId, studentId } = req.params;
      const instructorId = req.user.id;
      const note = String(req.body.note || '').trim().slice(0, 2000) || null;
      const atRisk = (req.body.at_risk === '1' || req.body.at_risk === 'on') ? 1 : 0;

      const [course] = await db.query(
        'SELECT id FROM courses WHERE id = ? AND teacher_id = ?',
        [courseId, instructorId]
      );
      if (!course.length) {
        req.flash('error_msg', 'Course not found or access denied');
        return res.redirect('/instructor/courses');
      }
      const [enrolled] = await db.query(
        "SELECT id FROM enrollments WHERE course_id = ? AND student_id = ? AND status IN ('active','completed')",
        [courseId, studentId]
      );
      if (!enrolled.length) {
        req.flash('error_msg', 'Student is not enrolled in this course');
        return res.redirect(`/instructor/courses/${courseId}/students`);
      }
      await db.query(`
        INSERT INTO student_notes (instructor_id, student_id, course_id, note, at_risk)
        VALUES (?, ?, ?, ?, ?)
        ON DUPLICATE KEY UPDATE note = VALUES(note), at_risk = VALUES(at_risk)
      `, [instructorId, studentId, courseId, note, atRisk]);
      req.flash('success_msg', atRisk ? 'Student flagged as at-risk' : 'Note saved');
    } catch (error) {
      console.error('Save student note error:', error);
      req.flash('error_msg', 'Error saving note');
    }
    res.redirect(`/instructor/courses/${req.params.courseId}/students`);
  }),

  // Per-student course progress (also snapshots into course_progress)
  courseProgress: asyncHandler(async (req, res) => {
    try {
      const { courseId } = req.params;
      const instructorId = req.user.id;

      const [courseRows] = await db.query(
        'SELECT id, title, course_code FROM courses WHERE id = ? AND teacher_id = ?',
        [courseId, instructorId]
      );
      if (!courseRows.length) {
        req.flash('error_msg', 'Course not found or access denied');
        return res.redirect('/instructor/courses');
      }

      const [rows] = await db.query(`
        SELECT u.id, u.name, u.email, u.student_id, e.status as enrollment_status, e.enrolled_at,
               (SELECT COUNT(*) FROM assignments a WHERE a.course_id = e.course_id AND a.status = 'published') as published,
               (SELECT COUNT(DISTINCT s.assignment_id) FROM submissions s
                  JOIN assignments a2 ON s.assignment_id = a2.id
                 WHERE a2.course_id = e.course_id AND s.student_id = u.id
                   AND s.status IN ('submitted','graded','late')) as submitted,
               (SELECT COUNT(DISTINCT s.id) FROM submissions s
                  JOIN assignments a3 ON s.assignment_id = a3.id
                 WHERE a3.course_id = e.course_id AND s.student_id = u.id AND s.status = 'graded') as graded_count,
               (SELECT ROUND(AVG(g.points_earned / a4.max_points * 100), 1) FROM grades g
                  JOIN submissions s2 ON g.submission_id = s2.id
                  JOIN assignments a4 ON s2.assignment_id = a4.id
                 WHERE a4.course_id = e.course_id AND s2.student_id = u.id) as avg_percent
        FROM enrollments e
        JOIN users u ON e.student_id = u.id
        WHERE e.course_id = ? AND e.status IN ('active', 'completed')
        ORDER BY u.name
      `, [courseId]);

      const students = rows.map(st => {
        const published = Number(st.published) || 0;
        const submitted = Number(st.submitted) || 0;
        let progress = published > 0 ? Math.min(100, Math.round((submitted / published) * 100)) : 0;
        if (st.enrollment_status === 'completed') progress = 100;
        return { ...st, progress };
      });

      for (const st of students) {
        await db.query(`
          INSERT INTO course_progress (course_id, student_id, progress, assignments_completed, last_accessed)
          VALUES (?, ?, ?, ?, NOW())
          ON DUPLICATE KEY UPDATE progress = VALUES(progress), assignments_completed = VALUES(assignments_completed), last_accessed = NOW()
        `, [courseId, st.id, st.progress, st.submitted]).catch(() => {});
      }

      const [mRows] = await db.query('SELECT COUNT(*) as n FROM course_materials WHERE course_id = ?', [courseId]);
      const avgProgress = students.length
        ? Math.round(students.reduce((sum, st) => sum + st.progress, 0) / students.length)
        : 0;

      res.render('instructor/courses/progress', {
        title: `Progress - ${courseRows[0].title}`,
        layout: 'layouts/instructor-layout',
        currentUser: req.user,
        currentPage: 'courses',
        course: courseRows[0],
        students,
        avgProgress,
        materialCount: Number(mRows[0].n) || 0,
        pageTitle: 'Student Progress',
        breadcrumbs: [
          { title: 'Courses', url: '/instructor/courses' },
          { title: courseRows[0].course_code || 'Course', url: `/instructor/courses/${courseId}` },
          { title: 'Progress', active: true }
        ]
      });
    } catch (error) {
      console.error('Course progress error:', error);
      req.flash('error_msg', 'Error loading course progress');
      res.redirect('/instructor/courses');
    }
  }),

  // Rating trends for a course (course_evaluations)
  courseRatings: asyncHandler(async (req, res) => {
    try {
      const { courseId } = req.params;
      const instructorId = req.user.id;

      const [courseRows] = await db.query(
        'SELECT id, title, course_code FROM courses WHERE id = ? AND teacher_id = ?',
        [courseId, instructorId]
      );
      if (!courseRows.length) {
        req.flash('error_msg', 'Course not found or access denied');
        return res.redirect('/instructor/courses');
      }

      const [summaryRows] = await db.query(
        'SELECT ROUND(AVG(rating), 2) as avg_rating, COUNT(*) as rating_count FROM course_evaluations WHERE course_id = ?',
        [courseId]
      );
      const [distRows] = await db.query(
        'SELECT rating, COUNT(*) as n FROM course_evaluations WHERE course_id = ? GROUP BY rating',
        [courseId]
      );
      const [trendRows] = await db.query(`
        SELECT DATE_FORMAT(created_at, '%Y-%m') as ym, ROUND(AVG(rating), 2) as avg_rating, COUNT(*) as n
        FROM course_evaluations
        WHERE course_id = ?
        GROUP BY ym
        ORDER BY ym DESC
        LIMIT 12
      `, [courseId]);
      const [commentRows] = await db.query(`
        SELECT ce.rating, ce.comment, ce.created_at, u.name as student_name
        FROM course_evaluations ce
        JOIN users u ON ce.student_id = u.id
        WHERE ce.course_id = ? AND ce.comment IS NOT NULL AND ce.comment <> ''
        ORDER BY ce.created_at DESC
        LIMIT 10
      `, [courseId]);

      const distribution = [5, 4, 3, 2, 1].map(r => {
        const found = distRows.find(d => Number(d.rating) === r);
        return { rating: r, n: found ? Number(found.n) : 0 };
      });

      res.render('instructor/courses/ratings', {
        title: `Ratings - ${courseRows[0].title}`,
        layout: 'layouts/instructor-layout',
        currentUser: req.user,
        currentPage: 'courses',
        course: courseRows[0],
        avgRating: summaryRows[0] ? summaryRows[0].avg_rating : null,
        ratingCount: summaryRows[0] ? Number(summaryRows[0].rating_count) : 0,
        distribution,
        trend: (trendRows || []).slice().reverse(),
        comments: commentRows || [],
        pageTitle: 'Rating Trends',
        breadcrumbs: [
          { title: 'Courses', url: '/instructor/courses' },
          { title: courseRows[0].course_code || 'Course', url: `/instructor/courses/${courseId}` },
          { title: 'Ratings', active: true }
        ]
      });
    } catch (error) {
      console.error('Course ratings error:', error);
      req.flash('error_msg', 'Error loading rating trends');
      res.redirect('/instructor/courses');
    }
  }),

  downloadSubmission: asyncHandler(async (req, res) => {
    try {
      const { submissionId } = req.params;
      const instructorId = req.user.id;

      const [rows] = await db.query(`
        SELECT s.file_path, s.file_name, c.teacher_id
        FROM submissions s
        JOIN assignments a ON s.assignment_id = a.id
        JOIN courses c ON a.course_id = c.id
        WHERE s.id = ?
      `, [submissionId]);

      if (!rows.length || rows[0].teacher_id !== instructorId) {
        req.flash('error_msg', 'Submission not found or access denied');
        return res.redirect('/instructor/submissions');
      }
      if (!rows[0].file_path) {
        req.flash('error_msg', 'This submission has no file attachment');
        return res.redirect(`/instructor/submissions/${submissionId}`);
      }

      // Blob refs are proxied (keeping the student's original filename);
      // local refs stream from disk with the same traversal guard as before.
      try {
        await storageService.streamToResponse(res, rows[0].file_path, rows[0].file_name);
      } catch (streamErr) {
        console.error('Submission download error:', streamErr.message);
        req.flash('error_msg', 'File not found or storage unavailable');
        return res.redirect(`/instructor/submissions/${submissionId}`);
      }
    } catch (error) {
      console.error('Download submission error:', error);
      req.flash('error_msg', 'Error downloading submission');
      res.redirect('/instructor/submissions');
    }
  }),

  manageGrades: asyncHandler(async (req, res) => {
    try {
      const instructorId = req.user.id;

      const [courses] = await db.query(`
        SELECT c.id, c.title, c.course_code,
               (SELECT COUNT(*) FROM enrollments e WHERE e.course_id = c.id AND e.status = 'active') as student_count,
               (SELECT COUNT(*) FROM assignments a WHERE a.course_id = c.id) as assignment_count,
               (SELECT COUNT(*) FROM submissions s JOIN assignments a2 ON s.assignment_id = a2.id WHERE a2.course_id = c.id) as submission_count
        FROM courses c
        WHERE c.teacher_id = ?
        ORDER BY c.title
      `, [instructorId]);

      res.render('instructor/grades/manage', {
        title: 'Manage Grades - EduLMS',
        layout: 'layouts/instructor-layout',
        currentUser: req.user,
        currentPage: 'grades',
        courses,
        pageTitle: 'Manage Grades',
        breadcrumbs: [{ title: 'Grades', url: '/instructor/grades/manage', active: true }]
      });
    } catch (error) {
      console.error('Manage grades error:', error);
      req.flash('error_msg', 'Error loading courses for grading');
      res.redirect('/instructor/dashboard');
    }
  }),

  showGradeEntry: asyncHandler(async (req, res) => {
    try {
      const instructorId = req.user.id;
      const courseId = req.query.courseId || '';
      const assignmentId = req.query.assignmentId || '';

      const [courses] = await db.query(
        'SELECT id, title, course_code FROM courses WHERE teacher_id = ? ORDER BY title',
        [instructorId]
      );

      let assignments = [];
      let students = [];
      let selectedAssignment = null;

      if (courseId) {
        [assignments] = await db.query(
          'SELECT id, title, max_points, due_date FROM assignments WHERE course_id = ? ORDER BY due_date',
          [courseId]
        );
        if (assignmentId) {
          selectedAssignment = assignments.find(a => a.id == assignmentId) || null;
          if (selectedAssignment) {
            [students] = await db.query(`
              SELECT u.id as user_id, u.name, u.student_id,
                     s.id as submission_id, s.status as submission_status, s.submitted_at, s.is_late,
                     g.points_earned, g.grade, g.feedback
              FROM enrollments e
              JOIN users u ON e.student_id = u.id
              LEFT JOIN submissions s ON s.assignment_id = ? AND s.student_id = u.id
              LEFT JOIN grades g ON g.submission_id = s.id
              WHERE e.course_id = ? AND e.status = 'active'
              ORDER BY u.name
            `, [selectedAssignment.id, courseId]);
          }
        }
      }

      res.render('instructor/grades/entry', {
        title: 'Grade Entry - EduLMS',
        layout: 'layouts/instructor-layout',
        currentUser: req.user,
        currentPage: 'grades',
        courses,
        assignments,
        selectedCourseId: courseId,
        selectedAssignment,
        students,
        pageTitle: 'Grade Entry',
        breadcrumbs: [
          { title: 'Grades', url: '/instructor/grades/manage' },
          { title: 'Entry', url: '/instructor/grades/entry', active: true }
        ]
      });
    } catch (error) {
      console.error('Show grade entry error:', error);
      req.flash('error_msg', 'Error loading grade entry');
      res.redirect('/instructor/grades/manage');
    }
  }),

  enterGrade: asyncHandler(async (req, res) => {
    try {
      const instructorId = req.user.id;
      const { assignment_id } = req.body;

      const grades = {};
      for (const [key, value] of Object.entries(req.body)) {
        const match = /^grades_(\d+)$/.exec(key);
        if (match) grades[match[1]] = value;
      }

      if (!assignment_id || Object.keys(grades).length === 0) {
        req.flash('error_msg', 'No grades submitted');
        return res.redirect('/instructor/grades/entry');
      }

      const [aRows] = await db.query(
        'SELECT a.id, a.max_points, a.course_id, c.teacher_id FROM assignments a JOIN courses c ON a.course_id = c.id WHERE a.id = ?',
        [assignment_id]
      );
      if (!aRows.length || aRows[0].teacher_id !== instructorId) {
        req.flash('error_msg', 'Assignment not found or access denied');
        return res.redirect('/instructor/grades/entry');
      }
      const assignment = aRows[0];

      let graded = 0;
      let firstError = null;
      for (const [submissionId, rawPoints] of Object.entries(grades)) {
        if (rawPoints === '' || rawPoints === null || rawPoints === undefined) continue;
        const points = Number(rawPoints);
        if (isNaN(points) || points < 0 || points > assignment.max_points) {
          if (!firstError) firstError = 'invalid points value';
          continue;
        }
        try {
          await Instructor.gradeSubmission(submissionId, instructorId, {
            points_earned: points,
            grade: letterFor(points, assignment.max_points),
            feedback: ''
          });
          graded++;
        } catch (e) {
          if (!firstError) firstError = e.message;
        }
      }

      if (graded > 0) {
        req.flash('success_msg', `${graded} grade(s) saved`);
      } else {
        req.flash('error_msg', `No grades saved${firstError ? ': ' + firstError : ''}`);
      }
      res.redirect(`/instructor/grades/entry?courseId=${assignment.course_id}&assignmentId=${assignment_id}`);
    } catch (error) {
      console.error('Enter grade error:', error);
      req.flash('error_msg', 'Error saving grades');
      res.redirect('/instructor/grades/entry');
    }
  }),

  gradeReport: asyncHandler(async (req, res) => {
    try {
      const instructorId = req.user.id;
      const courseId = req.query.courseId || '';

      const [courses] = await db.query(
        'SELECT id, title, course_code FROM courses WHERE teacher_id = ? ORDER BY title',
        [instructorId]
      );

      let selectedCourse = null;
      let assignmentStats = [];
      let summary = { assignments: 0, submissions: 0, graded: 0, avgPoints: null };

      if (courseId) {
        selectedCourse = courses.find(c => c.id == courseId) || null;
        if (selectedCourse) {
          const [rows] = await db.query(`
            SELECT a.id, a.title, a.max_points, a.due_date, a.status,
                   COUNT(DISTINCT s.id) as submission_count,
                   COUNT(g.id) as graded_count,
                   AVG(g.points_earned) as avg_points,
                   MAX(g.points_earned) as best_points,
                   MIN(g.points_earned) as lowest_points
            FROM assignments a
            LEFT JOIN submissions s ON s.assignment_id = a.id
            LEFT JOIN grades g ON g.submission_id = s.id
            WHERE a.course_id = ?
            GROUP BY a.id
            ORDER BY a.due_date DESC
          `, [courseId]);
          assignmentStats = rows;

          const [avgRow] = await db.query(`
            SELECT AVG(g.points_earned) as avg_points, COUNT(g.id) as graded_count
            FROM grades g
            JOIN submissions s ON g.submission_id = s.id
            JOIN assignments a ON s.assignment_id = a.id
            WHERE a.course_id = ?
          `, [courseId]);

          summary = {
            assignments: rows.length,
            submissions: rows.reduce((t, r) => t + Number(r.submission_count || 0), 0),
            graded: Number(avgRow[0].graded_count || 0),
            avgPoints: avgRow[0].avg_points
          };
        }
      }

      res.render('instructor/grades/report', {
        title: 'Grade Report - EduLMS',
        layout: 'layouts/instructor-layout',
        currentUser: req.user,
        currentPage: 'grades',
        courses,
        selectedCourse,
        assignmentStats,
        summary,
        pageTitle: 'Grade Report',
        breadcrumbs: [
          { title: 'Grades', url: '/instructor/grades/manage' },
          { title: 'Report', url: '/instructor/grades/report', active: true }
        ]
      });
    } catch (error) {
      console.error('Grade report error:', error);
      req.flash('error_msg', 'Error loading grade report');
      res.redirect('/instructor/grades/manage');
    }
  }),

  generateGradePDF: asyncHandler(async (req, res) => {
    try {
      const instructorId = req.user.id;
      const { assignmentId } = req.query;

      if (!assignmentId) {
        req.flash('error_msg', 'Choose an assignment to export from the grade report');
        return res.redirect('/instructor/grades/report');
      }

      const [aRows] = await db.query(
        'SELECT a.*, c.title as course_title, c.course_code FROM assignments a JOIN courses c ON a.course_id = c.id WHERE a.id = ? AND c.teacher_id = ?',
        [assignmentId, instructorId]
      );
      if (!aRows.length) {
        req.flash('error_msg', 'Assignment not found or access denied');
        return res.redirect('/instructor/grades/report');
      }
      const assignment = aRows[0];

      const [submissions] = await db.query(`
        SELECT u.name as student_name, u.student_id, u.email,
               s.submitted_at, s.status, s.is_late,
               g.points_earned, g.grade, g.feedback
        FROM enrollments e
        JOIN users u ON e.student_id = u.id
        LEFT JOIN submissions s ON s.assignment_id = ? AND s.student_id = u.id
        LEFT JOIN grades g ON g.submission_id = s.id
        WHERE e.course_id = ? AND e.status = 'active'
        ORDER BY u.name
      `, [assignmentId, assignment.course_id]);

      const pdfService = require('../../services/pdfService');
      const buffer = await pdfService.generateAssignmentReport(assignment, submissions);

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="grade-report-${assignment.id}.pdf"`);
      res.send(buffer);
    } catch (error) {
      console.error('Generate grade PDF error:', error);
      req.flash('error_msg', 'Error generating PDF report');
      res.redirect('/instructor/grades/report');
    }
  }),

  gradebook: asyncHandler(async (req, res) => {
    const { courseId } = req.params;
    res.redirect(`/instructor/gradebook?courseId=${courseId}`);
  }),

  // ---------- Attendance ----------

  // Session QR for student self check-in (JSON: token + data-URL image)
  attendanceQr: asyncHandler(async (req, res) => {
    try {
      const { courseId, date } = req.query;
      const instructorId = req.user.id;
      const sessionDate = /^\d{4}-\d{2}-\d{2}$/.test(String(date || '')) ? date : new Date().toISOString().slice(0, 10);

      const [courseRows] = await db.query(
        'SELECT id, title, course_code, teacher_id FROM courses WHERE id = ? AND teacher_id = ?',
        [courseId, instructorId]
      );
      if (!courseRows.length) {
        return res.status(404).json({ success: false, message: 'Course not found or access denied' });
      }

      const crypto = require('crypto');
      const secret = process.env.SESSION_SECRET || 'edulms-attendance';
      const token = crypto.createHash('sha256')
        .update(`${courseId}|${sessionDate}|${courseRows[0].teacher_id}|${secret}`)
        .digest('hex').slice(0, 32);

      const origin = `${req.protocol}://${req.get('host')}`;
      const url = `${origin}/student/attendance/checkin?token=${token}&courseId=${courseId}&date=${sessionDate}`;
      const QRCode = require('qrcode');
      const qrDataUrl = await QRCode.toDataURL(url, { margin: 1, width: 260, color: { dark: '#004289', light: '#ffffff' } });

      res.json({
        success: true,
        token,
        url,
        qrDataUrl,
        courseId: Number(courseId),
        date: sessionDate,
        course: courseRows[0].title
      });
    } catch (error) {
      console.error('Attendance QR error:', error);
      res.status(500).json({ success: false, message: 'Error generating QR code' });
    }
  }),

  // CSV export of recorded attendance for a course (+ optional date range)
  exportAttendanceCsv: asyncHandler(async (req, res) => {
    try {
      const { courseId, from, to } = req.query;
      const [courseRows] = await db.query(
        'SELECT id, title, course_code FROM courses WHERE id = ? AND teacher_id = ?',
        [courseId, req.user.id]
      );
      if (!courseRows.length) {
        req.flash('error_msg', 'Course not found or access denied');
        return res.redirect('/instructor/attendance/view');
      }
      const rows = await Attendance.getByCourse(courseId, from || null, to || null);
      const csvCell = (v) => {
        const s = String(v == null ? '' : v);
        return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
      };
      const lines = [['session_date', 'student', 'student_number', 'status', 'remarks'].join(',')];
      (rows || []).forEach(r => {
        lines.push([
          fmtD(r.session_date), r.student_name, r.student_number, r.status, r.remarks || ''
        ].map(csvCell).join(','));
      });
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="attendance-${courseRows[0].course_code || courseId}.csv"`);
      res.send(lines.join('\r\n'));
    } catch (error) {
      console.error('Attendance export error:', error);
      req.flash('error_msg', 'Error exporting attendance');
      res.redirect('/instructor/attendance/view');
    }
  }),

  showTakeAttendance: asyncHandler(async (req, res) => {
    try {
      const instructorId = req.user.id;
      const { courseId } = req.query;
      const sessionDate = req.query.date || new Date().toISOString().slice(0, 10);

      const [courses] = await db.query(
        'SELECT id, title, course_code FROM courses WHERE teacher_id = ?',
        [instructorId]
      );

      if (!courseId && courses.length === 0) {
        return res.render('instructor/attendance/take', {
          title: 'Take Attendance - EduLMS',
          layout: 'layouts/instructor-layout',
          currentUser: req.user,
          currentPage: 'attendance',
          courses: [],
          students: [],
          sessions: [],
          selectedCourseId: null,
          sessionDate,
          attendance: {}
        });
      }

      const selectedCourseId = courseId || courses[0].id;

      // Instructors only take attendance for their own courses
      const owns = courses.some((course) => String(course.id) === String(selectedCourseId));
      if (!owns && req.user.role_name !== 'admin') {
        req.flash('error_msg', 'You can only take attendance for your own courses');
        return res.redirect('/instructor/attendance/view');
      }

      const students = await Attendance.getSession(selectedCourseId, sessionDate);

      // Timetable sessions on the selected date (quick-jump chips)
      const dayNum = (new Date(sessionDate + 'T00:00:00').getDay() + 6) % 7 + 1; // 1=Mon..7=Sun
      let sessions = [];
      try {
        const [tRows] = await db.query(`
          SELECT t.id, t.course_id, t.start_time, t.end_time, t.room,
                 c.title as course_title, c.course_code
          FROM timetable_entries t
          JOIN courses c ON t.course_id = c.id
          WHERE (t.teacher_id = ? OR c.teacher_id = ?) AND t.day_of_week = ?
          ORDER BY t.start_time
        `, [instructorId, instructorId, dayNum]);
        sessions = tRows || [];
      } catch { /* timetable optional */ }

      res.render('instructor/attendance/take', {
        title: 'Take Attendance - EduLMS',
        layout: 'layouts/instructor-layout',
        currentUser: req.user,
        currentPage: 'attendance',
        courses,
        students,
        sessions,
        selectedCourseId,
        sessionDate,
        attendance: students.reduce((map, row) => {
          if (row.status) map[String(row.student_id)] = row.status;
          return map;
        }, {})
      });
    } catch (error) {
      console.error('Show take attendance error:', error);
      req.flash('error_msg', 'Error loading attendance form');
      res.redirect('/instructor/dashboard');
    }
  }),

  takeAttendance: asyncHandler(async (req, res) => {
    try {
      const instructorId = req.user.id;
      const courseId = Array.isArray(req.body.courseId) ? req.body.courseId[0] : req.body.courseId;
      const sessionDate = req.body.sessionDate || req.body.date;
      const rawRecords = req.body.records;
      const records = Array.isArray(rawRecords)
        ? rawRecords
        : (rawRecords && typeof rawRecords === 'object' ? Object.values(rawRecords) : []);

      if (!courseId || !sessionDate) {
        return res.status(400).json({ success: false, message: 'courseId and sessionDate are required' });
      }
      if (records.length === 0) {
        return res.status(400).json({ success: false, message: 'No attendance records provided' });
      }

      const [owns] = await db.query(
        'SELECT id FROM courses WHERE id = ? AND teacher_id = ?',
        [courseId, instructorId]
      );
      if (owns.length === 0 && req.user.role_name !== 'admin') {
        return res.status(403).json({ success: false, message: 'You do not teach this course' });
      }

      const sanitized = records
        .filter((record) => record && record.student_id)
        .map((record) => ({
          student_id: Number(record.student_id),
          status: Attendance.VALID_STATUSES.includes(record.status) ? record.status : 'present',
          remarks: record.remarks || null
        }));

      await Attendance.recordSession(courseId, sessionDate, sanitized, instructorId);

      // Notify students marked absent (dedupe per course + date)
      const absent = sanitized.filter(r => r.status === 'absent');
      if (absent.length) {
        const [cRows] = await db.query('SELECT title FROM courses WHERE id = ?', [courseId]);
        const courseTitle = cRows.length ? cRows[0].title : 'the course';
        const dateKey = Number(String(sessionDate).replace(/-/g, '').slice(0, 8));
        for (const rec of absent) {
          await db.query(
            'DELETE FROM notifications WHERE user_id = ? AND related_type = ? AND related_id = ? AND title = ?',
            [rec.student_id, 'attendance', dateKey, 'Marked absent']
          ).catch(() => {});
          await db.query(
            'INSERT INTO notifications (user_id, title, message, type, related_id, related_type) VALUES (?, ?, ?, ?, ?, ?)',
            [rec.student_id, 'Marked absent', `You were marked absent in ${courseTitle} on ${sessionDate}.`, 'warning', dateKey, 'attendance']
          ).catch(() => {});
        }
      }

      res.json({ success: true, message: `Attendance recorded for ${sanitized.length} student(s)` });
    } catch (error) {
      console.error('Take attendance error:', error);
      res.status(500).json({ success: false, message: 'Error recording attendance', error: error.message });
    }
  }),

  viewAttendance: asyncHandler(async (req, res) => {
    try {
      const instructorId = req.user.id;
      const { courseId, from, to } = req.query;

      const [courses] = await db.query(
        'SELECT id, title, course_code FROM courses WHERE teacher_id = ?',
        [instructorId]
      );

      let sessions = [];
      let summary = [];
      let selectedCourseId = courseId || (courses[0] && courses[0].id) || null;

      if (selectedCourseId) {
        sessions = await Attendance.getSessions(selectedCourseId);
        summary = await Attendance.getCourseSummary(selectedCourseId, from || null, to || null);
      }

      res.render('instructor/attendance/view', {
        title: 'Attendance - EduLMS',
        layout: 'layouts/instructor-layout',
        currentUser: req.user,
        currentPage: 'attendance',
        courses,
        selectedCourseId,
        sessions,
        summary,
        filters: { from: from || '', to: to || '' }
      });
    } catch (error) {
      console.error('View attendance error:', error);
      req.flash('error_msg', 'Error loading attendance');
      res.redirect('/instructor/dashboard');
    }
  }),

  attendanceReports: asyncHandler(async (req, res) => {
    try {
      const instructorId = req.user.id;
      const { courseId, from, to } = req.query;

      const [courses] = await db.query(
        'SELECT id, title, course_code FROM courses WHERE teacher_id = ?',
        [instructorId]
      );

      let summary = [];
      let totals = { total_sessions: 0, present: 0, absent: 0, late: 0, excused: 0 };
      let selectedCourseId = courseId || (courses[0] && courses[0].id) || null;

      if (selectedCourseId) {
        summary = await Attendance.getCourseSummary(selectedCourseId, from || null, to || null);
        const rows = await Attendance.getByCourse(selectedCourseId, from || null, to || null);
        totals = rows.reduce((acc, row) => {
          acc.total_sessions += 1;
          acc[row.status] = (acc[row.status] || 0) + 1;
          return acc;
        }, { total_sessions: 0, present: 0, absent: 0, late: 0, excused: 0 });
      }

      res.render('instructor/attendance/reports', {
        title: 'Attendance Reports - EduLMS',
        layout: 'layouts/instructor-layout',
        currentUser: req.user,
        currentPage: 'attendance',
        courses,
        selectedCourseId,
        summary,
        totals,
        lowAttendance: summary.filter((row) => Number(row.attendance_rate) < 75),
        filters: { from: from || '', to: to || '' }
      });
    } catch (error) {
      console.error('Attendance reports error:', error);
      req.flash('error_msg', 'Error loading attendance reports');
      res.redirect('/instructor/attendance/view');
    }
  }),

  viewProfile: asyncHandler(async (req, res) => {
    try {
      const instructorId = req.user.id;
      const profile = await Instructor.getProfile(instructorId);

      res.render('instructor/profile/view', {
        title: 'My Profile - EduLMS',
        layout: 'layouts/instructor-layout',
        currentUser: req.user,
        currentPage: 'profile',
        profile,
        pageTitle: 'Instructor Profile',
        breadcrumbs: [
          { title: 'Profile', url: '/instructor/profile', active: true }
        ]
      });
    } catch (error) {
      console.error('View profile error:', error);
      req.flash('error_msg', 'Error loading profile');
      res.redirect('/instructor/dashboard');
    }
  }),

  showEditProfile: asyncHandler(async (req, res) => {
    try {
      const instructorId = req.user.id;
      const profile = await Instructor.getProfile(instructorId);

      res.render('instructor/profile/edit', {
        title: 'Edit Profile - EduLMS',
        layout: 'layouts/instructor-layout',
        currentUser: req.user,
        currentPage: 'profile',
        profile,
        pageTitle: 'Edit My Profile',
        breadcrumbs: [
          { title: 'Profile', url: '/instructor/profile' },
          { title: 'Edit', url: '/instructor/profile/edit', active: true }
        ]
      });
    } catch (error) {
      console.error('Show edit profile error:', error);
      req.flash('error_msg', 'Error loading profile for editing');
      res.redirect('/instructor/profile');
    }
  }),

  updateProfile: asyncHandler(async (req, res) => {
    try {
      const instructorId = req.user.id;
      const { name, email, phone, bio } = req.body;

      if (!name || !String(name).trim() || !email || !String(email).trim()) {
        req.flash('error_msg', 'Name and email are required');
        return res.redirect('/instructor/profile/edit');
      }

      await db.query(`
        UPDATE users SET name = ?, email = ?, phone = ?, bio = ?
        WHERE id = ?
      `, [name, email, phone, bio, instructorId]);

      req.flash('success_msg', 'Profile updated successfully');
      res.redirect('/instructor/profile');
    } catch (error) {
      console.error('Update profile error:', error);
      req.flash('error_msg', 'Error updating profile: ' + error.message);
      res.redirect('/instructor/profile/edit');
    }
  }),

  listNotifications: asyncHandler(async (req, res) => {
    try {
const instructorId = req.user.id;
      const [courses] = await db.query(
        'SELECT id, title, course_code FROM courses WHERE teacher_id = ?',
        [instructorId]
      );
      const [notifications] = await db.query(
        `SELECT n.*, c.title as course_title
         FROM notifications n
         LEFT JOIN courses c ON n.related_type = 'course' AND n.related_id = c.id
         WHERE n.user_id = ? OR (n.related_type = 'course' AND n.related_id IN (
           SELECT id FROM courses WHERE teacher_id = ?
         ))
         ORDER BY n.created_at DESC
         LIMIT 50`,
        [instructorId, instructorId]
      );

      res.render('instructor/notifications/list', {
        title: 'Notifications - EduLMS',
        layout: 'layouts/instructor-layout',
        currentUser: req.user,
        currentPage: 'notifications',
        notifications,
        courses,
        pageTitle: 'My Notifications',
        breadcrumbs: [
          { title: 'Notifications', url: '/instructor/notifications', active: true }
        ]
      });
    } catch (error) {
      console.error('List notifications error:', error);
      req.flash('error_msg', 'Error loading notifications');
      res.redirect('/instructor/dashboard');
    }
  }),

  showCreateNotification: asyncHandler(async (req, res) => {
    try {
      const instructorId = req.user.id;
      const [courses] = await db.query('SELECT id, title, course_code FROM courses WHERE teacher_id = ?', [instructorId]);

      res.render('instructor/notifications/create', {
        title: 'Send Notification - EduLMS',
        layout: 'layouts/instructor-layout',
        currentUser: req.user,
        currentPage: 'notifications',
        courses,
        pageTitle: 'Compose Notification',
        breadcrumbs: [
          { title: 'Notifications', url: '/instructor/notifications' },
          { title: 'Compose', url: '/instructor/notifications/create', active: true }
        ]
      });
    } catch (error) {
      console.error('Show create notification error:', error);
      req.flash('error_msg', 'Error loading courses for notification');
      res.redirect('/instructor/notifications');
    }
  }),

  createNotification: asyncHandler(async (req, res) => {
    try {
      const { courseId, title, message, type } = req.body;
      const instructorId = req.user.id;

      if (!courseId || !title || !message) {
        req.flash('error_msg', 'Course, title and message are required');
        return res.redirect('/instructor/notifications/create');
      }

      const [courseRows] = await db.query(
        'SELECT id FROM courses WHERE id = ? AND teacher_id = ?',
        [courseId, instructorId]
      );
      if (!courseRows.length) {
        req.flash('error_msg', 'Course not found or access denied');
        return res.redirect('/instructor/notifications/create');
      }

      // Get all students enrolled in the course
      const [students] = await db.query(
        'SELECT student_id FROM enrollments WHERE course_id = ? AND status = "active"',
        [courseId]
      );

      if (students.length === 0) {
        req.flash('error_msg', 'No active students are enrolled in this course');
        return res.redirect('/instructor/notifications/create');
      }

      // Create notifications for each student
      const notificationPromises = students.map(student =>
        db.query(
          'INSERT INTO notifications (user_id, title, message, type, related_id, related_type) VALUES (?, ?, ?, ?, ?, ?)',
          [student.student_id, title, message, type || 'info', courseId, 'course']
        )
      );

      await Promise.all(notificationPromises);

      req.flash('success_msg', `Notification sent to ${students.length} students`);
      res.redirect('/instructor/notifications');
    } catch (error) {
      console.error('Create notification error:', error);
      req.flash('error_msg', 'Error sending notification');
      res.redirect('/instructor/notifications/create');
    }
  }),

  viewNotification: asyncHandler(async (req, res) => {
    try {
      const { notificationId } = req.params;
      const instructorId = req.user.id;

      const [notifications] = await db.query(
        'SELECT * FROM notifications WHERE id = ? AND user_id = ?',
        [notificationId, instructorId]
      );

      if (notifications.length === 0) {
        req.flash('error_msg', 'Notification not found');
        return res.redirect('/instructor/notifications');
      }

      // Mark as read
      await db.query('UPDATE notifications SET status = "read" WHERE id = ?', [notificationId]);

      res.render('instructor/notifications/view', {
        title: 'View Notification - EduLMS',
        layout: 'layouts/instructor-layout',
        currentUser: req.user,
        currentPage: 'notifications',
        notification: notifications[0],
        pageTitle: 'Notification Details',
        breadcrumbs: [
          { title: 'Notifications', url: '/instructor/notifications' },
          { title: 'View', url: `/instructor/notifications/${notificationId}`, active: true }
        ]
      });
    } catch (error) {
      console.error('View notification error:', error);
      req.flash('error_msg', 'Error loading notification');
      res.redirect('/instructor/notifications');
    }
  }),

  showGradebook: asyncHandler(async (req, res) => {
    try {
      const instructorId = req.user.id;
      const { courseId } = req.query;

      const [courses] = await db.query('SELECT id, title, course_code FROM courses WHERE teacher_id = ?', [instructorId]);

      let selectedCourse = null;
      let students = [];
      let assignments = [];
      let gradeData = {};

      if (courseId) {
        selectedCourse = courses.find(c => c.id == courseId);
        if (selectedCourse) {
          [students] = await db.query(`
            SELECT u.id, u.name
            FROM users u
            JOIN enrollments e ON u.id = e.student_id
            WHERE e.course_id = ? AND e.status = 'active'
          `, [courseId]);

          [assignments] = await db.query(`
            SELECT id, title, max_points
            FROM assignments
            WHERE course_id = ?
            ORDER BY due_date ASC
          `, [courseId]);

          const [grades] = await db.query(`
            SELECT s.student_id, s.assignment_id, g.points_earned, g.grade
            FROM submissions s
            JOIN assignments a ON s.assignment_id = a.id
            LEFT JOIN grades g ON g.submission_id = s.id
            WHERE a.course_id = ?
          `, [courseId]);

          grades.forEach(s => {
            if (!gradeData[s.student_id]) gradeData[s.student_id] = {};
            gradeData[s.student_id][s.assignment_id] = s.points_earned != null ? s.points_earned : s.grade;
          });
        }
      }

      res.render('instructor/grades/gradebook', {
        title: 'Gradebook - EduLMS',
        layout: 'layouts/instructor-layout',
        currentUser: req.user,
        currentPage: 'gradebook',
        courses,
        selectedCourse,
        students,
        assignments,
        gradeData,
        pageTitle: 'Course Gradebook',
        breadcrumbs: [
          { title: 'Gradebook', url: '/instructor/gradebook', active: true }
        ]
      });
    } catch (error) {
      console.error('Gradebook error:', error);
      req.flash('error_msg', 'Error loading gradebook');
      res.redirect('/instructor/dashboard');
    }
  }),

  showAnalytics: asyncHandler(async (req, res) => {
    try {
      const instructorId = req.user.id;

// Basic stats for analytics dashboard
  const [stats] = await db.query(`
    SELECT
    (SELECT COUNT(*) FROM courses WHERE teacher_id = ?) as total_courses,
          (SELECT COUNT(*) FROM enrollments e JOIN courses c ON e.course_id = c.id WHERE c.teacher_id = ?) as total_enrolled,
          (SELECT COUNT(*) FROM assignments a JOIN courses c ON a.course_id = c.id WHERE c.teacher_id = ?) as total_assignments,
          (SELECT COUNT(*) FROM submissions s JOIN assignments a ON s.assignment_id = a.id JOIN courses c ON a.course_id = c.id WHERE c.teacher_id = ?) as total_submissions
      `, [instructorId, instructorId, instructorId, instructorId]);

// Grade distribution (grades live in the grades table, not on submissions)
  const [gradeDistribution] = await db.query(`
    SELECT
    CASE
    WHEN g.points_earned/a.max_points >= 0.9 THEN 'A'
    WHEN g.points_earned/a.max_points >= 0.8 THEN 'B'
    WHEN g.points_earned/a.max_points >= 0.7 THEN 'C'
    WHEN g.points_earned/a.max_points >= 0.6 THEN 'D'
    ELSE 'F'
    END as letter_grade,
    COUNT(*) as count
    FROM grades g
    JOIN submissions s ON g.submission_id = s.id
    JOIN assignments a ON s.assignment_id = a.id
    JOIN courses c ON a.course_id = c.id
        WHERE c.teacher_id = ? AND g.points_earned IS NOT NULL
        GROUP BY letter_grade
      `, [instructorId]);

// Real quality metrics (these replace the old hardcoded badges)
  const [metrics] = await db.query(`
    SELECT
      (SELECT COUNT(*) FROM submissions s
        JOIN assignments a ON s.assignment_id = a.id
        JOIN courses c ON a.course_id = c.id
        WHERE c.teacher_id = ? AND s.status <> 'draft' AND s.is_late = 0) as on_time,
      (SELECT COUNT(*) FROM submissions s
        JOIN assignments a ON s.assignment_id = a.id
        JOIN courses c ON a.course_id = c.id
        WHERE c.teacher_id = ? AND s.status <> 'draft') as graded_base,
      (SELECT COUNT(*) FROM grades g
        JOIN submissions s ON g.submission_id = s.id
        JOIN assignments a ON s.assignment_id = a.id
        JOIN courses c ON a.course_id = c.id
        WHERE c.teacher_id = ?) as graded_count,
      (SELECT ROUND(AVG(ce.rating), 1) FROM course_evaluations ce
        JOIN courses c ON ce.course_id = c.id
        WHERE c.teacher_id = ?) as avg_rating,
      (SELECT COUNT(*) FROM course_evaluations ce
        JOIN courses c ON ce.course_id = c.id
        WHERE c.teacher_id = ?) as rating_count
  `, [instructorId, instructorId, instructorId, instructorId, instructorId]);

  // Per-course breakdown (right column of the distribution card)
  const [courseRows] = await db.query(`
    SELECT c.id, c.title, c.course_code,
           (SELECT COUNT(*) FROM enrollments e WHERE e.course_id = c.id AND e.status = 'active') as enrolled,
           (SELECT COUNT(*) FROM submissions s JOIN assignments a ON s.assignment_id = a.id
             WHERE a.course_id = c.id AND s.status <> 'draft') as submissions,
           (SELECT ROUND(AVG(g.points_earned / a.max_points * 100), 1) FROM grades g
             JOIN submissions s ON g.submission_id = s.id
             JOIN assignments a ON s.assignment_id = a.id
             WHERE a.course_id = c.id) as avg_percent
    FROM courses c
    WHERE c.teacher_id = ?
    ORDER BY c.title
  `, [instructorId]);

res.render('instructor/analytics', {
      title: 'Analytics - EduLMS',
      layout: 'layouts/instructor-layout',
      currentUser: req.user,
      currentPage: 'analytics',
      stats: stats[0],
      grades: gradeDistribution,
      metrics: metrics[0] || {},
      courseRows: courseRows || [],
      pageTitle: 'Performance Analytics',
        breadcrumbs: [
          { title: 'Analytics', url: '/instructor/analytics', active: true }
        ]
      });
    } catch (error) {
      console.error('Analytics error:', error);
      req.flash('error_msg', 'Error loading analytics');
      res.redirect('/instructor/dashboard');
    }
  }),

  studentAnalytics: asyncHandler(async (req, res) => {
    try {
      const instructorId = req.user.id;
      const [rows] = await db.query(`
        SELECT c.id, c.title, c.course_code,
               (SELECT COUNT(*) FROM enrollments e WHERE e.course_id = c.id AND e.status = 'active') as enrolled,
               (SELECT COUNT(DISTINCT s.student_id) FROM submissions s JOIN assignments a ON s.assignment_id = a.id WHERE a.course_id = c.id) as active_submitters,
               (SELECT AVG(g.points_earned) FROM grades g JOIN submissions s ON g.submission_id = s.id JOIN assignments a ON s.assignment_id = a.id WHERE a.course_id = c.id) as avg_points
        FROM courses c
        WHERE c.teacher_id = ?
        ORDER BY c.title
      `, [instructorId]);
      res.json({ success: true, courses: rows });
    } catch (error) {
      console.error('Student analytics error:', error);
      res.status(500).json({ success: false, message: 'Error loading student analytics' });
    }
  }),

  performanceAnalytics: asyncHandler(async (req, res) => {
    try {
      const instructorId = req.user.id;
      const [rows] = await db.query(`
        SELECT c.id, c.title, c.course_code,
               COUNT(DISTINCT a.id) as assignments,
               COUNT(s.id) as submissions,
               AVG(g.points_earned) as avg_points
        FROM courses c
        LEFT JOIN assignments a ON a.course_id = c.id
        LEFT JOIN submissions s ON s.assignment_id = a.id
        LEFT JOIN grades g ON g.submission_id = s.id
        WHERE c.teacher_id = ?
        GROUP BY c.id
        ORDER BY c.title
      `, [instructorId]);
      res.json({ success: true, performance: rows });
    } catch (error) {
      console.error('Performance analytics error:', error);
      res.status(500).json({ success: false, message: 'Error loading performance analytics' });
    }
  }),

  getCourseStats: asyncHandler(async (req, res) => {
    try {
      const instructorId = req.user.id;
      const [rows] = await db.query(`
        SELECT c.id, c.title, c.course_code,
               (SELECT COUNT(*) FROM enrollments e WHERE e.course_id = c.id AND e.status = 'active') as enrolled,
               (SELECT COUNT(*) FROM assignments a WHERE a.course_id = c.id) as assignments,
               (SELECT COUNT(*) FROM submissions s JOIN assignments a ON s.assignment_id = a.id WHERE a.course_id = c.id) as submissions,
               (SELECT COUNT(*) FROM grades g JOIN submissions s ON g.submission_id = s.id JOIN assignments a ON s.assignment_id = a.id WHERE a.course_id = c.id) as graded
        FROM courses c
        WHERE c.teacher_id = ?
        ORDER BY c.title
      `, [instructorId]);
      res.json({ success: true, courses: rows });
    } catch (error) {
      console.error('Course stats error:', error);
      res.status(500).json({ success: false, message: 'Error loading course stats' });
    }
  }),

  getAssignmentStats: asyncHandler(async (req, res) => {
    try {
      const instructorId = req.user.id;
      const { courseId } = req.query;

      let sql = `
        SELECT a.id, a.title, a.status, a.max_points, a.due_date,
               COUNT(DISTINCT s.id) as submission_count,
               COUNT(g.id) as graded_count,
               AVG(g.points_earned) as avg_points
        FROM assignments a
        JOIN courses c ON a.course_id = c.id
        LEFT JOIN submissions s ON s.assignment_id = a.id
        LEFT JOIN grades g ON g.submission_id = s.id
        WHERE c.teacher_id = ?
      `;
      const params = [instructorId];
      if (courseId) {
        sql += ' AND a.course_id = ?';
        params.push(courseId);
      }
      sql += ' GROUP BY a.id ORDER BY a.due_date DESC';

      const [rows] = await db.query(sql, params);
      res.json({ success: true, assignments: rows });
    } catch (error) {
      console.error('Assignment stats error:', error);
      res.status(500).json({ success: false, message: 'Error loading assignment stats' });
    }
  }),

  getStudentPerformance: asyncHandler(async (req, res) => {
    try {
      const instructorId = req.user.id;
      const { studentId } = req.query;

      if (!studentId) {
        return res.status(400).json({ success: false, message: 'studentId is required' });
      }

      const [rows] = await db.query(`
        SELECT g.id, a.title as assignment_title, c.title as course_title, c.course_code,
               g.points_earned, g.grade, a.max_points, g.graded_at
        FROM grades g
        JOIN submissions s ON g.submission_id = s.id
        JOIN assignments a ON s.assignment_id = a.id
        JOIN courses c ON a.course_id = c.id
        WHERE g.student_id = ? AND c.teacher_id = ?
        ORDER BY g.graded_at DESC
      `, [studentId, instructorId]);

      res.json({ success: true, performance: rows });
    } catch (error) {
      console.error('Student performance error:', error);
      res.status(500).json({ success: false, message: 'Error loading student performance' });
    }
  }),

  getPendingSubmissions: asyncHandler(async (req, res) => {
    try {
      const instructorId = req.user.id;
      const [rows] = await db.query(`
        SELECT s.id, s.submitted_at, s.is_late,
               u.name as student_name, u.student_id,
               a.title as assignment_title, a.max_points,
               c.title as course_title, c.course_code
        FROM submissions s
        JOIN assignments a ON s.assignment_id = a.id
        JOIN courses c ON a.course_id = c.id
        JOIN users u ON s.student_id = u.id
        LEFT JOIN grades g ON g.submission_id = s.id
        WHERE c.teacher_id = ? AND g.id IS NULL
        ORDER BY s.submitted_at ASC
        LIMIT 100
      `, [instructorId]);
      res.json({ success: true, pending: rows });
    } catch (error) {
      console.error('Pending submissions error:', error);
      res.status(500).json({ success: false, message: 'Error loading pending submissions' });
    }
  }),

  uploadMaterial: asyncHandler(async (req, res) => {
    try {
      const instructorId = req.user.id;
      const { course_id, title, description, external_url } = req.body;

      if (!course_id || !title) {
        return res.status(400).json({ success: false, message: 'course_id and title are required' });
      }

      const [course] = await db.query(
        'SELECT id FROM courses WHERE id = ? AND teacher_id = ?',
        [course_id, instructorId]
      );
      if (!course.length) {
        return res.status(403).json({ success: false, message: 'Course not found or access denied' });
      }

      // File uploads go through the course-scoped route (multer);
      // this endpoint creates external-link materials
      const [result] = await db.query(
        'INSERT INTO course_materials (course_id, title, description, file_type, is_external, external_url) VALUES (?, ?, ?, ?, 1, ?)',
        [course_id, title, description || null, 'link', external_url || null]
      );

      res.json({ success: true, materialId: result.insertId });
    } catch (error) {
      console.error('Upload material error:', error);
      res.status(500).json({ success: false, message: 'Error creating material' });
    }
  }),

  downloadTemplate: asyncHandler(async (req, res) => {
    const { templateType } = req.params;

    if (templateType === 'grades') {
      const csv = [
        'student_id,email,assignment_id,points_earned,feedback',
        'STU001,student@example.com,1,85,Great work',
        'STU002,student2@example.com,1,72,Keep improving'
      ].join('\r\n');
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', 'attachment; filename="grade-upload-template.csv"');
      return res.send(csv);
    }

    res.status(404).json({ success: false, message: `Unknown template type: ${templateType}` });
  }),

  uploadGrades: asyncHandler(async (req, res) => {
    try {
      const instructorId = req.user.id;
      const csv = String(req.body.csv || req.body.csv_text || '').trim();

      if (!csv) {
        return res.status(400).json({ success: false, message: 'No CSV content provided (body field: csv)' });
      }

      const lines = csv.split(/\r?\n/).filter(l => l.trim());
      const first = lines[0].toLowerCase();
      // The downloadable template is 5-column (student_id,email,assignment_id,points_earned,feedback);
      // plain 3-column rows (student_id,assignment_id,points) are also accepted
      const hasEmailCol = first.includes('email');
      const rows = (first.includes('student') || first.includes('email')) ? lines.slice(1) : lines;

      const result = { imported: 0, skipped: 0, errors: [] };

      for (const line of rows) {
        const cols = line.split(',').map(s => s.trim());
        const studentKey = cols[0];
        const assignmentId = hasEmailCol ? cols[2] : cols[1];
        const pointsRaw = hasEmailCol ? cols[3] : cols[2];
        const rowFeedback = (hasEmailCol ? cols[4] : cols[3]) || '';
        const points = Number(pointsRaw);

        try {
          if (!studentKey || !assignmentId || isNaN(points)) {
            result.skipped++;
            result.errors.push(`"${line}": missing or invalid fields`);
            continue;
          }

          const [uRows] = await db.query(
            "SELECT id FROM users WHERE (student_id = ? OR email = ?) AND role_id = (SELECT id FROM roles WHERE name = 'student')",
            [studentKey, studentKey]
          );
          if (!uRows.length) {
            result.skipped++;
            result.errors.push(`"${line}": student not found`);
            continue;
          }

          const [aRows] = await db.query(
            'SELECT a.id, a.max_points FROM assignments a JOIN courses c ON a.course_id = c.id WHERE a.id = ? AND c.teacher_id = ?',
            [assignmentId, instructorId]
          );
          if (!aRows.length) {
            result.skipped++;
            result.errors.push(`"${line}": assignment not found or not yours`);
            continue;
          }
          if (points < 0 || points > aRows[0].max_points) {
            result.skipped++;
            result.errors.push(`"${line}": points out of range (0-${aRows[0].max_points})`);
            continue;
          }

          const [sRows] = await db.query(
            'SELECT id FROM submissions WHERE assignment_id = ? AND student_id = ?',
            [assignmentId, uRows[0].id]
          );
          if (!sRows.length) {
            result.skipped++;
            result.errors.push(`"${line}": no submission from this student`);
            continue;
          }

          await Instructor.gradeSubmission(sRows[0].id, instructorId, {
            points_earned: points,
            grade: letterFor(points, aRows[0].max_points),
            feedback: rowFeedback
          });
          result.imported++;
        } catch (e) {
          result.skipped++;
          result.errors.push(`"${line}": ${e.message}`);
        }
      }

      res.json({ success: true, ...result });
    } catch (error) {
      console.error('Upload grades error:', error);
      res.status(500).json({ success: false, message: 'Error importing grades' });
    }
  }),

  studentCommunication: asyncHandler(async (req, res) => {
    try {
      const instructorId = req.user.id;
      const { courseId } = req.query;

      let sql = `
        SELECT u.id, u.name, u.email, u.phone, u.student_id,
               GROUP_CONCAT(DISTINCT c.title ORDER BY c.title SEPARATOR ', ') as courses
        FROM users u
        JOIN enrollments e ON e.student_id = u.id
        JOIN courses c ON c.id = e.course_id AND c.teacher_id = ?
        WHERE e.status = 'active'
      `;
      const params = [instructorId];
      if (courseId) {
        sql += ' AND e.course_id = ?';
        params.push(courseId);
      }
      sql += ' GROUP BY u.id ORDER BY u.name';

      const [students] = await db.query(sql, params);
      res.json({ success: true, students });
    } catch (error) {
      console.error('Student communication error:', error);
      res.status(500).json({ success: false, message: 'Error loading students' });
    }
  }),

  sendMessageToStudents: asyncHandler(async (req, res) => {
    try {
      const instructorId = req.user.id;
      const { courseId, title, message, type } = req.body;

      if (!courseId || !title || !message) {
        return res.status(400).json({ success: false, message: 'courseId, title and message are required' });
      }

      const [course] = await db.query(
        'SELECT id FROM courses WHERE id = ? AND teacher_id = ?',
        [courseId, instructorId]
      );
      if (!course.length) {
        return res.status(403).json({ success: false, message: 'Course not found or access denied' });
      }

      const [students] = await db.query(
        "SELECT student_id FROM enrollments WHERE course_id = ? AND status = 'active'",
        [courseId]
      );

      for (const st of students) {
        await db.query(
          'INSERT INTO notifications (user_id, title, message, type, related_id, related_type) VALUES (?, ?, ?, ?, ?, ?)',
          [st.student_id, title, message, type || 'info', courseId, 'course']
        );
      }

      res.json({ success: true, sent: students.length });
    } catch (error) {
      console.error('Send message error:', error);
      res.status(500).json({ success: false, message: 'Error sending message' });
    }
  }),

  courseAnalytics: asyncHandler(async (req, res) => {
    try {
      const instructorId = req.user.id;
      const { courseId } = req.params;

      // With a courseId: single-course detail
      if (courseId) {
        const [course] = await db.query(
          'SELECT id, title, course_code FROM courses WHERE id = ? AND teacher_id = ?',
          [courseId, instructorId]
        );
        if (!course.length) {
          return res.status(403).json({ success: false, message: 'Course not found or access denied' });
        }

        const [stats] = await db.query(`
          SELECT
            (SELECT COUNT(*) FROM enrollments e WHERE e.course_id = ? AND e.status = 'active') as enrolled,
            (SELECT COUNT(*) FROM assignments a WHERE a.course_id = ?) as assignments,
            (SELECT COUNT(*) FROM submissions s JOIN assignments a ON s.assignment_id = a.id WHERE a.course_id = ?) as submissions,
            (SELECT AVG(g.points_earned) FROM grades g JOIN submissions s ON g.submission_id = s.id JOIN assignments a ON s.assignment_id = a.id WHERE a.course_id = ?) as avg_points
        `, [courseId, courseId, courseId, courseId]);

        return res.json({ success: true, course: course[0], stats: stats[0] || {} });
      }

      // Without a courseId: aggregates across all owned courses
      const [rows] = await db.query(`
        SELECT c.id, c.title, c.course_code,
               (SELECT COUNT(*) FROM enrollments e WHERE e.course_id = c.id AND e.status = 'active') as enrolled,
               (SELECT COUNT(*) FROM assignments a WHERE a.course_id = c.id) as assignments,
               (SELECT COUNT(*) FROM submissions s JOIN assignments a ON s.assignment_id = a.id WHERE a.course_id = c.id) as submissions,
               (SELECT AVG(g.points_earned) FROM grades g JOIN submissions s ON g.submission_id = s.id JOIN assignments a ON s.assignment_id = a.id WHERE a.course_id = c.id) as avg_points
        FROM courses c
        WHERE c.teacher_id = ?
        ORDER BY c.title
      `, [instructorId]);

      res.json({ success: true, courses: rows });
    } catch (error) {
      console.error('Course analytics error:', error);
      res.status(500).json({ success: false, message: 'Error loading course analytics' });
    }
  })
};
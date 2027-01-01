const { pool: db } = require('../../../config/database');
const Attendance = require('../../models/Attendance');
const storageService = require('../../services/storageService');
const fs = require('fs');

// Add helpers for initials and data formatting
const Helpers = {
  generateInitials: (user) => {
    if (!user) return 'U';
    if (user.name) {
      const parts = user.name.split(' ');
      if (parts.length > 1) return (parts[0].charAt(0) + parts[parts.length - 1].charAt(0)).toUpperCase();
      return user.name.charAt(0).toUpperCase();
    }
    if (user.username) return user.username.charAt(0).toUpperCase();
    if (user.email) return user.email.charAt(0).toUpperCase();
    return 'U';
  },

  formatDate: (date) => date ? new Date(date).toLocaleDateString() : '',

  // Course progress = share of published assignments actually submitted
  // (same rule as app/utils/helpers.js; the old random placeholder fed the
  // dashboard progress rings and made completedCourses permanently zero)
  calculateCourseProgress: (completed, total) => {
    const done = Number(completed);
    const all = Number(total);
    if (!Number.isFinite(all) || all <= 0) return 0;
    if (!Number.isFinite(done) || done <= 0) return 0;
    return Math.min(100, Math.round((done / all) * 100));
  }
};

// Attendance: read-only view of the student's own record
exports.getAttendance = async (req, res) => {
  try {
    const studentId = req.user.id;

    const [records, summary, enrolled] = await Promise.all([
      Attendance.getByStudent(studentId),
      Attendance.getStudentSummary(studentId),
      db.query(`
        SELECT c.id, c.title, c.course_code
        FROM enrollments e
        JOIN courses c ON e.course_id = c.id
        WHERE e.student_id = ? AND e.status = 'active'
        ORDER BY c.title
      `, [studentId]).then(([r]) => r)
    ]);

    const perCourse = {};
    for (const course of enrolled) {
      const rows = await Attendance.getStudentSummary(studentId, course.id);
      perCourse[String(course.id)] = { course, summary: rows[0] || null };
    }

    res.render('student/attendance', {
      title: 'My Attendance - EduLMS',
      records,
      summary: summary[0] || { total_sessions: 0, present: 0, late: 0, excused: 0, absent: 0, attendance_rate: 0 },
      perCourse
    });
  } catch (error) {
    console.error('Student attendance error:', error);
    req.flash('error_msg', 'Error loading your attendance');
    res.redirect('/student/dashboard');
  }
};

exports.dashboard = async (req, res) => {
  try {
    const studentId = req.user.id;

    // Generate user with initials
    const userWithInitials = {
      ...req.user,
      initials: Helpers.generateInitials(req.user)
    };

    // Parallelize database queries
    const [
      [enrolledCourses],
      [recentActivity],
      [upcomingDeadlines]
    ] = await Promise.all([
      // 1. Get enrolled courses with progress counts
      db.query(`
        SELECT c.*, u.name as instructor_name,
               e.enrolled_at, e.status as enrollment_status,
               (SELECT COUNT(*) FROM assignments a
                 WHERE a.course_id = c.id AND a.status = 'published') AS total_assignments,
               (SELECT COUNT(*) FROM submissions s
                 JOIN assignments a2 ON s.assignment_id = a2.id
                 WHERE a2.course_id = c.id AND s.student_id = ?) AS completed_assignments
        FROM courses c
        JOIN enrollments e ON c.id = e.course_id
        JOIN users u ON c.teacher_id = u.id
        WHERE e.student_id = ? AND e.status = 'active'
        ORDER BY c.title ASC
      `, [studentId, studentId]),

      // 2. Get recent activity
      db.query(`
        (SELECT 
          'submission' as type,
          s.submitted_at as created_at,
          CONCAT('Submitted: ', a.title) as title,
          CONCAT('Assignment in ', c.title) as description,
          'paper-plane' as icon
        FROM submissions s
        JOIN assignments a ON s.assignment_id = a.id
        JOIN courses c ON a.course_id = c.id
        WHERE s.student_id = ? AND s.status != 'draft'
        ORDER BY s.submitted_at DESC
        LIMIT 3)
        
        UNION ALL
        
        (SELECT 
          'grade' as type,
          g.graded_at as created_at,
          CONCAT('Grade received: ', a.title) as title,
          CONCAT('Score: ', g.points_earned, '/', a.max_points) as description,
          'chart-line' as icon
        FROM grades g
        JOIN submissions s ON g.submission_id = s.id
        JOIN assignments a ON g.assignment_id = a.id
        WHERE g.student_id = ?
        ORDER BY g.graded_at DESC
        LIMIT 3)
        
        UNION ALL
        
        (SELECT 
          'enrollment' as type,
          e.enrolled_at as created_at,
          CONCAT('Enrolled in: ', c.title) as title,
          'Course enrollment confirmed' as description,
          'book' as icon
        FROM enrollments e
        JOIN courses c ON e.course_id = c.id
        WHERE e.student_id = ? AND e.status = 'active'
        ORDER BY e.enrolled_at DESC
        LIMIT 2)
        
        ORDER BY created_at DESC
        LIMIT 8
      `, [studentId, studentId, studentId]),

      // 3. Get upcoming deadlines
      db.query(`
        SELECT a.*, c.title as course_name, c.course_code,
               a.due_date as due_date
        FROM assignments a
        JOIN courses c ON a.course_id = c.id
        JOIN enrollments e ON a.course_id = e.course_id
        WHERE e.student_id = ? AND e.status = 'active'
        AND a.status = 'published' 
        AND a.due_date > NOW()
        AND (a.cohort_id IS NULL OR e.cohort_id IS NULL OR e.cohort_id = a.cohort_id)
        AND NOT EXISTS (
          SELECT 1 FROM submissions s 
          WHERE s.assignment_id = a.id AND s.student_id = ? AND s.status != 'draft'
        )
        ORDER BY a.due_date ASC
        LIMIT 5
      `, [studentId, studentId])
    ]);

    // Format deadlines for template
    const formattedDeadlines = upcomingDeadlines.map(deadline => ({
      title: deadline.title,
      course: deadline.course_name,
      dueDate: Helpers.formatDate(deadline.due_date)
    }));

    // Per-course progress from the counts the query already returned
    const coursesWithProgress = enrolledCourses.map(course => ({
      ...course,
      progress: Helpers.calculateCourseProgress(course.completed_assignments, course.total_assignments)
    }));

    // Calculate statistics
    const completedCourses = coursesWithProgress.filter(course => course.progress === 100).length;

    const averageProgress = coursesWithProgress.length > 0
      ? Math.round(coursesWithProgress.reduce((sum, course) => sum + course.progress, 0) / coursesWithProgress.length)
      : 0;

    // School-wide announcements (course-scoped ones live on the course page)
    let schoolAnnouncements = [];
    try {
      const [annRows] = await db.query(`
        SELECT an.title, an.content, an.type, an.created_at
        FROM announcements an
        WHERE an.course_id IS NULL AND an.is_active = 1 AND an.audience IN ('all', 'students')
        ORDER BY an.created_at DESC
        LIMIT 3
      `);
      schoolAnnouncements = annRows || [];
    } catch { /* announcements optional */ }

    // Real approved-certificate count (issue -> approve workflow)
    const [certRows] = await db.query(
      "SELECT COUNT(*) as n FROM certificates WHERE student_id = ? AND status = 'approved'",
      [studentId]
    );
    const certificatesCount = Number(certRows[0].n || 0);

    // Achievement badges derived from real records only (no invented gamification)
    const [perfectRows] = await db.query(
      `SELECT 1 FROM grades
       WHERE student_id = ? AND points_earned IS NOT NULL AND max_points > 0
         AND points_earned >= max_points LIMIT 1`,
      [studentId]
    );
    const submittedCount = coursesWithProgress.reduce((sum, c) => sum + Number(c.completed_assignments || 0), 0);
    const achievements = [];
    if (enrolledCourses.length > 0) {
      achievements.push({ title: `Enrolled in ${enrolledCourses.length} course${enrolledCourses.length === 1 ? '' : 's'}`, icon: 'book' });
    }
    if (submittedCount > 0) {
      achievements.push({ title: `${submittedCount} assignment${submittedCount === 1 ? '' : 's'} submitted`, icon: 'paper-plane' });
    }
    if (completedCourses > 0) {
      achievements.push({ title: `${completedCourses} course${completedCourses === 1 ? '' : 's'} completed`, icon: 'graduation-cap' });
    }
    if (perfectRows.length > 0) {
      achievements.push({ title: 'Perfect score earned', icon: 'star' });
    }
    if (certificatesCount > 0) {
      achievements.push({ title: `${certificatesCount} certificate${certificatesCount === 1 ? '' : 's'} earned`, icon: 'certificate' });
    }

    res.render('student/dashboard', {
      title: 'Student Dashboard - EduLMS',
      user: userWithInitials,
      enrolledCourses: coursesWithProgress,
      recentActivity: recentActivity,
      upcomingDeadlines: formattedDeadlines,
      stats: {
        enrolledCourses: enrolledCourses.length,
        completedCourses: completedCourses,
        averageProgress: averageProgress,
        certificates: certificatesCount
      },
      achievements: achievements,
      schoolAnnouncements
    });

  } catch (error) {
    console.error('Student dashboard error:', error);

    // Even on error, provide basic data to prevent template errors
    const userWithInitials = {
      ...req.user,
      initials: Helpers.generateInitials(req.user)
    };

    req.flash('error_msg', 'Error loading dashboard');
    res.render('student/dashboard', {
      title: 'Student Dashboard - EduLMS',
      user: userWithInitials,
      enrolledCourses: [],
      recentActivity: [],
      upcomingDeadlines: [],
      stats: {
        enrolledCourses: 0,
        completedCourses: 0,
        averageProgress: 0,
        certificates: 0
      },
      achievements: []
    });
  }
};

// Keep your existing methods but add initials support
exports.getAssignments = async (req, res) => {
  try {
    const studentId = req.user.id;

    const [assignments] = await db.query(`
      SELECT a.*, c.title as course_title, c.course_code,
             s.id as submission_id, s.submitted_at, s.status as submission_status,
             s.is_late, g.points_earned, g.grade, g.feedback
      FROM assignments a
      JOIN courses c ON a.course_id = c.id
      JOIN enrollments e ON c.id = e.course_id
      LEFT JOIN submissions s ON a.id = s.assignment_id AND s.student_id = ?
      LEFT JOIN grades g ON s.id = g.submission_id
      WHERE e.student_id = ? AND e.status = 'active'
      AND a.status = 'published'
      AND (a.cohort_id IS NULL OR e.cohort_id IS NULL OR e.cohort_id = a.cohort_id)
      ORDER BY a.due_date ASC
    `, [studentId, studentId]);

    res.render('student/assignments/list', {
      title: 'My Assignments',
      user: {
        ...req.user,
        initials: Helpers.generateInitials(req.user)
      },
      assignments
    });

  } catch (error) {
    console.error('Get assignments error:', error);
    req.flash('error', 'Error loading assignments');
    res.redirect('/student/dashboard');
  }
};

exports.getCourses = async (req, res) => {
  try {
    const studentId = req.user.id;

    const [courses] = await db.query(`
      SELECT c.*, u.name as teacher_name,
             (SELECT e.enrolled_at FROM enrollments e
               WHERE e.course_id = c.id AND e.student_id = ?
               ORDER BY (e.status = 'active') DESC, e.enrolled_at DESC LIMIT 1) as enrolled_at,
             (SELECT e.status FROM enrollments e
               WHERE e.course_id = c.id AND e.student_id = ?
               ORDER BY (e.status = 'active') DESC, e.enrolled_at DESC LIMIT 1) as enrollment_status,
             COUNT(a.id) as assignment_count,
             (SELECT ROUND(AVG(ce.rating), 1) FROM course_evaluations ce WHERE ce.course_id = c.id) as avg_rating,
             (SELECT COUNT(*) FROM course_evaluations ce WHERE ce.course_id = c.id) as rating_count,
             (SELECT ct.status FROM certificates ct WHERE ct.course_id = c.id AND ct.student_id = ? LIMIT 1) as certificate_status
      FROM courses c
      JOIN users u ON c.teacher_id = u.id
      LEFT JOIN assignments a ON a.course_id = c.id AND a.status = 'published'
      WHERE EXISTS (SELECT 1 FROM enrollments e2 WHERE e2.course_id = c.id AND e2.student_id = ?)
      GROUP BY c.id
      ORDER BY c.title ASC
    `, [studentId, studentId, studentId, studentId]);

    res.render('student/courses/list', {
      title: 'My Courses',
      user: {
        ...req.user,
        initials: Helpers.generateInitials(req.user)
      },
      courses
    });

  } catch (error) {
    console.error('Get courses error:', error);
    req.flash('error', 'Error loading courses');
    res.redirect('/student/dashboard');
  }
};

exports.getGrades = async (req, res) => {
  try {
    const studentId = req.user.id;

    const [grades] = await db.query(`
      SELECT g.*, a.title as assignment_title, a.max_points,
             c.title as course_title, c.course_code,
             s.submitted_at, s.is_late
      FROM grades g
      JOIN submissions s ON g.submission_id = s.id
      JOIN assignments a ON g.assignment_id = a.id
      JOIN courses c ON a.course_id = c.id
      WHERE g.student_id = ?
      ORDER BY g.graded_at DESC
    `, [studentId]);

    const [performance] = await db.query(`
      SELECT 
        COUNT(*) as total_assignments,
        AVG(g.points_earned / a.max_points * 100) as average_score,
        SUM(CASE WHEN g.grade IN ('A', 'A-', 'B+', 'B') THEN 1 ELSE 0 END) as good_grades
      FROM grades g
      JOIN assignments a ON g.assignment_id = a.id
      WHERE g.student_id = ?
    `, [studentId]);

    res.render('student/grades/overview', {
      title: 'My Grades',
      user: {
        ...req.user,
        initials: Helpers.generateInitials(req.user)
      },
      grades,
      performance: performance[0] || {}
    });

  } catch (error) {
    console.error('Get grades error:', error);
    req.flash('error', 'Error loading grades');
    res.redirect('/student/dashboard');
  }
};

// Keep your other methods...
// Submit an assignment (multipart: text + optional file)
exports.submitAssignment = async (req, res) => {
  try {
    const { assignmentId } = req.params;
    const studentId = req.user.id;

    const [assignmentRows] = await db.query(`
      SELECT a.*, c.id as course_id
      FROM assignments a
      JOIN courses c ON a.course_id = c.id
      WHERE a.id = ?
    `, [assignmentId]);

    if (!assignmentRows.length) {
      req.flash('error_msg', 'Assignment not found');
      return res.redirect('/student/assignments');
    }
    const assignment = assignmentRows[0];

    const [enrolled] = await db.query(
      "SELECT id FROM enrollments WHERE course_id = ? AND student_id = ? AND status = 'active'",
      [assignment.course_id, studentId]
    );
    if (enrolled.length === 0) {
      req.flash('error_msg', 'You are not enrolled in this course');
      return res.redirect('/student/assignments');
    }

    if (assignment.cohort_id) {
      const [cohortEnrolled] = await db.query(
        "SELECT id FROM enrollments WHERE course_id = ? AND student_id = ? AND status = 'active' AND (cohort_id IS NULL OR cohort_id = ?)",
        [assignment.course_id, studentId, assignment.cohort_id]
      );
      if (cohortEnrolled.length === 0) {
        req.flash('error_msg', 'This assignment is restricted to a different group');
        return res.redirect('/student/assignments');
      }
    }

    if (assignment.status !== 'published') {
      req.flash('error_msg', 'This assignment is not open for submissions');
      return res.redirect(`/student/assignments/${assignmentId}`);
    }

    const isLate = assignment.due_date && new Date(assignment.due_date) < new Date();
    const isDraftSave = req.body.save_draft === '1';

    const [existing] = await db.query(
      'SELECT id, status, file_path, submission_text FROM submissions WHERE assignment_id = ? AND student_id = ?',
      [assignmentId, studentId]
    );
    const existingRow = existing[0] || null;
    if (existingRow && existingRow.status !== 'draft') {
      req.flash('error_msg', 'You have already submitted this assignment');
      return res.redirect(`/student/assignments/${assignmentId}`);
    }

    const submissionText = (req.body.submission_text || '').trim();
    const needsFile = assignment.submission_type === 'file' || assignment.submission_type === 'both';
    const file = req.file;

    if (file && Number(file.size) > Number(assignment.max_file_size || 10 * 1024 * 1024)) {
      await fs.promises.unlink(file.path).catch(() => {});
      req.flash('error_msg', `File is larger than the ${Math.round((assignment.max_file_size || 10485760) / 1048576)}MB limit`);
      return res.redirect(`/student/assignments/${assignmentId}`);
    }

    // Persist the attachment into permanent storage before referencing it:
    // a blob URL on Vercel, or the uploads-relative path locally (same shape
    // as the old relPath, so drafts/resubmits keep working unchanged).
    let relPath = null;
    let storedSize = null;
    if (file) {
      const stored = await storageService.persistUpload(file, 'submissions');
      relPath = stored ? stored.ref : null;
      storedSize = stored && stored.size != null ? stored.size : file.size;
    }

    if (isDraftSave) {
      if (existingRow) {
        await db.query(
          `UPDATE submissions SET submission_text = ?, file_path = COALESCE(?, file_path), file_name = COALESCE(?, file_name),
           file_size = COALESCE(?, file_size), status = 'draft' WHERE id = ?`,
          [submissionText || null, relPath, file ? file.originalname : null, storedSize, existingRow.id]
        );
      } else {
        await db.query(
          `INSERT INTO submissions (assignment_id, student_id, submission_text, file_path, file_name, file_size, status, is_late, submitted_at)
           VALUES (?, ?, ?, ?, ?, ?, 'draft', 0, NULL)`,
          [assignmentId, studentId, submissionText || null, relPath, file ? file.originalname : null, storedSize]
        );
      }
      req.flash('success_msg', 'Draft saved — submit before the deadline to send it to your instructor');
      return res.redirect(`/student/assignments/${assignmentId}`);
    }

    if (assignment.submission_type === 'text' && !submissionText) {
      req.flash('error_msg', 'This assignment requires a written answer');
      return res.redirect(`/student/assignments/${assignmentId}`);
    }
    if (needsFile && !file && !(existingRow && existingRow.file_path)) {
      req.flash('error_msg', 'This assignment requires a file upload');
      return res.redirect(`/student/assignments/${assignmentId}`);
    }

    if (existingRow) {
      await db.query(
        `UPDATE submissions SET submission_text = COALESCE(?, submission_text), file_path = COALESCE(?, file_path),
         file_name = COALESCE(?, file_name), file_size = COALESCE(?, file_size), status = ?, is_late = ?, submitted_at = NOW()
         WHERE id = ?`,
        [submissionText || null, relPath, file ? file.originalname : null, storedSize,
         isLate ? 'late' : 'submitted', isLate ? 1 : 0, existingRow.id]
      );
    } else {
      await db.query(`
        INSERT INTO submissions (assignment_id, student_id, submission_text, file_path, file_name, file_size, status, is_late)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `, [
        assignmentId,
        studentId,
        submissionText || null,
        relPath,
        file ? file.originalname : null,
        storedSize,
        isLate ? 'late' : 'submitted',
        isLate ? 1 : 0
      ]);
    }

    // notify the course instructor
    await db.query(
      'INSERT INTO notifications (user_id, title, message, type, related_id, related_type) VALUES (?, ?, ?, ?, ?, ?)',
      [assignment.teacher_id, 'New submission', `${req.user.name} submitted ${assignment.title}`, 'info', assignmentId, 'assignment']
    ).catch(() => {});

    req.flash('success_msg', isLate ? 'Assignment submitted (late)' : 'Assignment submitted successfully');
    res.redirect(`/student/assignments/${assignmentId}`);
  } catch (error) {
    console.error('Submit assignment error:', error);
    req.flash('error_msg', 'Error submitting assignment');
    res.redirect('/student/assignments');
  }
};

exports.markNotificationAsRead = async (req, res) => {
  try {
    await db.query('UPDATE notifications SET status = ? WHERE id = ? AND user_id = ?', ['read', req.params.notificationId, req.user.id]);
    res.json({ success: true });
  } catch (error) {
    console.error('Mark notification read error:', error);
    res.status(500).json({ success: false, message: 'Error updating notification' });
  }
};

exports.showAvailableCourses = async (req, res) => {
  try {
    const studentId = req.user.id;
    const [courses] = await db.query(`
      SELECT c.*, u.name as instructor_name
      FROM courses c
      JOIN users u ON c.teacher_id = u.id
      WHERE c.status = 'active'
      ORDER BY c.department, c.title
    `);
    const [cohortRows] = await db.query(
      "SELECT id, course_id, name, intake_period FROM cohorts WHERE status IN ('open','active') ORDER BY name"
    );
    const [activeRows] = await db.query(
      "SELECT course_id, cohort_id FROM enrollments WHERE student_id = ? AND status = 'active'",
      [studentId]
    );
    const activePairs = new Set(activeRows.map(r => r.course_id + ':' + (r.cohort_id || 'null')));
    const visible = (courses || []).filter(c => {
      const options = (cohortRows || []).filter(co => Number(co.course_id) === Number(c.id));
      c.cohortOptions = options.filter(co => !activePairs.has(c.id + ':' + co.id));
      if (options.length === 0) {
        return !activePairs.has(c.id + ':null');
      }
      return c.cohortOptions.length > 0;
    });

    const enrolledIds = new Set(activeRows.map(r => Number(r.course_id)));
    let programs = [];
    try {
      const [programRows] = await db.query(
        'SELECT id, name, department, description, duration_weeks FROM programs WHERE is_active = 1 ORDER BY name'
      );
      for (const p of programRows) {
        const [pc] = await db.query(`
          SELECT c.id, c.title, c.course_code
          FROM program_courses pc
          JOIN courses c ON pc.course_id = c.id
          WHERE pc.program_id = ?
          ORDER BY c.title
        `, [p.id]);
        p.courses = pc;
        p.enrolledCount = pc.filter(c => enrolledIds.has(Number(c.id))).length;
        p.complete = pc.length > 0 && p.enrolledCount === pc.length;
      }
      programs = programRows;
    } catch { /* programs are optional */ }

    res.render('student/courses/enroll', {
      title: 'Available Courses',
      user: { ...req.user, initials: Helpers.generateInitials(req.user) },
      courses: visible,
      programs,
      currentPage: 'enroll'
    });
  } catch (error) {
    console.error('Show available courses error:', error);
    req.flash('error', 'Error loading available courses');
    res.redirect('/student/dashboard');
  }
};

exports.viewCourse = async (req, res) => {
  try {
    const { courseId } = req.params;
    const [course] = await db.query(`
      SELECT c.*, u.name as instructor_name
      FROM courses c
      JOIN users u ON c.teacher_id = u.id
      WHERE c.id = ?
    `, [courseId]);

    if (!course.length) {
      req.flash('error', 'Course not found');
      return res.redirect('/student/courses');
    }

    const [materials] = await db.query('SELECT * FROM course_materials WHERE course_id = ?', [courseId]);
    const [assignments] = await db.query(`
      SELECT a.* FROM assignments a
      WHERE a.course_id = ? AND a.status = 'published'
      AND (a.cohort_id IS NULL OR EXISTS (
        SELECT 1 FROM enrollments e2
        WHERE e2.student_id = ? AND e2.course_id = a.course_id AND e2.status = 'active'
        AND (e2.cohort_id IS NULL OR e2.cohort_id = a.cohort_id)
      ))
    `, [courseId, req.user.id]);

    const [enrollRows] = await db.query(
      "SELECT status FROM enrollments WHERE course_id = ? AND student_id = ? ORDER BY (status = 'completed') DESC, enrolled_at DESC LIMIT 1",
      [courseId, req.user.id]
    );
    const [countRows] = await db.query(`
      SELECT (SELECT COUNT(*) FROM assignments a WHERE a.course_id = ? AND a.status = 'published') as published,
             (SELECT COUNT(*) FROM submissions s JOIN assignments a2 ON s.assignment_id = a2.id
               WHERE a2.course_id = ? AND s.student_id = ? AND s.status IN ('submitted','graded','late')) as submitted
    `, [courseId, courseId, req.user.id]);
    const cnt = countRows[0] || {};
    const enrollmentStatus = enrollRows.length ? enrollRows[0].status : null;
    const certificateEligible = !!enrollmentStatus &&
      (enrollmentStatus === 'completed' || (Number(cnt.published) > 0 && Number(cnt.submitted) >= Number(cnt.published)));

    const [certRows] = await db.query(
      'SELECT status, issued_at, approved_at FROM certificates WHERE course_id = ? AND student_id = ?',
      [courseId, req.user.id]
    );
    const certificate = certRows.length ? certRows[0] : null;

    const [courseAnnouncements] = await db.query(`
      SELECT an.title, an.content, an.type, an.created_at, u.name as author_name
      FROM announcements an
      LEFT JOIN users u ON an.created_by = u.id
      WHERE an.course_id = ? AND an.is_active = 1 AND an.audience IN ('all', 'students')
      ORDER BY an.created_at DESC
      LIMIT 5
    `, [courseId]);

    const [myEvalRows] = await db.query(
      'SELECT rating, comment FROM course_evaluations WHERE course_id = ? AND student_id = ?',
      [courseId, req.user.id]
    );
    const [avgEvalRows] = await db.query(
      'SELECT ROUND(AVG(rating), 1) as avg_rating, COUNT(*) as rating_count FROM course_evaluations WHERE course_id = ?',
      [courseId]
    );

    res.render('student/courses/view', {
      title: course[0].title,
      user: { ...req.user, initials: Helpers.generateInitials(req.user) },
      course: course[0],
      materials,
      assignments,
      enrollmentStatus,
      certificateEligible,
      certificate,
      courseAnnouncements: courseAnnouncements || [],
      myEvaluation: myEvalRows[0] || null,
      avgRating: avgEvalRows[0] ? avgEvalRows[0].avg_rating : null,
      ratingCount: avgEvalRows[0] ? Number(avgEvalRows[0].rating_count) : 0,
      currentPage: 'courses'
    });
  } catch (error) {
    console.error('View course error:', error);
    req.flash('error', 'Error loading course details');
    res.redirect('/student/courses');
  }
};

exports.enrollInCourse = async (req, res) => {
  try {
    const { courseId } = req.params;
    const studentId = req.user.id;
    const cohortId = parseInt(req.body.cohort_id, 10) || null;

    const [courseRows] = await db.query('SELECT id, title, fee_amount FROM courses WHERE id = ?', [courseId]);
    if (!courseRows.length) {
      req.flash('error', 'Course not found');
      return res.redirect('/student/courses/enroll');
    }

    if (cohortId) {
      const [coRows] = await db.query(
        "SELECT id FROM cohorts WHERE id = ? AND course_id = ? AND status IN ('open','active')",
        [cohortId, courseId]
      );
      if (!coRows.length) {
        req.flash('error', 'The selected group/intake is not available for this course');
        return res.redirect('/student/courses/enroll');
      }
    }

    const [existing] = await db.query(
      'SELECT id, status, cohort_id FROM enrollments WHERE student_id = ? AND course_id = ?',
      [studentId, courseId]
    );
    const pairKey = String(cohortId || 'null');
    const duplicate = existing.some(e => String(e.cohort_id || 'null') === pairKey);
    if (duplicate) {
      req.flash('error', cohortId ? 'You are already enrolled in this group' : 'You are already enrolled in this course');
      return res.redirect(`/student/courses/${courseId}`);
    }
    if (existing.some(e => e.status === 'active')) {
      req.flash('error', 'Complete or drop your current enrollment in this course before joining another group');
      return res.redirect(`/student/courses/${courseId}`);
    }

    await db.query(
      'INSERT INTO enrollments (student_id, course_id, cohort_id, status) VALUES (?, ?, ?, ?)',
      [studentId, courseId, cohortId, 'active']
    );

    const courseFee = Number(courseRows[0].fee_amount || 0);
    req.flash('success', courseFee > 0
      ? `Successfully enrolled in ${courseRows[0].title} — the course fee (KES ${courseFee.toLocaleString()}) is now part of your outstanding balance`
      : 'Successfully enrolled in course');
    res.redirect(`/student/courses/${courseId}`);
  } catch (error) {
    console.error('Enroll in course error:', error);
    req.flash('error', 'Error enrolling in course');
    res.redirect('/student/courses/enroll');
  }
};

exports.enrollInProgram = async (req, res) => {
  try {
    const { programId } = req.params;
    const studentId = req.user.id;

    const [pRows] = await db.query('SELECT id, name FROM programs WHERE id = ? AND is_active = 1', [programId]);
    if (!pRows.length) {
      req.flash('error', 'Program not found');
      return res.redirect('/student/courses/enroll');
    }

    const [pc] = await db.query('SELECT course_id FROM program_courses WHERE program_id = ?', [programId]);
    if (!pc.length) {
      req.flash('error', 'This program has no courses yet');
      return res.redirect('/student/courses/enroll');
    }

    let added = 0;
    let skipped = 0;
    for (const row of pc) {
      const [existing] = await db.query(
        "SELECT id FROM enrollments WHERE student_id = ? AND course_id = ? AND status IN ('active', 'completed')",
        [studentId, row.course_id]
      );
      if (existing.length) {
        skipped++;
        continue;
      }
      await db.query(
        "INSERT INTO enrollments (student_id, course_id, cohort_id, status) VALUES (?, ?, NULL, 'active')",
        [studentId, row.course_id]
      );
      added++;
    }

    if (added === 0) {
      req.flash('error', 'You are already enrolled in all courses of this program');
    } else {
      req.flash('success', `Enrolled in ${added} course${added === 1 ? '' : 's'} of "${pRows[0].name}"${skipped ? ` (${skipped} already enrolled)` : ''}`);
    }
    res.redirect('/student/courses/enroll');
  } catch (error) {
    console.error('Enroll in program error:', error);
    req.flash('error', 'Error enrolling in program');
    res.redirect('/student/courses/enroll');
  }
};

exports.viewAssignment = async (req, res) => {
  try {
    const { assignmentId } = req.params;
    const studentId = req.user.id;

    const [assignment] = await db.query(`
      SELECT a.*, c.title as course_title, c.course_code
      FROM assignments a
      JOIN courses c ON a.course_id = c.id
      WHERE a.id = ?
    `, [assignmentId]);

    if (!assignment.length) {
      req.flash('error', 'Assignment not found');
      return res.redirect('/student/assignments');
    }

    if (assignment[0].cohort_id) {
      const [cohortEnrolled] = await db.query(
        "SELECT id FROM enrollments WHERE course_id = ? AND student_id = ? AND status = 'active' AND (cohort_id IS NULL OR cohort_id = ?)",
        [assignment[0].course_id, studentId, assignment[0].cohort_id]
      );
      if (cohortEnrolled.length === 0) {
        req.flash('error', 'This assignment is restricted to a different group');
        return res.redirect('/student/assignments');
      }
    }

    const [submission] = await db.query('SELECT * FROM submissions WHERE assignment_id = ? AND student_id = ?', [assignmentId, studentId]);

    const [gradeRows] = await db.query(`
      SELECT g.points_earned, g.grade, g.feedback, g.graded_at, g.grade_points
      FROM grades g
      JOIN submissions s ON g.submission_id = s.id
      WHERE s.assignment_id = ? AND s.student_id = ?
    `, [assignmentId, studentId]);

    res.render('student/assignments/view', {
      title: assignment[0].title,
      user: { ...req.user, initials: Helpers.generateInitials(req.user) },
      assignment: assignment[0],
      submission: submission[0] || null,
      grade: gradeRows[0] || null,
      currentPage: 'assignments'
    });
  } catch (error) {
    console.error('View assignment error:', error);
    req.flash('error', 'Error loading assignment details');
    res.redirect('/student/assignments');
  }
};

exports.getPayments = async (req, res) => {
  try {
    const studentId = req.user.id;
    // Basic implementation for financials page
    const [payments] = await db.query('SELECT * FROM payments WHERE student_id = ? ORDER BY payment_date DESC', [studentId]);

    res.render('student/payments/history', {
      title: 'Financials',
      user: { ...req.user, initials: Helpers.generateInitials(req.user) },
      payments,
      currentPage: 'payments'
    });
  } catch (error) {
    console.error('Get payments error:', error);
    req.flash('error', 'Error loading payment history');
    res.redirect('/student/dashboard');
  }
};

exports.showMakePayment = async (req, res) => {
  try {
    const { fees, summary } = await computeFeeBalance(req.user.id);
    res.render('student/payments/make-payment', {
      title: 'Make Payment',
      user: { ...req.user, initials: Helpers.generateInitials(req.user) },
      fees,
      summary,
      currentPage: 'payments'
    });
  } catch (error) {
    console.error('Show make payment error:', error);
    req.flash('error_msg', 'Error loading payment form');
    res.redirect('/student/payments');
  }
};

exports.handlePayment = async (req, res) => {
  try {
    const studentId = req.user.id;
    const rawPhone = req.body.phone_number;
    const phoneNumber = String((Array.isArray(rawPhone) ? rawPhone[0] : rawPhone) || req.user.phone || '').trim();
    const rawAmount = String(Array.isArray(req.body.amount) ? req.body.amount[0] : (req.body.amount || '')).trim();
    const amountValid = /^\d+(\.\d{1,2})?$/.test(rawAmount);
    const amount = amountValid ? Math.round(Number(rawAmount) * 100) / 100 : 0;

    if (!phoneNumber) {
      req.flash('error_msg', 'Please provide your M-Pesa phone number');
      return res.redirect('/student/payments/make');
    }
    if (!amountValid || amount <= 0) {
      req.flash('error_msg', 'Enter a valid amount to pay');
      return res.redirect('/student/payments/make');
    }

    const { summary } = await computeFeeBalance(studentId);
    if (summary.outstanding <= 0) {
      req.flash('error_msg', 'You have no outstanding balance to pay');
      return res.redirect('/student/payments/make');
    }

    const [pendRows] = await db.query(`
      SELECT COALESCE(SUM(amount), 0) as pending_total
      FROM payments
      WHERE student_id = ? AND status = 'pending' AND fee_structure_id IS NULL
    `, [studentId]);
    const pendingTotal = Number(pendRows[0].pending_total || 0);
    const payable = Math.max(0, summary.outstanding - pendingTotal);
    if (payable <= 0) {
      req.flash('error_msg', 'You already have a payment request awaiting confirmation by the finance office');
      return res.redirect('/student/payments/make');
    }
    if (amount > payable + 0.005) {
      req.flash('error_msg', `The amount cannot exceed the payable balance of KES ${payable.toFixed(2)}`);
      return res.redirect('/student/payments/make');
    }

    const mpesaConfigured = !!(process.env.MPESA_CONSUMER_KEY && process.env.MPESA_CONSUMER_SECRET &&
      process.env.MPESA_BUSINESS_SHORTCODE && process.env.MPESA_PASSKEY);

    let checkoutRequestId = null;
    let merchantRequestId = null;

    if (mpesaConfigured) {
      const mpesaService = require('../../services/mpesaService');
      const mpesaResponse = await mpesaService.initiateSTKPush(
        phoneNumber,
        amount,
        req.user.student_id || String(studentId),
        'EduLMS Fees'
      );
      if (!mpesaResponse || !mpesaResponse.success) {
        const reason = (mpesaResponse && mpesaResponse.error) || 'the payment service is unavailable right now';
        req.flash('error_msg', `Could not start the M-Pesa payment: ${reason}. Please try again later.`);
        return res.redirect('/student/payments/make');
      }
      checkoutRequestId = mpesaResponse.checkoutRequestID || null;
      merchantRequestId = mpesaResponse.merchantRequestID || null;
    }

    await db.query(`
      INSERT INTO payments
        (student_id, fee_structure_id, amount, payment_method, payer_phone,
         checkout_request_id, merchant_request_id, transaction_reference, description, status)
      VALUES (?, NULL, ?, 'mpesa', ?, ?, ?, ?, ?, 'pending')
    `, [
      studentId,
      amount,
      phoneNumber,
      checkoutRequestId,
      merchantRequestId,
      checkoutRequestId,
      `Fee payment of KES ${amount.toFixed(2)}`
    ]);

    if (mpesaConfigured) {
      req.flash('success_msg', 'STK push sent — check your phone and enter your M-Pesa PIN to complete the payment');
    } else {
      req.flash('success_msg', 'Payment request recorded — the finance office will confirm it and your balance will update');
    }
    res.redirect('/student/payments');
  } catch (error) {
    console.error('Handle payment error:', error);
    req.flash('error_msg', 'Error starting payment. Please try again.');
    res.redirect('/student/payments/make');
  }
};

exports.viewProfile = async (req, res) => {
  res.render('student/profile/view', {
    title: 'My Profile',
    user: { ...req.user, initials: Helpers.generateInitials(req.user) },
    currentPage: 'profile'
  });
};

exports.showEditProfile = async (req, res) => {
  res.render('student/profile/edit', {
    title: 'Edit Profile',
    user: { ...req.user, initials: Helpers.generateInitials(req.user) },
    currentPage: 'profile'
  });
};

exports.updateProfile = async (req, res) => {
  try {
    const name = String(req.body.name || '').trim();
    const phone = String(req.body.phone || '').trim();

    if (!name) {
      req.flash('error_msg', 'Name is required');
      return res.redirect('/student/profile/edit');
    }

    await db.query('UPDATE users SET name = ?, phone = ? WHERE id = ?', [name, phone || null, req.user.id]);

    // Keep the session in sync so the UI reflects the change immediately
    req.user.name = name;
    req.user.phone = phone || null;

    req.flash('success_msg', 'Profile updated successfully');
    res.redirect('/student/profile');
  } catch (error) {
    console.error('Update profile error:', error);
    req.flash('error_msg', 'Error updating profile');
    res.redirect('/student/profile/edit');
  }
};

exports.getNotifications = async (req, res) => {
  try {
    const studentId = req.user.id;
    const [notifications] = await db.query('SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC', [studentId]);

    res.render('student/notifications/list', {
      title: 'Notifications',
      user: { ...req.user, initials: Helpers.generateInitials(req.user) },
      notifications,
      currentPage: 'notifications'
    });
  } catch (error) {
    console.error('Get notifications error:', error);
    req.flash('error', 'Error loading notifications');
    res.redirect('/student/dashboard');
  }
};

exports.viewNotification = async (req, res) => {
  try {
    const studentId = req.user.id;
    const { notificationId } = req.params;

    const [rows] = await db.query(
      'SELECT * FROM notifications WHERE id = ? AND user_id = ?',
      [notificationId, studentId]
    );
    if (!rows.length) {
      req.flash('error_msg', 'Notification not found');
      return res.redirect('/student/notifications');
    }

    // Viewing marks it as read
    if ((rows[0].status || 'unread') === 'unread') {
      await db.query('UPDATE notifications SET status = ? WHERE id = ?', ['read', notificationId]);
      rows[0].status = 'read';
    }

    res.render('student/notifications/view', {
      title: rows[0].title,
      user: { ...req.user, initials: Helpers.generateInitials(req.user) },
      notification: rows[0],
      currentPage: 'notifications'
    });
  } catch (error) {
    console.error('View notification error:', error);
    req.flash('error_msg', 'Error loading notification');
    res.redirect('/student/notifications');
  }
};

exports.getTranscript = async (req, res) => {
  try {
    const studentId = req.user.id;

    const [grades] = await db.query(`
      SELECT g.id, g.points_earned, g.grade, g.feedback, g.graded_at,
             a.title as assignment_title, a.max_points,
             c.title as course_title, c.course_code
      FROM grades g
      JOIN submissions s ON g.submission_id = s.id
      JOIN assignments a ON s.assignment_id = a.id
      JOIN courses c ON a.course_id = c.id
      WHERE g.student_id = ?
      ORDER BY c.title, g.graded_at DESC
    `, [studentId]);

    const [summaryRows] = await db.query(`
      SELECT COUNT(*) as graded_count,
             AVG(g.points_earned / a.max_points * 100) as average_percent
      FROM grades g
      JOIN submissions s ON g.submission_id = s.id
      JOIN assignments a ON s.assignment_id = a.id
      WHERE g.student_id = ?
    `, [studentId]);

    res.render('student/grades/transcript', {
      title: 'Academic Transcript',
      user: { ...req.user, initials: Helpers.generateInitials(req.user) },
      grades,
      summary: summaryRows[0] || {},
      currentPage: 'grades'
    });
  } catch (error) {
    console.error('Get transcript error:', error);
    req.flash('error_msg', 'Error loading transcript');
    res.redirect('/student/grades');
  }
};

exports.getProgress = async (req, res) => {
  try {
    const studentId = req.user.id;

    const [rows] = await db.query(`
      SELECT c.id, c.title, c.course_code, e.enrolled_at,
             (SELECT COUNT(*) FROM assignments a
              WHERE a.course_id = c.id AND a.status = 'published') as published_assignments,
             (SELECT COUNT(*) FROM submissions s
               JOIN assignments a ON s.assignment_id = a.id
               WHERE a.course_id = c.id AND s.student_id = ? AND s.status != 'draft') as submitted,
             (SELECT AVG(g.points_earned / a.max_points * 100)
              FROM grades g
              JOIN submissions s ON g.submission_id = s.id
              JOIN assignments a ON s.assignment_id = a.id
              WHERE a.course_id = c.id AND s.student_id = ?) as avg_percent
      FROM enrollments e
      JOIN courses c ON e.course_id = c.id
      WHERE e.student_id = ? AND e.status = 'active'
      ORDER BY c.title
    `, [studentId, studentId, studentId]);

    const progress = rows.map(r => ({
      ...r,
      completion: r.published_assignments > 0
        ? Math.min(100, Math.round(100 * r.submitted / r.published_assignments))
        : 0
    }));

    res.render('student/grades/progress', {
      title: 'Learning Progress',
      user: { ...req.user, initials: Helpers.generateInitials(req.user) },
      progress,
      currentPage: 'grades'
    });
  } catch (error) {
    console.error('Get progress error:', error);
    req.flash('error_msg', 'Error loading progress');
    res.redirect('/student/grades');
  }
};

exports.getCourseGrades = async (req, res) => {
  try {
    const studentId = req.user.id;
    const courseId = req.query.courseId || '';

    const [courses] = await db.query(`
      SELECT c.id, c.title, c.course_code
      FROM enrollments e
      JOIN courses c ON e.course_id = c.id
      WHERE e.student_id = ? AND e.status = 'active'
      ORDER BY c.title
    `, [studentId]);

    let selectedCourse = null;
    let grades = [];

    if (courseId) {
      selectedCourse = courses.find(c => c.id == courseId) || null;
      if (selectedCourse) {
        [grades] = await db.query(`
          SELECT s.submitted_at, s.is_late,
                 a.title as assignment_title, a.max_points, a.due_date,
                 g.points_earned, g.grade, g.graded_at
          FROM submissions s
          JOIN assignments a ON s.assignment_id = a.id
          LEFT JOIN grades g ON g.submission_id = s.id
          WHERE a.course_id = ? AND s.student_id = ?
          ORDER BY a.due_date
        `, [courseId, studentId]);
      }
    }

    res.render('student/grades/course-grades', {
      title: 'Course Grades',
      user: { ...req.user, initials: Helpers.generateInitials(req.user) },
      courses,
      selectedCourse,
      grades,
      currentPage: 'grades'
    });
  } catch (error) {
    console.error('Get course grades error:', error);
    req.flash('error_msg', 'Error loading course grades');
    res.redirect('/student/grades');
  }
};

async function computeFeeBalance(studentId) {
  // Shared rules (fee structures, course fees, unallocated payments, waivers):
  // see app/services/feeBalance.js — the same logic powers the finance aging
  // report, reminders and the finance outstanding report.
  const feeBalance = require('../../services/feeBalance');
  return feeBalance.computeStudentBalance(studentId);
}

exports.getFeeStatement = async (req, res) => {
  try {
    const studentId = req.user.id;
    const { fees, summary } = await computeFeeBalance(studentId);

    const [payments] = await db.query(`
      SELECT id, amount, status, payment_method, payment_date, created_at,
             description, mpesa_receipt, transaction_reference
      FROM payments
      WHERE student_id = ?
      ORDER BY created_at DESC
      LIMIT 50
    `, [studentId]);

    res.render('student/payments/fee-statement', {
      title: 'Fee Statement',
      user: { ...req.user, initials: Helpers.generateInitials(req.user) },
      fees,
      payments,
      summary,
      currentPage: 'payments'
    });
  } catch (error) {
    console.error('Get fee statement error:', error);
    req.flash('error_msg', 'Error loading fee statement');
    res.redirect('/student/payments');
  }
};

exports.getOutstanding = async (req, res) => {
  try {
    const { fees, summary } = await computeFeeBalance(req.user.id);

    res.render('student/payments/outstanding', {
      title: 'Outstanding Balance',
      user: { ...req.user, initials: Helpers.generateInitials(req.user) },
      fees,
      summary,
      currentPage: 'payments'
    });
  } catch (error) {
    console.error('Get outstanding balance error:', error);
    req.flash('error_msg', 'Error loading outstanding balance');
    res.redirect('/student/payments');
  }
};

exports.getCertificate = async (req, res) => {
  try {
    const studentId = req.user.id;
    const { courseId } = req.params;

    const [courseRows] = await db.query(
      'SELECT id, title, course_code, credits, duration FROM courses WHERE id = ?',
      [courseId]
    );
    if (!courseRows.length) {
      req.flash('error_msg', 'Course not found');
      return res.redirect('/student/courses');
    }

    const [certRows] = await db.query(
      'SELECT status FROM certificates WHERE course_id = ? AND student_id = ?',
      [courseId, studentId]
    );
    if (!certRows.length || certRows[0].status !== 'approved') {
      req.flash('error_msg', 'This certificate is not approved for download yet');
      return res.redirect(`/student/courses/${courseId}`);
    }

    const pdfService = require('../../services/pdfService');
    let certSettings = {};
    try {
      const [setRows] = await db.query(`
        SELECT setting_key, setting_value FROM system_settings
        WHERE setting_key IN ('cert_school_name', 'cert_motto', 'cert_signatory_1', 'cert_signatory_2')
      `);
      (setRows || []).forEach(r => { certSettings[r.setting_key] = r.setting_value; });
    } catch { /* settings are optional */ }
    const buffer = await pdfService.generateCertificate(
      { first_name: req.user.name, last_name: '', student_id: req.user.student_id },
      courseRows[0],
      {
        schoolName: certSettings.cert_school_name || process.env.SITE_NAME || 'EduLMS',
        motto: certSettings.cert_motto || '',
        signatory1: certSettings.cert_signatory_1 || '',
        signatory2: certSettings.cert_signatory_2 || ''
      }
    );
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="certificate-${courseRows[0].course_code}.pdf"`);
    res.send(Buffer.from(buffer));
  } catch (error) {
    console.error('Get certificate error:', error);
    req.flash('error_msg', 'Error generating certificate');
    res.redirect(`/student/courses/${req.params.courseId}`);
  }
};

exports.attendanceCheckin = async (req, res) => {
  const crypto = require('crypto');
  const page = (ok, title, message) => {
    res.status(ok ? 200 : 400).send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title} — EduLMS</title>
  <style>
    body { font-family: 'Segoe UI', system-ui, -apple-system, sans-serif; background: #f1f5f9; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; padding: 16px; }
    .card { background: #fff; border-radius: 14px; box-shadow: 0 4px 20px rgba(0,0,0,.08); padding: 32px; max-width: 420px; text-align: center; width: 100%; }
    .icon { width: 64px; height: 64px; border-radius: 50%; display: flex; align-items: center; justify-content: center; margin: 0 auto 14px; font-size: 30px; font-weight: 700; }
    .icon.ok { background: #dcfce7; color: #15803d; }
    .icon.bad { background: #fee2e2; color: #b91c1c; }
    h1 { font-size: 1.15rem; margin: 0 0 8px; color: #1e293b; }
    p { color: #64748b; font-size: .9rem; margin: 0; line-height: 1.5; }
  </style>
</head>
<body>
  <div class="card">
    <div class="icon ${ok ? 'ok' : 'bad'}">${ok ? '&#10003;' : '&#10007;'}</div>
    <h1>${title}</h1>
    <p>${message}</p>
  </div>
</body>
</html>`);
  };
  try {
    const { token, courseId, date } = req.query;
    const studentId = req.user.id;

    if (!token || !courseId || !/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) {
      return page(false, 'Invalid check-in link', 'This QR code could not be read. Ask your instructor to show it again.');
    }
    const [courseRows] = await db.query('SELECT id, title, teacher_id FROM courses WHERE id = ?', [courseId]);
    if (!courseRows.length) {
      return page(false, 'Course not found', 'The course on this QR code no longer exists.');
    }
    const secret = process.env.SESSION_SECRET || 'edulms-attendance';
    const expected = crypto.createHash('sha256')
      .update(`${courseId}|${date}|${courseRows[0].teacher_id}|${secret}`)
      .digest('hex').slice(0, 32);
    if (expected !== String(token)) {
      return page(false, 'Invalid QR code', 'This QR code is not valid for this course.');
    }
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    if (date !== today) {
      return page(false, 'Wrong date', `This QR code was for ${date}. Check-ins work on the session date only.`);
    }
    const [enrolled] = await db.query(
      "SELECT id FROM enrollments WHERE course_id = ? AND student_id = ? AND status IN ('active', 'completed')",
      [courseId, studentId]
    );
    if (!enrolled.length) {
      return page(false, 'Not enrolled', 'You are not enrolled in this course.');
    }
    await Attendance.record(courseId, studentId, date, 'present', 'QR check-in', courseRows[0].teacher_id);
    return page(true, 'Checked in!', `Your attendance for ${courseRows[0].title} on ${date} has been marked present.`);
  } catch (error) {
    console.error('Attendance check-in error:', error);
    return page(false, 'Check-in failed', 'Something went wrong — please ask your instructor to record you manually.');
  }
};

exports.getCertificates = async (req, res) => {
  try {
    const [certificates] = await db.query(`
      SELECT ct.id, ct.status, ct.issued_at, ct.approved_at,
             c.id as course_id, c.title, c.course_code, c.department, c.credits,
             u.name as instructor_name
      FROM certificates ct
      JOIN courses c ON ct.course_id = c.id
      LEFT JOIN users u ON c.teacher_id = u.id
      WHERE ct.student_id = ?
      ORDER BY ct.issued_at DESC
    `, [req.user.id]);

    res.render('student/certificates', {
      title: 'My Certificates',
      user: { ...req.user, initials: Helpers.generateInitials(req.user) },
      certificates: certificates || [],
      currentPage: 'certificates'
    });
  } catch (error) {
    console.error('Get certificates error:', error);
    req.flash('error_msg', 'Error loading certificates');
    res.redirect('/student/dashboard');
  }
};

exports.evaluateCourse = async (req, res) => {
  try {
    const studentId = req.user.id;
    const { courseId } = req.params;
    const rating = parseInt(req.body.rating, 10);
    const comment = String(req.body.comment || '').trim().slice(0, 1000);

    if (!(rating >= 1 && rating <= 5)) {
      req.flash('error_msg', 'Please choose a rating from 1 to 5');
      return res.redirect(`/student/courses/${courseId}`);
    }

    const [enrollRows] = await db.query(
      "SELECT id FROM enrollments WHERE course_id = ? AND student_id = ? AND status IN ('active', 'completed')",
      [courseId, studentId]
    );
    if (!enrollRows.length) {
      req.flash('error_msg', 'You are not enrolled in this course');
      return res.redirect('/student/courses');
    }

    await db.query(
      `INSERT INTO course_evaluations (course_id, student_id, rating, comment) VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE rating = VALUES(rating), comment = VALUES(comment)`,
      [courseId, studentId, rating, comment || null]
    );

    req.flash('success_msg', 'Thank you — your evaluation has been recorded');
    res.redirect(`/student/courses/${courseId}`);
  } catch (error) {
    console.error('Evaluate course error:', error);
    req.flash('error_msg', 'Error saving evaluation');
    res.redirect(`/student/courses/${req.params.courseId}`);
  }
};

exports.getIdCard = async (req, res) => {
  try {
    const QRCode = require('qrcode');
    const u = req.user;
    const payload = `EduLMS Student ID | ${u.student_id || 'N/A'} | ${u.name}`;
    const qrDataUrl = await QRCode.toDataURL(payload, { margin: 1, width: 220, color: { dark: '#004289', light: '#ffffff' } });
    res.render('student/id-card', {
      title: 'Student ID Card',
      user: { ...u, initials: Helpers.generateInitials(u) },
      qrDataUrl,
      currentPage: 'profile'
    });
  } catch (error) {
    console.error('ID card error:', error);
    req.flash('error_msg', 'Error generating ID card');
    res.redirect('/student/profile');
  }
};

exports.getInvoice = async (req, res) => {
  try {
    const studentId = req.user.id;
    const { paymentId } = req.params;

    const [rows] = await db.query(`
      SELECT p.*, fs.name as fee_name, fs.fee_type,
             u.name as student_name, u.email as student_email, u.student_id, u.phone
      FROM payments p
      LEFT JOIN fee_structures fs ON p.fee_structure_id = fs.id
      LEFT JOIN users u ON p.student_id = u.id
      WHERE p.id = ? AND p.student_id = ?
    `, [paymentId, studentId]);

    if (!rows.length) {
      req.flash('error_msg', 'Payment not found');
      return res.redirect('/student/payments');
    }

    res.render('student/payments/invoice', {
      title: `Invoice #${rows[0].id}`,
      user: { ...req.user, initials: Helpers.generateInitials(req.user) },
      payment: rows[0],
      currentPage: 'payments'
    });
  } catch (error) {
    console.error('Get invoice error:', error);
    req.flash('error_msg', 'Error loading invoice');
    res.redirect('/student/payments');
  }
};

exports.getPaymentSuccess = async (req, res) => {
  try {
    const studentId = req.user.id;

    const [recent] = await db.query(`
      SELECT id, amount, status, payment_method, payment_date, created_at, description, mpesa_receipt
      FROM payments
      WHERE student_id = ?
      ORDER BY created_at DESC
      LIMIT 5
    `, [studentId]);

    const [counts] = await db.query(`
      SELECT
        SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) as pending_count,
        SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) as completed_count
      FROM payments
      WHERE student_id = ?
    `, [studentId]);

    res.render('student/payments/payment-success', {
      title: 'Payment Status',
      user: { ...req.user, initials: Helpers.generateInitials(req.user) },
      recent,
      counts: counts[0] || {},
      currentPage: 'payments'
    });
  } catch (error) {
    console.error('Get payment status error:', error);
    req.flash('error_msg', 'Error loading payment status');
    res.redirect('/student/payments');
  }
};

exports.getAcademicRecord = async (req, res) => {
  try {
    const studentId = req.user.id;

    const [userRows] = await db.query(
      'SELECT name, email, student_id, phone, department, admission_date, created_at FROM users WHERE id = ?',
      [studentId]
    );

    const [enrollments] = await db.query(`
      SELECT c.title as course_name, c.course_code, e.enrolled_at, e.status, e.grade,
             (SELECT AVG(g.points_earned / a.max_points * 100)
              FROM grades g
              JOIN submissions s ON g.submission_id = s.id
              JOIN assignments a ON s.assignment_id = a.id
              WHERE a.course_id = c.id AND s.student_id = ?) as avg_percent
      FROM enrollments e
      JOIN courses c ON e.course_id = c.id
      WHERE e.student_id = ?
      ORDER BY e.enrolled_at DESC
    `, [studentId, studentId]);

    res.render('student/profile/academic-record', {
      title: 'Academic Record',
      user: { ...req.user, initials: Helpers.generateInitials(req.user) },
      record: userRows[0] || req.user,
      enrollments,
      currentPage: 'profile'
    });
  } catch (error) {
    console.error('Get academic record error:', error);
    req.flash('error_msg', 'Error loading academic record');
    res.redirect('/student/profile');
  }
};
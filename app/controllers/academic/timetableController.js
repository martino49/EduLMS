// Timetable controller — weekly class schedule entries per course
const { pool: db } = require('../../../config/database');

const DAY_NAMES = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

function parseEntryBody(body) {
  const errors = [];
  const courseId = parseInt(body.course_id, 10);
  const day = parseInt(body.day_of_week, 10);
  const start = String(body.start_time || '').slice(0, 5);
  const end = String(body.end_time || '').slice(0, 5);
  const room = String(body.room || '').trim().slice(0, 50) || null;

  if (!courseId || courseId <= 0) errors.push('Course is required');
  if (!day || day < 1 || day > 7) errors.push('Day must be between Monday (1) and Sunday (7)');
  if (!/^\d{2}:\d{2}$/.test(start)) errors.push('Start time is required (HH:MM)');
  if (!/^\d{2}:\d{2}$/.test(end)) errors.push('End time is required (HH:MM)');
  if (!errors.length && start >= end) errors.push('End time must be after start time');
  return { errors, courseId, day, start, end, room };
}

const ENTRY_SELECT = `
  SELECT t.*, c.title as course_title, c.course_code, u.name as teacher_name,
         co.name as cohort_name, co.intake_period
  FROM timetable_entries t
  JOIN courses c ON t.course_id = c.id
  LEFT JOIN users u ON t.teacher_id = u.id
  LEFT JOIN cohorts co ON t.cohort_id = co.id
`;

const COHORT_FORM_QUERY = `
  SELECT co.id, co.course_id, co.name, co.intake_period
  FROM cohorts co
  JOIN courses c ON co.course_id = c.id
  WHERE co.status IN ('open', 'active')
`;

function groupCohortsByCourse(cohorts) {
  const byCourse = {};
  (cohorts || []).forEach(co => {
    const key = String(co.course_id);
    (byCourse[key] = byCourse[key] || []).push({ id: co.id, name: co.name, intake_period: co.intake_period });
  });
  return byCourse;
}

async function validateCohortForCourse(cohortId, courseId) {
  if (!cohortId) return { ok: true };
  const [rows] = await db.query('SELECT id FROM cohorts WHERE id = ? AND course_id = ?', [cohortId, courseId]);
  return rows.length ? { ok: true } : { ok: false, message: 'Selected group does not belong to this course' };
}

function localDateStr(d) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}





// Combined instructor schedule: weekly timetable + month calendar on one page
const renderInstructorSchedule = async (req, res, forcedTab) => {
  try {
    const instructorId = req.user.id;
    const tab = forcedTab || (req.query.tab === 'calendar' ? 'calendar' : 'timetable');

    const [entries] = await db.query(
      ENTRY_SELECT + ' WHERE c.teacher_id = ? ORDER BY t.day_of_week, t.start_time',
      [instructorId]
    );
    const [courses] = await db.query(
      "SELECT id, title, course_code FROM courses WHERE teacher_id = ? AND status = 'active' ORDER BY title",
      [instructorId]
    );
    const [cohortRows] = await db.query(
      COHORT_FORM_QUERY + ' AND c.teacher_id = ? ORDER BY c.title, co.name',
      [instructorId]
    );

    const now = new Date();
    let year = parseInt(req.query.year, 10);
    let month = parseInt(req.query.month, 10);
    if (!year || year < 2000 || year > 2100) year = now.getFullYear();
    if (!month || month < 1 || month > 12) month = now.getMonth() + 1;

    const pad = (n) => String(n).padStart(2, '0');
    const monthStart = `${year}-${pad(month)}-01`;
    const lastDay = new Date(year, month, 0).getDate();
    const monthEnd = `${year}-${pad(month)}-${pad(lastDay)}`;

    const [deadlines] = await db.query(`
      SELECT a.id, a.title, a.status,
             DATE_FORMAT(a.due_date, '%Y-%m-%d') as due_str,
             DATE_FORMAT(a.due_date, '%H:%i') as due_time,
             c.title as course_title, c.course_code, c.id as course_id
      FROM assignments a
      JOIN courses c ON a.course_id = c.id
      WHERE a.teacher_id = ? AND a.due_date IS NOT NULL
        AND DATE(a.due_date) BETWEEN ? AND ?
      ORDER BY a.due_date ASC
    `, [instructorId, monthStart, monthEnd]);
    const [cohorts] = await db.query(`
      SELECT co.id, co.name, co.intake_period, co.start_date, co.end_date, co.status,
             DATE_FORMAT(co.start_date, '%Y-%m-%d') as start_str,
             DATE_FORMAT(co.end_date, '%Y-%m-%d') as end_str,
             c.title as course_title, c.course_code,
             (SELECT COUNT(*) FROM enrollments e WHERE e.cohort_id = co.id) as enrollment_count
      FROM cohorts co
      JOIN courses c ON co.course_id = c.id
      WHERE c.teacher_id = ?
      ORDER BY c.title, co.name
    `, [instructorId]);

    const eventsByDate = {};
    const pushEvent = (date, ev) => {
      if (!date) return;
      (eventsByDate[date] = eventsByDate[date] || []).push(ev);
    };
    const inMonth = (dateStr) => dateStr >= monthStart && dateStr <= monthEnd;

    for (let day = 1; day <= lastDay; day++) {
      const d = new Date(year, month - 1, day);
      const dow = d.getDay() === 0 ? 7 : d.getDay();
      const dateStr = localDateStr(d);
      entries.forEach(e => {
        if (Number(e.day_of_week) !== dow) return;
        pushEvent(dateStr, {
          type: 'class',
          title: e.course_title,
          time: String(e.start_time).slice(0, 5) + ' - ' + String(e.end_time).slice(0, 5),
          detail: [e.room, e.cohort_name].filter(Boolean).join(' · '),
          url: '/instructor/courses/' + e.course_id
        });
      });
    }
    deadlines.forEach(a => {
      pushEvent(a.due_str, {
        type: 'deadline',
        title: a.title,
        time: a.due_time,
        detail: a.course_code + (a.status === 'published' ? '' : ' · ' + a.status),
        url: '/instructor/assignments/' + a.id
      });
    });
    cohorts.forEach(co => {
      const startStr = co.start_str;
      const endStr = co.end_str;
      if (startStr && inMonth(startStr)) {
        pushEvent(startStr, { type: 'period', title: co.course_title + ' — ' + co.name + ' starts', time: '', detail: co.intake_period || '', url: null });
      }
      if (endStr && inMonth(endStr)) {
        pushEvent(endStr, { type: 'period', title: co.course_title + ' — ' + co.name + ' ends', time: '', detail: co.intake_period || '', url: null });
      }
    });

    const typeOrder = { class: 0, deadline: 1, period: 2 };
    Object.values(eventsByDate).forEach(list => {
      list.sort((a, b) => (typeOrder[a.type] - typeOrder[b.type]) || String(a.time).localeCompare(String(b.time)));
    });

    const firstDow = (new Date(year, month - 1, 1).getDay() + 6) % 7;
    const todayStr = localDateStr(now);
    const cells = [];
    for (let i = 0; i < firstDow; i++) cells.push(null);
    for (let day = 1; day <= lastDay; day++) {
      const dateStr = `${year}-${pad(month)}-${pad(day)}`;
      cells.push({ day, dateStr, isToday: dateStr === todayStr, events: eventsByDate[dateStr] || [] });
    }
    while (cells.length % 7 !== 0) cells.push(null);

    const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const prev = month === 1 ? { y: year - 1, m: 12 } : { y: year, m: month - 1 };
    const next = month === 12 ? { y: year + 1, m: 1 } : { y: year, m: month + 1 };

    res.render('instructor/schedule', {
      title: 'Schedule - EduLMS',
      layout: 'layouts/instructor-layout',
      currentUser: req.user,
      currentPage: tab === 'calendar' ? 'calendar' : 'timetable',
      tab,
      entries,
      courses,
      cohortsByCourse: groupCohortsByCourse(cohortRows),
      days: DAY_NAMES,
      year,
      month,
      monthLabel: MONTH_NAMES[month - 1] + ' ' + year,
      cells,
      prevUrl: '/instructor/schedule?tab=calendar&year=' + prev.y + '&month=' + prev.m,
      nextUrl: '/instructor/schedule?tab=calendar&year=' + next.y + '&month=' + next.m,
      isCurrentMonth: year === now.getFullYear() && month === now.getMonth() + 1,
      cohorts,
      eventCount: Object.values(eventsByDate).reduce((sum, list) => sum + list.length, 0)
    });
  } catch (error) {
    console.error('Instructor schedule error:', error);
    req.flash('error_msg', 'Error loading schedule');
    res.redirect('/instructor/dashboard');
  }
};

const timetableController = {
  // GET /instructor/schedule — combined weekly timetable + month calendar (?tab=timetable|calendar)
  instructorSchedule: async (req, res) => {
    await renderInstructorSchedule(req, res, req.query.tab === 'calendar' ? 'calendar' : 'timetable');
  },

  // GET /instructor/timetable — legacy URL; renders the merged page on the timetable tab
  instructorTimetable: async (req, res) => {
    await renderInstructorSchedule(req, res, 'timetable');
  },

  // POST /instructor/timetable/create
  createEntry: async (req, res) => {
    try {
      const { errors, courseId, day, start, end, room } = parseEntryBody(req.body);
      if (errors.length) {
        req.flash('error_msg', errors.join('. '));
        return res.redirect('/instructor/timetable');
      }
      const [courses] = await db.query(
        'SELECT id, teacher_id FROM courses WHERE id = ? AND teacher_id = ?',
        [courseId, req.user.id]
      );
      if (!courses.length) {
        req.flash('error_msg', 'Course not found or you do not teach it');
        return res.redirect('/instructor/timetable');
      }
      const cohortId = parseInt(req.body.cohort_id, 10) || null;
      const cohortCheck = await validateCohortForCourse(cohortId, courseId);
      if (!cohortCheck.ok) {
        req.flash('error_msg', cohortCheck.message);
        return res.redirect('/instructor/timetable');
      }
      await db.query(
        'INSERT INTO timetable_entries (course_id, teacher_id, day_of_week, start_time, end_time, room, cohort_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [courseId, courses[0].teacher_id, day, start, end, room, cohortId]
      );
      req.flash('success_msg', 'Timetable entry added');
      res.redirect('/instructor/timetable');
    } catch (error) {
      console.error('Create timetable entry error:', error);
      req.flash('error_msg', 'Error adding timetable entry');
      res.redirect('/instructor/timetable');
    }
  },

  // POST /instructor/timetable/delete/:id
  deleteEntry: async (req, res) => {
    try {
      const [rows] = await db.query(
        `SELECT t.id FROM timetable_entries t
         JOIN courses c ON t.course_id = c.id
         WHERE t.id = ? AND c.teacher_id = ?`,
        [req.params.id, req.user.id]
      );
      if (!rows.length) {
        req.flash('error_msg', 'Entry not found or you do not own it');
        return res.redirect('/instructor/timetable');
      }
      await db.query('DELETE FROM timetable_entries WHERE id = ?', [req.params.id]);
      req.flash('success_msg', 'Timetable entry removed');
      res.redirect('/instructor/timetable');
    } catch (error) {
      console.error('Delete timetable entry error:', error);
      req.flash('error_msg', 'Error removing timetable entry');
      res.redirect('/instructor/timetable');
    }
  },

  // GET /admin/timetable
  adminTimetable: async (req, res) => {
    try {
      const [entries] = await db.query(ENTRY_SELECT + ' ORDER BY t.day_of_week, t.start_time');
      const [courses] = await db.query(
        "SELECT id, title, course_code FROM courses WHERE status = 'active' ORDER BY title"
      );
      const [cohortRows] = await db.query(COHORT_FORM_QUERY + " AND c.status = 'active' ORDER BY c.title, co.name");
      res.render('admin/timetable', {
        title: 'Timetable - EduLMS',
        layout: 'layouts/admin-layout',
        currentUser: req.user,
        currentPage: 'timetable',
        entries,
        courses,
        cohortsByCourse: groupCohortsByCourse(cohortRows),
        days: DAY_NAMES
      });
    } catch (error) {
      console.error('Admin timetable error:', error);
      req.flash('error', 'Error loading timetable');
      res.redirect('/admin/dashboard');
    }
  },

  // POST /admin/timetable/create
  adminCreateEntry: async (req, res) => {
    try {
      const { errors, courseId, day, start, end, room } = parseEntryBody(req.body);
      if (errors.length) {
        req.flash('error', errors.join('. '));
        return res.redirect('/admin/timetable');
      }
      const [courses] = await db.query(
        "SELECT id, teacher_id FROM courses WHERE id = ? AND status = 'active'",
        [courseId]
      );
      if (!courses.length) {
        req.flash('error', 'Course not found or not active');
        return res.redirect('/admin/timetable');
      }
      const cohortId = parseInt(req.body.cohort_id, 10) || null;
      const cohortCheck = await validateCohortForCourse(cohortId, courseId);
      if (!cohortCheck.ok) {
        req.flash('error', cohortCheck.message);
        return res.redirect('/admin/timetable');
      }
      await db.query(
        'INSERT INTO timetable_entries (course_id, teacher_id, day_of_week, start_time, end_time, room, cohort_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [courseId, courses[0].teacher_id, day, start, end, room, cohortId]
      );
      req.flash('success', 'Timetable entry added');
      res.redirect('/admin/timetable');
    } catch (error) {
      console.error('Admin create timetable entry error:', error);
      req.flash('error', 'Error adding timetable entry');
      res.redirect('/admin/timetable');
    }
  },

  // POST /admin/timetable/delete/:id
  adminDeleteEntry: async (req, res) => {
    try {
      await db.query('DELETE FROM timetable_entries WHERE id = ?', [req.params.id]);
      req.flash('success', 'Timetable entry removed');
    } catch (error) {
      console.error('Admin delete timetable entry error:', error);
      req.flash('error', 'Error removing timetable entry');
    }
    res.redirect('/admin/timetable');
  },

  // GET /student/timetable
  studentTimetable: async (req, res) => {
    try {
      const [entries] = await db.query(
        ENTRY_SELECT +
        ` JOIN enrollments e ON e.course_id = t.course_id AND e.student_id = ? AND e.status = 'active'
         WHERE t.cohort_id IS NULL OR e.cohort_id IS NULL OR e.cohort_id = t.cohort_id
         ORDER BY t.day_of_week, t.start_time`,
        [req.user.id]
      );
      res.render('student/timetable', {
        title: 'My Timetable - EduLMS',
        layout: 'layouts/student-layout',
        currentUser: req.user,
        currentPage: 'timetable',
        entries,
        days: DAY_NAMES
      });
    } catch (error) {
      console.error('Student timetable error:', error);
      req.flash('error_msg', 'Error loading timetable');
      res.redirect('/student/dashboard');
    }
  },

  // GET /student/calendar — full month grid (?year=&month=)
  studentCalendar: async (req, res) => {
    try {
      const now = new Date();
      let year = parseInt(req.query.year, 10);
      let month = parseInt(req.query.month, 10);
      if (!year || year < 2000 || year > 2100) year = now.getFullYear();
      if (!month || month < 1 || month > 12) month = now.getMonth() + 1;

      const pad = (n) => String(n).padStart(2, '0');
      const monthStart = `${year}-${pad(month)}-01`;
      const lastDay = new Date(year, month, 0).getDate();
      const monthEnd = `${year}-${pad(month)}-${pad(lastDay)}`;

      const [entries] = await db.query(`
        SELECT t.*, c.title as course_title, c.course_code, co.name as cohort_name
        FROM timetable_entries t
        JOIN courses c ON t.course_id = c.id
        LEFT JOIN cohorts co ON t.cohort_id = co.id
        WHERE EXISTS (
          SELECT 1 FROM enrollments e
          WHERE e.course_id = t.course_id AND e.student_id = ? AND e.status = 'active'
          AND (t.cohort_id IS NULL OR e.cohort_id IS NULL OR e.cohort_id = t.cohort_id)
        )
        ORDER BY t.day_of_week, t.start_time
      `, [req.user.id]);

      const [deadlines] = await db.query(`
        SELECT a.id, a.title, a.due_date, a.status,
               DATE_FORMAT(a.due_date, '%Y-%m-%d') as due_str,
               DATE_FORMAT(a.due_date, '%H:%i') as due_time,
               c.title as course_title, c.course_code, c.id as course_id
        FROM assignments a
        JOIN courses c ON a.course_id = c.id
        WHERE a.status = 'published' AND a.due_date IS NOT NULL
          AND DATE(a.due_date) BETWEEN ? AND ?
          AND EXISTS (
            SELECT 1 FROM enrollments e
            WHERE e.course_id = c.id AND e.student_id = ? AND e.status = 'active'
            AND (a.cohort_id IS NULL OR e.cohort_id IS NULL OR e.cohort_id = a.cohort_id)
          )
        ORDER BY a.due_date ASC
      `, [monthStart, monthEnd, req.user.id]);

      const [cohorts] = await db.query(`
        SELECT co.id, co.name, co.intake_period, co.start_date, co.end_date, co.status,
               DATE_FORMAT(co.start_date, '%Y-%m-%d') as start_str,
               DATE_FORMAT(co.end_date, '%Y-%m-%d') as end_str,
               c.title as course_title, c.course_code
        FROM enrollments e
        JOIN cohorts co ON e.cohort_id = co.id
        JOIN courses c ON co.course_id = c.id
        WHERE e.student_id = ? AND e.status = 'active'
        ORDER BY c.title, co.name
      `, [req.user.id]);

      const eventsByDate = {};
      const pushEvent = (date, ev) => {
        if (!date) return;
        (eventsByDate[date] = eventsByDate[date] || []).push(ev);
      };
      const inMonth = (dateStr) => dateStr >= monthStart && dateStr <= monthEnd;

      for (let day = 1; day <= lastDay; day++) {
        const d = new Date(year, month - 1, day);
        const dow = d.getDay() === 0 ? 7 : d.getDay();
        const dateStr = localDateStr(d);
        entries.forEach(e => {
          if (Number(e.day_of_week) !== dow) return;
          pushEvent(dateStr, {
            type: 'class',
            title: e.course_title,
            time: String(e.start_time).slice(0, 5) + ' - ' + String(e.end_time).slice(0, 5),
            detail: [e.room, e.cohort_name].filter(Boolean).join(' · '),
            url: '/student/courses/' + e.course_id
          });
        });
      }
      deadlines.forEach(a => {
        pushEvent(a.due_str, {
          type: 'deadline',
          title: a.title,
          time: a.due_time,
          detail: a.course_code + (a.status === 'published' ? '' : ' · ' + a.status),
          url: '/student/assignments/' + a.id
        });
      });
      cohorts.forEach(co => {
        if (co.start_str && inMonth(co.start_str)) {
          pushEvent(co.start_str, { type: 'period', title: co.course_title + ' — ' + co.name + ' starts', time: '', detail: co.intake_period || '', url: null });
        }
        if (co.end_str && inMonth(co.end_str)) {
          pushEvent(co.end_str, { type: 'period', title: co.course_title + ' — ' + co.name + ' ends', time: '', detail: co.intake_period || '', url: null });
        }
      });

      const typeOrder = { class: 0, deadline: 1, period: 2 };
      Object.values(eventsByDate).forEach(list => {
        list.sort((a, b) => (typeOrder[a.type] - typeOrder[b.type]) || String(a.time).localeCompare(String(b.time)));
      });

      const firstDow = (new Date(year, month - 1, 1).getDay() + 6) % 7;
      const todayStr = localDateStr(now);
      const cells = [];
      for (let i = 0; i < firstDow; i++) cells.push(null);
      for (let day = 1; day <= lastDay; day++) {
        const dateStr = `${year}-${pad(month)}-${pad(day)}`;
        cells.push({ day, dateStr, isToday: dateStr === todayStr, events: eventsByDate[dateStr] || [] });
      }
      while (cells.length % 7 !== 0) cells.push(null);

      const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
      const prev = month === 1 ? { y: year - 1, m: 12 } : { y: year, m: month - 1 };
      const next = month === 12 ? { y: year + 1, m: 1 } : { y: year, m: month + 1 };

      res.render('student/calendar', {
        title: 'My Calendar - EduLMS',
        layout: 'layouts/student-layout',
        currentUser: req.user,
        currentPage: 'calendar',
        year,
        month,
        monthLabel: MONTH_NAMES[month - 1] + ' ' + year,
        cells,
        prevUrl: '/student/calendar?year=' + prev.y + '&month=' + prev.m,
        nextUrl: '/student/calendar?year=' + next.y + '&month=' + next.m,
        isCurrentMonth: year === now.getFullYear() && month === now.getMonth() + 1,
        cohorts,
        eventCount: Object.values(eventsByDate).reduce((sum, list) => sum + list.length, 0)
      });
    } catch (error) {
      console.error('Student calendar error:', error);
      req.flash('error_msg', 'Error loading calendar');
      res.redirect('/student/dashboard');
    }
  },

  // GET /instructor/calendar — full month grid (?year=&month=)
  // GET /instructor/calendar — legacy URL; renders the merged page on the calendar tab
  instructorCalendar: async (req, res) => {
    await renderInstructorSchedule(req, res, 'calendar');
  },

  // GET /instructor/calendar/export.ics — downloadable calendar (weekly classes + deadlines)
  instructorCalendarExport: async (req, res) => {
    try {
      const instructorId = req.user.id;
      const [entries] = await db.query(
        ENTRY_SELECT + ' WHERE t.teacher_id = ? OR c.teacher_id = ? ORDER BY t.day_of_week, t.start_time',
        [instructorId, instructorId]
      );
      const [assignments] = await db.query(`
        SELECT a.id, a.title, a.due_date, c.title as course_title
        FROM assignments a
        JOIN courses c ON a.course_id = c.id
        WHERE c.teacher_id = ? AND a.status = 'published' AND a.due_date IS NOT NULL
        ORDER BY a.due_date
      `, [instructorId]);

      const pad = (n) => String(n).padStart(2, '0');
      const fmtLocal = (d, withTime) => withTime
        ? `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}T${pad(d.getHours())}${pad(d.getMinutes())}00`
        : `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
      const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
      const BYDAY = ['', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];
      const esc = (s) => String(s || '')
        .replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,')
        .replace(/\r/g, '').replace(/\n/g, '\\n');
      const now = new Date();

      const lines = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//EduLMS//Instructor Calendar//EN',
        'CALSCALE:GREGORIAN',
        'METHOD:PUBLISH'
      ];

      entries.forEach((e) => {
        const day = Number(e.day_of_week);
        if (!day || day < 1 || day > 7) return;
        const [sh, sm] = String(e.start_time).split(':').map(Number);
        const [eh, em] = String(e.end_time).split(':').map(Number);
        const jsDay = day % 7; // 1=Mon..6=Sat, 7=Sun -> 0
        const base = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        const delta = (jsDay - base.getDay() + 7) % 7;
        const start = new Date(base.getFullYear(), base.getMonth(), base.getDate() + delta, sh || 0, sm || 0);
        const end = new Date(start.getFullYear(), start.getMonth(), start.getDate(), eh || 0, em || 0);
        const cohort = e.cohort_name ? `Group: ${e.cohort_name}${e.intake_period ? ' · ' + e.intake_period : ''}\n` : '';
        lines.push(
          'BEGIN:VEVENT',
          `UID:edulms-class-${e.id}@edulms.local`,
          `DTSTAMP:${stamp}`,
          `DTSTART:${fmtLocal(start, true)}`,
          `DTEND:${fmtLocal(end, true)}`,
          `RRULE:FREQ=WEEKLY;BYDAY=${BYDAY[day]}`,
          `SUMMARY:${esc(e.course_title)} class`,
          `DESCRIPTION:${esc(cohort + (e.room ? 'Room ' + e.room : ''))}`,
          e.room ? `LOCATION:${esc(e.room)}` : null,
          'END:VEVENT'
        );
      });

      assignments.forEach((a) => {
        const due = new Date(a.due_date);
        if (isNaN(due.getTime())) return;
        const nextDay = new Date(due.getFullYear(), due.getMonth(), due.getDate() + 1);
        lines.push(
          'BEGIN:VEVENT',
          `UID:edulms-deadline-${a.id}@edulms.local`,
          `DTSTAMP:${stamp}`,
          `DTSTART;VALUE=DATE:${fmtLocal(due, false)}`,
          `DTEND;VALUE=DATE:${fmtLocal(nextDay, false)}`,
          `SUMMARY:${esc('Due: ' + a.title)}`,
          `DESCRIPTION:${esc(a.course_title)}`,
          'BEGIN:VALARM',
          'TRIGGER:-PT24H',
          'ACTION:DISPLAY',
          `DESCRIPTION:${esc('Assignment due: ' + a.title)}`,
          'END:VALARM',
          'END:VEVENT'
        );
      });

      lines.push('END:VCALENDAR');
      const ics = lines.filter(Boolean).join('\r\n') + '\r\n';
      res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="edulms-calendar.ics"');
      res.send(ics);
    } catch (error) {
      console.error('Calendar export error:', error);
      req.flash('error_msg', 'Error exporting calendar');
      res.redirect('/instructor/calendar');
    }
  }
};

module.exports = timetableController;
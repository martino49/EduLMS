const db = require('../../config/database');

class Course {
  // Find course by ID
  static async findById(courseId) {
    return await db.query(
      `SELECT c.*, u.name as instructor_name
       FROM courses c
       JOIN users u ON c.teacher_id = u.id
       WHERE c.id = ?`,
      [courseId]
    ).then((rows) => rows[0] || null);
  }

  // Get course materials
  static async getMaterials(courseId) {
    return await db.query(
      'SELECT * FROM course_materials WHERE course_id = ? ORDER BY created_at DESC',
      [courseId]
    );
  }

  // Get course assignments (published)
  static async getAssignments(courseId) {
    return await db.query(
      "SELECT * FROM assignments WHERE course_id = ? AND status = 'published' ORDER BY due_date",
      [courseId]
    );
  }

  // Check if student is enrolled in course
  static async isStudentEnrolled(courseId, studentId) {
    const rows = await db.query(
      "SELECT id FROM enrollments WHERE course_id = ? AND student_id = ? AND status = 'active'",
      [courseId, studentId]
    );
    return rows.length > 0;
  }

  // Get course students (active enrollment)
  static async getStudents(courseId) {
    return await db.query(
      `SELECT u.*, e.enrolled_at, e.status as enrollment_status
       FROM enrollments e
       JOIN users u ON e.student_id = u.id
       WHERE e.course_id = ? AND e.status = 'active'
       ORDER BY u.name`,
      [courseId]
    );
  }

  // All courses with filtering and pagination -> { courses, total, totalPages }
  static async getCourses(filters = {}, page = 1, limit = 10) {
    const offset = (page - 1) * limit;

    let query = `
      SELECT c.*, u.name as instructor_name,
             COUNT(DISTINCT e.id) as enrolled_count
      FROM courses c
      JOIN users u ON c.teacher_id = u.id
      LEFT JOIN enrollments e ON c.id = e.course_id AND e.status = 'active'
    `;
    let countQuery = `SELECT COUNT(DISTINCT c.id) as total FROM courses c
      JOIN users u ON c.teacher_id = u.id`;
    const params = [];
    const whereConditions = [];

    if (filters.category) {
      whereConditions.push('c.category = ?');
      params.push(filters.category);
    }
    if (filters.instructor) {
      whereConditions.push('c.teacher_id = ?');
      params.push(filters.instructor);
    }
    if (filters.level) {
      whereConditions.push('c.level = ?');
      params.push(filters.level);
    }
    if (filters.status) {
      whereConditions.push('c.status = ?');
      params.push(filters.status);
    }
    if (filters.search) {
      whereConditions.push('(c.title LIKE ? OR c.description LIKE ? OR c.course_code LIKE ?)');
      params.push(`%${filters.search}%`, `%${filters.search}%`, `%${filters.search}%`);
    }

    if (whereConditions.length > 0) {
      const whereClause = ` WHERE ${whereConditions.join(' AND ')}`;
      query += whereClause;
      countQuery += whereClause;
    }

    query += ` GROUP BY c.id ORDER BY c.created_at DESC LIMIT ${Number(limit)} OFFSET ${Number(offset)}`;

    const [courses, countResult] = await Promise.all([
      db.query(query, params),
      db.query(countQuery, params)
    ]);

    const total = countResult[0].total;
    return { courses, total, totalPages: Math.ceil(total / limit) || 1 };
  }

  // Active courses shown publicly -> { courses, total, totalPages }
  static async getPublicCourses(page = 1, limit = 8) {
    return await Course.getCourses({ status: 'active' }, page, limit);
  }

  // Single public course
  static async getPublicCourse(courseId) {
    const rows = await db.query(
      `SELECT c.*, u.name as instructor_name,
              COUNT(DISTINCT e.id) as enrolled_count
       FROM courses c
       JOIN users u ON c.teacher_id = u.id
       LEFT JOIN enrollments e ON c.id = e.course_id AND e.status = 'active'
       WHERE c.id = ? AND c.status = 'active'
       GROUP BY c.id`,
      [courseId]
    );
    return rows[0] || null;
  }

  // Courses a student can still enroll in
  static async getAvailableCourses(studentId, page = 1, limit = 12) {
    const offset = (page - 1) * limit;

    const query = `
      SELECT c.*, u.name as instructor_name,
             COUNT(DISTINCT e.id) as enrolled_count
      FROM courses c
      JOIN users u ON c.teacher_id = u.id
      LEFT JOIN enrollments e ON c.id = e.course_id AND e.status = 'active'
      WHERE c.status = 'active'
        AND c.id NOT IN (
          SELECT course_id FROM enrollments
          WHERE student_id = ? AND status = 'active'
        )
      GROUP BY c.id
      ORDER BY c.created_at DESC
      LIMIT ${Number(limit)} OFFSET ${Number(offset)}
    `;
    const countQuery = `
      SELECT COUNT(DISTINCT c.id) as total
      FROM courses c
      WHERE c.status = 'active'
        AND c.id NOT IN (
          SELECT course_id FROM enrollments
          WHERE student_id = ? AND status = 'active'
        )
    `;

    const [courses, countResult] = await Promise.all([
      db.query(query, [studentId]),
      db.query(countQuery, [studentId])
    ]);

    const total = countResult[0].total;
    return { courses, total, totalPages: Math.ceil(total / limit) || 1 };
  }

  // Create a course. Accepts the camelCase API payload and maps it to columns.
  static async create(courseData = {}, instructorId = null) {
    const mapped = {
      course_code: courseData.course_code || courseData.code || null,
      title: courseData.title || null,
      description: courseData.description || null,
      teacher_id: courseData.teacher_id || instructorId,
      credits: courseData.credits ?? 3,
      department: courseData.department || null,
      category: courseData.category || null,
      status: courseData.status || 'pending',
      start_date: courseData.start_date || courseData.startDate || null,
      end_date: courseData.end_date || courseData.endDate || null,
      duration: courseData.duration ?? 12,
      max_students: courseData.max_students ?? courseData.maxStudents ?? 50,
      academic_year: courseData.academic_year || courseData.academicYear || null,
      semester: courseData.semester || null,
      syllabus: courseData.syllabus || null,
      requirements: courseData.requirements || null,
      learning_outcomes: courseData.learning_outcomes || courseData.learningOutcomes || null,
      fee_amount: courseData.fee_amount ?? courseData.feeAmount ?? 0
    };

    if (!mapped.course_code || !mapped.title || !mapped.teacher_id) {
      throw new Error('Course code, title and an instructor are required');
    }

    const columns = Object.keys(mapped).filter((key) => mapped[key] !== null && mapped[key] !== undefined);
    const placeholders = columns.map(() => '?').join(', ');

    const result = await db.query(
      `INSERT INTO courses (${columns.join(', ')}) VALUES (${placeholders})`,
      columns.map((key) => mapped[key])
    );

    return result.insertId;
  }

  // Update a course (allowlisted columns only)
  static async update(courseId, updateData = {}) {
    const allowed = [
      'course_code', 'title', 'description', 'teacher_id', 'credits', 'department', 'category',
      'status', 'start_date', 'end_date', 'duration', 'max_students', 'current_students',
      'academic_year', 'semester', 'syllabus', 'requirements', 'learning_outcomes',
      'fee_amount', 'course_image'
    ];

    const updates = {};
    for (const field of allowed) {
      if (updateData[field] !== undefined) updates[field] = updateData[field];
    }
    // camelCase aliases from API payloads
    const alias = { code: 'course_code', maxStudents: 'max_students', feeAmount: 'fee_amount', academicYear: 'academic_year' };
    for (const [from, to] of Object.entries(alias)) {
      if (updateData[from] !== undefined && updates[to] === undefined) updates[to] = updateData[from];
    }

    if (Object.keys(updates).length === 0) throw new Error('No valid fields to update');

    const setClause = Object.keys(updates).map((field) => `${field} = ?`).join(', ');
    const result = await db.query(
      `UPDATE courses SET ${setClause} WHERE id = ?`,
      [...Object.values(updates), courseId]
    );

    return result.affectedRows > 0;
  }

  // Delete (deactivate) a course
  static async delete(courseId) {
    const result = await db.query(
      "UPDATE courses SET status = 'inactive' WHERE id = ?",
      [courseId]
    );
    return result.affectedRows > 0;
  }

  // Single material inside a course
  static async getMaterial(courseId, materialId) {
    const rows = await db.query(
      'SELECT * FROM course_materials WHERE id = ? AND course_id = ?',
      [materialId, courseId]
    );
    return rows[0] || null;
  }

  // Add a material to a course
  static async addMaterial(courseId, materialData = {}) {
    const result = await db.query(
      `INSERT INTO course_materials (course_id, title, description, file_type, file_path, file_size, is_external, external_url)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        courseId,
        materialData.title,
        materialData.description || null,
        materialData.file_type || materialData.fileType || null,
        materialData.file_path || materialData.filePath || null,
        materialData.file_size || materialData.fileSize || null,
        materialData.is_external || materialData.isExternal ? 1 : 0,
        materialData.external_url || materialData.externalUrl || null
      ]
    );
    return result.insertId;
  }

  // Remove a material
  static async deleteMaterial(courseId, materialId) {
    await db.query('DELETE FROM course_materials WHERE id = ? AND course_id = ?', [materialId, courseId]);
    return { success: true };
  }

  // Reviews for a course (with student names)
  static async getReviews(courseId) {
    return await db.query(
      `SELECT r.*, u.name as student_name
       FROM course_reviews r
       JOIN users u ON r.student_id = u.id
       WHERE r.course_id = ?
       ORDER BY r.created_at DESC`,
      [courseId]
    );
  }

  // Add a review (one per student per course)
  static async addReview(courseId, studentId, reviewData = {}) {
    const rating = Number(reviewData.rating);
    if (!Number.isFinite(rating) || rating < 1 || rating > 5) {
      throw new Error('Rating must be between 1 and 5');
    }

    const existing = await db.query(
      'SELECT id FROM course_reviews WHERE course_id = ? AND student_id = ?',
      [courseId, studentId]
    );
    if (existing.length > 0) {
      throw new Error('You have already reviewed this course');
    }

    const result = await db.query(
      'INSERT INTO course_reviews (course_id, student_id, rating, comment) VALUES (?, ?, ?, ?)',
      [courseId, studentId, rating, reviewData.comment || null]
    );
    return result.insertId;
  }

  // Announcements for a course (course-scoped plus global)
  static async getAnnouncements(courseId) {
    return await db.query(
      `SELECT * FROM announcements
       WHERE is_active = 1 AND (course_id = ? OR course_id IS NULL)
       ORDER BY created_at DESC`,
      [courseId]
    );
  }

  // Create a course announcement
  static async createAnnouncement(courseId, instructorId, announcementData = {}) {
    const result = await db.query(
      'INSERT INTO announcements (title, content, type, audience, course_id, created_by) VALUES (?, ?, ?, ?, ?, ?)',
      [
        announcementData.title,
        announcementData.content,
        announcementData.type || 'academic',
        announcementData.audience || 'students',
        courseId,
        instructorId
      ]
    );
    return result.insertId;
  }

  // Progress for one student in one course
  static async getProgress(courseId, studentId) {
    const rows = await db.query(
      'SELECT * FROM course_progress WHERE course_id = ? AND student_id = ?',
      [courseId, studentId]
    );

    const base = {
      course_id: Number(courseId),
      student_id: Number(studentId),
      progress: 0,
      materials_viewed: 0,
      assignments_completed: 0,
      last_accessed: null
    };

    if (rows.length === 0) return base;

    const row = rows[0];
    return {
      ...row,
      materials_viewed: row.materials_viewed || 0,
      assignments_completed: row.assignments_completed || 0,
      progress: Number(row.progress) || 0
    };
  }

  // Upsert progress
  static async updateProgress(courseId, studentId, progressData = {}) {
    const allowed = ['progress', 'materials_viewed', 'assignments_completed', 'last_accessed'];
    const updates = {};
    for (const field of allowed) {
      if (progressData[field] !== undefined) updates[field] = progressData[field];
    }
    if (updates.last_accessed === undefined) updates.last_accessed = new Date();

    const columns = Object.keys(updates);
    const placeholders = columns.map(() => '?').join(', ');
    const setClause = columns.map((field) => `${field} = VALUES(${field})`).join(', ');

    await db.query(
      `INSERT INTO course_progress (course_id, student_id, ${columns.join(', ')})
       VALUES (?, ?, ${placeholders})
       ON DUPLICATE KEY UPDATE ${setClause}`,
      [courseId, studentId, ...columns.map((field) => updates[field])]
    );

    return { success: true };
  }

  // Search active courses -> { courses, total, totalPages }
  static async search(query, page = 1, limit = 10) {
    return await Course.getCourses({ search: query, status: 'active' }, page, limit);
  }

  // Courses in a category
  static async getByCategory(categoryId, page = 1, limit = 10) {
    return await Course.getCourses({ category: categoryId }, page, limit);
  }

  // Courses taught by an instructor
  static async getByInstructor(instructorId, page = 1, limit = 10) {
    return await Course.getCourses({ instructor: instructorId }, page, limit);
  }

  // Certificate data for a completed enrollment
  static async generateCertificate(courseId, studentId) {
    const rows = await db.query(
      `SELECT
         e.id as enrollment_id, e.completion_date,
         u.name as student_name, u.student_id as student_number,
         c.title as course_title, c.course_code, c.credits,
         e.grade as final_grade,
         inst.name as instructor_name
       FROM enrollments e
       JOIN users u ON e.student_id = u.id
       JOIN courses c ON e.course_id = c.id
       JOIN users inst ON c.teacher_id = inst.id
       WHERE e.course_id = ? AND e.student_id = ?
       LIMIT 1`,
      [courseId, studentId]
    );

    if (rows.length === 0) throw new Error('You are not enrolled in this course');

    const enrollment = rows[0];
    if (enrollment.final_grade == null && enrollment.completion_date == null) {
      throw new Error('Course is not complete yet');
    }

    const certificateCode = `CERT-${courseId}-${studentId}-${Date.now().toString(36).toUpperCase()}`;
    return {
      certificate_code: certificateCode,
      student_name: enrollment.student_name,
      student_number: enrollment.student_number,
      course_title: enrollment.course_title,
      course_code: enrollment.course_code,
      credits: enrollment.credits,
      final_grade: enrollment.final_grade,
      completed_at: enrollment.completion_date,
      instructor_name: enrollment.instructor_name
    };
  }

  // Mark an enrollment complete (sets the grade when given)
  static async markComplete(courseId, studentId, grade = null) {
    const result = grade
      ? await db.query(
          "UPDATE enrollments SET status = 'completed', completion_date = CURDATE(), grade = ? WHERE course_id = ? AND student_id = ?",
          [grade, courseId, studentId]
        )
      : await db.query(
          "UPDATE enrollments SET status = 'completed', completion_date = CURDATE() WHERE course_id = ? AND student_id = ?",
          [courseId, studentId]
        );

    if (result.affectedRows === 0) throw new Error('Enrollment not found');
    return { success: true };
  }
}

module.exports = Course;
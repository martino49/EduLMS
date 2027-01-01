const Course = require('../../models/Course');
const { pool: db } = require('../../../config/database');
const storageService = require('../../services/storageService');

const courseController = {
  // Download a course material. Files are streamed THROUGH the app (never a
  // direct blob-CDN link): some ISP DNS resolvers route the blob CDN to
  // unreachable edges, while Vercel functions fetch blobs from within
  // Vercel's own network. Also enforces access: course instructor, enrolled
  // student, or admin only.
  downloadMaterial: async (req, res) => {
    try {
      const [rows] = await db.query(
        `SELECT m.id, m.file_path, m.is_external, m.external_url,
                c.id AS course_id, c.teacher_id
         FROM course_materials m
         JOIN courses c ON m.course_id = c.id
         WHERE m.id = ?`,
        [req.params.materialId]
      );
      if (!rows.length) {
        return res.status(404).send('Material not found');
      }
      const mat = rows[0];
      const role = String((req.user && req.user.role_name) || '').toLowerCase();
      const allowed = role === 'admin' || mat.teacher_id === req.user.id;
      if (!allowed) {
        const [enr] = await db.query(
          "SELECT id FROM enrollments WHERE course_id = ? AND student_id = ? AND status = 'active'",
          [mat.course_id, req.user.id]
        );
        if (!enr.length) {
          return res.status(403).send('Access denied');
        }
      }
      if (mat.is_external) {
        if (!mat.external_url) return res.status(404).send('This material has no link');
        return res.redirect(mat.external_url);
      }
      if (!mat.file_path) {
        return res.status(404).send('This material has no file');
      }
      // Open in the browser (inline) with a title-based filename so saved
      // copies are named after the material, not the generated blob key.
      const [titleRows] = await db.query('SELECT title FROM course_materials WHERE id = ?', [mat.id]);
      const ext = (mat.file_path.match(/\.[a-z0-9]{1,10}$/i) || [''])[0];
      const name = `${(titleRows[0] && titleRows[0].title) || 'material'}${ext}`;
      await storageService.streamToResponse(res, mat.file_path, name.slice(0, 120), 'inline');
    } catch (error) {
      console.error('Download material error:', error.message);
      if (!res.headersSent) res.status(500).send('Error downloading material');
    }
  },
  // List all courses (with pagination and filtering)
  listCourses: async (req, res) => {
    try {
      const page = parseInt(req.query.page) || 1;
      const limit = parseInt(req.query.limit) || 10;
      const category = req.query.category || '';
      const instructor = req.query.instructor || '';
      const level = req.query.level || '';
      const search = req.query.search || '';

      const filters = {};
      if (category) filters.category = category;
      if (instructor) filters.instructor = instructor;
      if (level) filters.level = level;
      if (search) filters.search = search;

      const coursesData = await Course.getCourses(filters, page, limit);

      res.json({
        success: true,
        data: {
          courses: coursesData.courses,
          pagination: {
            current: page,
            pages: coursesData.totalPages,
            total: coursesData.total
          }
        }
      });
    } catch (error) {
      console.error('List courses error:', error);
      res.status(500).json({
        success: false,
        message: 'Error loading courses',
        error: error.message
      });
    }
  },

  // List public courses (no authentication required)

  // View single course

  // View public course (no authentication required)

  // Available courses for enrollment

  // Enroll in course

  // Drop course

  // Create course (instructor/admin only)

  // Update course (instructor/admin only)

  // Delete course (instructor/admin only)

  // Get course materials

  // Download course material

  // Upload course material (instructor/admin only)

  // Delete course material (instructor/admin only)

  // Get course reviews

  // Submit course review

  // Get course announcements

  // Create announcement (instructor/admin only)

  // Get course progress

  // Update course progress

  // Search courses

  // Get courses by category

  // Get courses by instructor

  // Generate certificate

  // Mark course as complete
};

module.exports = courseController;
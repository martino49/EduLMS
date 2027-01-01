const express = require('express');
const router = express.Router();
const courseController = require('../controllers/academic/courseController');
const { isAuthenticated } = require('../middleware/auth');

// Apply authentication middleware to all routes
router.use(isAuthenticated);

// Course catalog page (target of the homepage "Explore courses" links).
// The former JSON/REST endpoints under /courses were dead (zero UI
// references) and were removed; portal routers own all course workflows.
router.get('/', courseController.listCourses);

// Authorized, app-proxied material download (works on Vercel regardless of
// how the client's DNS resolves the blob CDN; enforces enrollment/ownership)
router.get('/materials/:materialId/download', courseController.downloadMaterial);

module.exports = router;
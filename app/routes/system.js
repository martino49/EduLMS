const express = require('express');
const router = express.Router();
const SystemSetting = require('../models/SystemSetting');
const AuditLog = require('../models/AuditLog');

// Import notification routes with error handling
let notificationRoutes;
try {
    notificationRoutes = require('./notifications');
    console.log('✅ Notification routes imported successfully');
} catch (error) {
    console.error('❌ Failed to import notification routes:', error);
    // Create a stub router if import fails
    notificationRoutes = express.Router();
    notificationRoutes.get('/', (req, res) => res.send('Notifications route not available'));
}

// Mount the routes
router.use('/notifications', notificationRoutes);

// Other system routes
router.get('/settings', async (req, res) => {
    try {
        const settings = await SystemSetting.findAll();
        res.render('admin/system/settings', { title: 'System Settings', settings });
    } catch (error) {
        console.error('Load settings error:', error);
        res.render('admin/system/settings', { title: 'System Settings', settings: [] });
    }
});

router.get('/audit-logs', async (req, res) => {
    try {
        const page = parseInt(req.query.page, 10) || 1;
        const filters = {};
        if (req.query.action) filters.action = req.query.action;
        if (req.query.search) filters.search = req.query.search;

        const result = await AuditLog.findAll(filters, page, 50);
        res.render('admin/system/audit-logs', {
            title: 'Audit Logs',
            logs: result.logs,
            pagination: { current: page, totalPages: Math.max(1, Math.ceil(result.total / 50)), total: result.total },
            filters: req.query
        });
    } catch (error) {
        console.error('Load audit logs error:', error);
        res.render('admin/system/audit-logs', { title: 'Audit Logs', logs: [], pagination: { current: 1, totalPages: 1, total: 0 }, filters: {} });
    }
});

router.get('/backup', (req, res) => {
    res.render('admin/system/backup', { title: 'Backup & Restore' });
});

router.get('/system-health', async (req, res) => {
    const health = await require('../config/database').checkDatabaseHealth();
    res.render('admin/system/system-health', {
        title: 'System Health',
        health,
        uptime: process.uptime(),
        memory: process.memoryUsage()
    });
});

console.log('✅ System routes configured');

module.exports = router;
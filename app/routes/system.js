const express = require('express');
const router = express.Router();
const SystemSetting = require('../models/SystemSetting');
const AuditLog = require('../models/AuditLog');

// Import notification routes with error handling
let notificationRoutes;
try {
    notificationRoutes = require('./notifications');
    console.log('Notification routes imported successfully');
} catch (error) {
    console.error('Failed to import notification routes:', error);
    // Create a stub router if import fails
    notificationRoutes = express.Router();
    notificationRoutes.get('/', (req, res) => res.send('Notifications route not available'));
}

// Mount the routes
router.use('/notifications', notificationRoutes);

// Other system routes
router.get('/settings', async (req, res) => {
    res.locals.pageTitle = 'System Settings';
    try {
        const rows = await SystemSetting.findAll();
        const settings = {};
        (rows || []).forEach(r => { settings[r.setting_key] = r.setting_value; });
        res.render('admin/system/settings', { title: 'System Settings', settings });
    } catch (error) {
        console.error('Load settings error:', error);
        res.render('admin/system/settings', { title: 'System Settings', settings: {} });
    }
});

router.get('/audit-logs', async (req, res) => {
    res.locals.pageTitle = 'System Audit Logs';
    try {
        const page = parseInt(req.query.page, 10) || 1;
        const filters = {};
        if (req.query.action) filters.action = req.query.action;
        if (req.query.search) filters.search = req.query.search;

        const result = await AuditLog.findAll(filters, page, 50);
        res.render('admin/system/audit-logs', {
            title: 'Audit Logs',
            auditLogs: result.logs,
            pagination: { current: page, totalPages: Math.max(1, Math.ceil(result.total / 50)), total: result.total },
            filters: req.query
        });
    } catch (error) {
        console.error('Load audit logs error:', error);
        res.render('admin/system/audit-logs', { title: 'Audit Logs', auditLogs: [], pagination: { current: 1, totalPages: 1, total: 0 }, filters: {} });
    }
});

router.post('/audit-logs/clear', async (req, res) => {
    try {
        await require('../../config/database').query('DELETE FROM audit_logs');
        req.flash('success_msg', 'Audit logs cleared');
    } catch (error) {
        console.error('Clear audit logs error:', error);
        req.flash('error_msg', 'Error clearing audit logs');
    }
    res.redirect('/system/audit-logs');
});

router.get('/audit-logs/export', async (req, res) => {
    try {
        const logs = await require('../../config/database').query(
            `SELECT al.id, al.created_at, al.action, al.module, al.table_name, al.record_id,
                    u.name as user_name, al.ip_address, al.user_agent, al.details
             FROM audit_logs al
             LEFT JOIN users u ON al.user_id = u.id
             ORDER BY al.id DESC LIMIT 5000`
        );
        const esc = (v) => {
            if (v == null) return '';
            const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
            return '"' + s.replace(/"/g, '""') + '"';
        };
        const lines = ['id,created_at,action,module,table_name,record_id,user,ip_address,user_agent,details'];
        logs.forEach(l => {
            lines.push([l.id, l.created_at, l.action, l.module, l.table_name, l.record_id, l.user_name, l.ip_address, l.user_agent, l.details].map(esc).join(','));
        });
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="audit-logs.csv"');
        res.send(lines.join('\r\n'));
    } catch (error) {
        console.error('Export audit logs error:', error);
        req.flash('error_msg', 'Error exporting audit logs');
        res.redirect('/system/audit-logs');
    }
});

router.get('/backup', (req, res) => {
    res.locals.pageTitle = 'Backup & Restore';
    res.render('admin/system/backup', { title: 'Backup & Restore' });
});

router.get('/system-health', async (req, res) => {
    res.locals.pageTitle = 'System Health';
    const database = require('../../config/database');
    let metrics = {
        totalUsers: 0,
        totalCourses: 0,
        totalPayments: 0,
        totalAssignments: 0,
        databaseStatus: 'Unhealthy',
        serverUptime: '-'
    };
    try {
        const health = await database.checkDatabaseHealth();
        const [users, courses, payments, assignments] = await Promise.all([
            database.query('SELECT COUNT(*) as n FROM users'),
            database.query('SELECT COUNT(*) as n FROM courses'),
            database.query('SELECT COUNT(*) as n FROM payments'),
            database.query('SELECT COUNT(*) as n FROM assignments')
        ]);
        const upSec = Math.floor(process.uptime());
        const uptimeStr = upSec >= 3600
            ? `${Math.floor(upSec / 3600)}h ${Math.floor((upSec % 3600) / 60)}m`
            : `${Math.floor(upSec / 60)}m ${upSec % 60}s`;
        metrics = {
            totalUsers: users[0].n,
            totalCourses: courses[0].n,
            totalPayments: payments[0].n,
            totalAssignments: assignments[0].n,
            databaseStatus: health.healthy ? 'Healthy' : 'Unhealthy',
            serverUptime: uptimeStr
        };
        res.render('admin/system/system-health', {
            title: 'System Health',
            metrics,
            health,
            uptime: process.uptime(),
            memory: process.memoryUsage()
        });
    } catch (error) {
        console.error('System health check error:', error);
        res.render('admin/system/system-health', {
            title: 'System Health',
            metrics,
            health: { healthy: false, error: error.message },
            uptime: process.uptime(),
            memory: process.memoryUsage()
        });
    }
});

console.log('System routes configured');

module.exports = router;
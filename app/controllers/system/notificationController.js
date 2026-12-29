// Notification controller backed by the notifications table.
const db = require('../../../config/database');

const NOTIFICATION_TYPES = ['info', 'warning', 'error', 'success'];

const getNotifications = async (req, res) => {
    try {
        const page = parseInt(req.query.page, 10) || 1;
        const limit = 20;
        const offset = (page - 1) * limit;
        const filters = {};
        if (req.query.type) filters.type = req.query.type;
        if (req.query.search) filters.search = req.query.search;

        const whereConditions = [];
        const params = [];

        if (filters.type) {
            whereConditions.push('type = ?');
            params.push(filters.type);
        }
        if (filters.search) {
            whereConditions.push('(title LIKE ? OR message LIKE ?)');
            params.push(`%${filters.search}%`, `%${filters.search}%`);
        }

        const whereClause = whereConditions.length > 0 ? ` WHERE ${whereConditions.join(' AND ')}` : '';

        const [notifications, countResult, unreadResult] = await Promise.all([
            db.query(`SELECT * FROM notifications${whereClause} ORDER BY created_at DESC LIMIT ${limit} OFFSET ${offset}`, params),
            db.query(`SELECT COUNT(*) as total FROM notifications${whereClause}`, params),
            db.query("SELECT COUNT(*) as count FROM notifications WHERE status = 'unread'")
        ]);

        const total = countResult[0].total;
    res.render('admin/notifications/list', {
        title: 'Notifications',
        pageTitle: 'Notifications',
            notifications,
            pagination: {
                current: page,
                pages: Math.max(1, Math.ceil(total / limit)),
                total,
                hasNext: page * limit < total,
                hasPrev: page > 1
            },
            stats: { unread: unreadResult[0].count },
            filters
        });
    } catch (error) {
        console.error('Get notifications error:', error);
        res.status(500).render('admin/notifications/list', { title: 'Notifications', notifications: [], pagination: { current: 1, pages: 1, total: 0 }, stats: {}, filters: {} });
    }
};

const getCreateNotification = async (req, res) => {
    try {
        const recipients = await db.query(
            "SELECT id, name, email, role_id FROM users WHERE is_active = 1 ORDER BY name"
        );
    res.render('admin/notifications/create', {
        title: 'Create Notification',
        pageTitle: 'Create Notification',
            recipients,
            students: recipients.filter((user) => user.role_id === 2),
            instructors: recipients.filter((user) => user.role_id === 3)
        });
    } catch (error) {
        console.error('Get create notification error:', error);
        res.redirect('/notifications/');
    }
};

const createNotification = async (req, res) => {
    try {
        const { title, message, type = 'info' } = req.body;

        if (!title || !message) {
            req.flash('error_msg', 'Title and message are required');
            return res.redirect('/notifications/create');
        }

        const notificationType = NOTIFICATION_TYPES.includes(type) ? type : 'info';

        // audience: all | students | instructors | a list of user ids
        let recipientIds = [];
        const audience = req.body.audience || 'all';
        if (audience === 'students') {
            const rows = await db.query("SELECT id FROM users WHERE role_id = 2 AND is_active = 1");
            recipientIds = rows.map((row) => row.id);
        } else if (audience === 'instructors') {
            const rows = await db.query("SELECT id FROM users WHERE role_id = 3 AND is_active = 1");
            recipientIds = rows.map((row) => row.id);
        } else if (audience !== 'all') {
            recipientIds = Array.isArray(req.body.recipients) ? req.body.recipients.map(Number).filter(Boolean) : [];
        }
        if (audience === 'all') {
            const rows = await db.query('SELECT id FROM users WHERE is_active = 1');
            recipientIds = rows.map((row) => row.id);
        }

        for (const userId of recipientIds) {
            await db.query(
                'INSERT INTO notifications (user_id, title, message, type, status) VALUES (?, ?, ?, ?, ?)',
                [userId, title, message, notificationType, 'unread']
            );
        }

        req.flash('success_msg', `Notification sent to ${recipientIds.length} recipient(s)`);
        res.redirect('/notifications/');
    } catch (error) {
        console.error('Create notification error:', error);
        req.flash('error_msg', 'Failed to create notification');
        res.redirect('/notifications/create');
    }
};

const getNotificationDetails = async (req, res) => {
    try {
        const rows = await db.query('SELECT * FROM notifications WHERE id = ?', [req.params.id]);
        if (rows.length === 0) {
            req.flash('error_msg', 'Notification not found');
            return res.redirect('/notifications/');
        }

    res.render('admin/notifications/view', {
        title: 'Notification Details',
        pageTitle: 'Notification Details',
            notification: rows[0],
            recipients: [],
            relatedNotifications: []
        });
    } catch (error) {
        console.error('Get notification details error:', error);
        res.redirect('/notifications/');
    }
};

const deleteNotification = async (req, res) => {
    try {
        await db.query('DELETE FROM notifications WHERE id = ?', [req.params.id]);
        res.json({ success: true, message: 'Notification deleted' });
    } catch (error) {
        console.error('Delete notification error:', error);
        res.status(500).json({ success: false, message: 'Error deleting notification' });
    }
};

const bulkAction = async (req, res) => {
    try {
        const { action, ids } = req.body;
        const idList = Array.isArray(ids) ? ids.map(Number).filter(Boolean) : [];

        if (idList.length === 0) {
            return res.status(400).json({ success: false, message: 'No notifications selected' });
        }

        const placeholders = idList.map(() => '?').join(', ');
        if (action === 'mark-read') {
            await db.query(`UPDATE notifications SET status = 'read' WHERE id IN (${placeholders})`, idList);
        } else if (action === 'delete') {
            await db.query(`DELETE FROM notifications WHERE id IN (${placeholders})`, idList);
        } else {
            return res.status(400).json({ success: false, message: 'Unknown action' });
        }

        res.json({ success: true, message: 'Bulk action completed' });
    } catch (error) {
        console.error('Bulk action error:', error);
        res.status(500).json({ success: false, message: 'Error in bulk action' });
    }
};

const markRead = async (req, res) => {
    try {
        await db.query(
            "UPDATE notifications SET status = 'read' WHERE id = ? AND user_id = ?",
            [req.params.id, req.user.id]
        );
        res.json({ success: true });
    } catch (error) {
        console.error('Mark read error:', error);
        res.status(500).json({ success: false, message: 'Error updating notification' });
    }
};

module.exports = {
    getNotifications,
    getCreateNotification,
    createNotification,
    getNotificationDetails,
    deleteNotification,
    bulkAction,
    markRead
};
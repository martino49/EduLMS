const path = require('path');
const fs = require('fs').promises;

// File upload helper
const handleFileUpload = async (file, uploadPath, allowedTypes = []) => {
    try {
        if (!file) {
            return { success: false, error: 'No file provided' };
        }

        // Check file type
        if (allowedTypes.length > 0 && !allowedTypes.includes(file.mimetype)) {
            return { success: false, error: 'File type not allowed' };
        }

        // Generate unique filename
        const fileExt = path.extname(file.originalname);
        const fileName = `${Date.now()}-${Math.random().toString(36).substring(2)}${fileExt}`;
        const filePath = path.join(uploadPath, fileName);

        // Ensure upload directory exists
        await fs.mkdir(uploadPath, { recursive: true });

        // Move file
        await fs.rename(file.path, filePath);

        return {
            success: true,
            fileName: fileName,
            filePath: filePath,
            originalName: file.originalname,
            mimeType: file.mimetype,
            size: file.size
        };
    } catch (error) {
        return { success: false, error: error.message };
    }
};

// Delete file helper
const deleteFile = async (filePath) => {
    try {
        await fs.unlink(filePath);
        return { success: true };
    } catch (error) {
        return { success: false, error: error.message };
    }
};

// Send response helper
const sendResponse = (res, statusCode, success, message, data = null) => {
    const response = { success, message };
    if (data) response.data = data;
    return res.status(statusCode).json(response);
};

// Error handler
const handleError = (res, error, customMessage = 'An error occurred') => {
    console.error('Error:', error);
    
    let message = customMessage;
    let statusCode = 500;

    if (error.name === 'SequelizeValidationError') {
        message = 'Validation error';
        statusCode = 400;
    } else if (error.name === 'SequelizeUniqueConstraintError') {
        message = 'Record already exists';
        statusCode = 400;
    } else if (error.name === 'SequelizeForeignKeyConstraintError') {
        message = 'Related record not found';
        statusCode = 400;
    }

    return sendResponse(res, statusCode, false, message);
};

// Generate pagination links
const generatePaginationLinks = (req, page, totalPages) => {
    const baseUrl = `${req.protocol}://${req.get('host')}${req.baseUrl}${req.path}`;
    const query = { ...req.query };
    
    const links = {
        first: null,
        prev: null,
        next: null,
        last: null
    };

    if (page > 1) {
        query.page = 1;
        links.first = `${baseUrl}?${new URLSearchParams(query)}`;
        
        query.page = page - 1;
        links.prev = `${baseUrl}?${new URLSearchParams(query)}`;
    }

    if (page < totalPages) {
        query.page = page + 1;
        links.next = `${baseUrl}?${new URLSearchParams(query)}`;
        
        query.page = totalPages;
        links.last = `${baseUrl}?${new URLSearchParams(query)}`;
    }

    return links;
};

// Sanitize user input for SQL
const sanitizeSQL = (input) => {
    if (typeof input !== 'string') return input;
    return input.replace(/['";\\]/g, '');
};

// Check if user has permission
const hasPermission = (user, requiredPermissions) => {
    if (!user || !user.role) return false;
    
    const rolePermissions = {
        admin: ['read', 'write', 'delete', 'manage_users', 'manage_courses', 'manage_finance'],
        instructor: ['read', 'write', 'manage_courses', 'manage_assignments', 'manage_grades'],
        finance: ['read', 'write', 'manage_finance', 'manage_payments'],
        student: ['read', 'submit_assignments', 'view_grades']
    };

    const userPermissions = rolePermissions[user.role] || [];
    return requiredPermissions.every(permission => userPermissions.includes(permission));
};

// Generate receipt number
const generateReceiptNumber = () => {
    const timestamp = Date.now().toString();
    const random = Math.floor(1000 + Math.random() * 9000);
    return `RCP${timestamp.slice(-6)}${random}`;
};

// Calculate due date
const calculateDueDate = (days = 30) => {
    const dueDate = new Date();
    dueDate.setDate(dueDate.getDate() + days);
    return dueDate;
};

// Format phone number to Kenyan format
const formatPhoneNumber = (phone) => {
    if (!phone) return null;
    
    // Remove any non-digit characters
    let cleaned = phone.replace(/\D/g, '');
    
    // Convert to 254 format
    if (cleaned.startsWith('0')) {
        cleaned = '254' + cleaned.substring(1);
    } else if (cleaned.startsWith('7') || cleaned.startsWith('1')) {
        cleaned = '254' + cleaned;
    }
    
    return cleaned;
};

// Format a date as YYYY-MM-DD (null-safe)
const formatDate = (date) => {
    if (!date) return null;
    const d = new Date(date);
    if (Number.isNaN(d.getTime())) return null;
    return d.toISOString().slice(0, 10);
};

// Format a date-time as YYYY-MM-DD HH:mm (null-safe)
const formatDateTime = (date) => {
    if (!date) return null;
    const d = new Date(date);
    if (Number.isNaN(d.getTime())) return null;
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

// Format a number as KES currency
const formatCurrency = (amount, currency = 'KES') => {
    const value = Number(amount);
    if (!Number.isFinite(value)) return `-- ${currency}`;
    return `${currency} ${value.toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

// Academic year for a date, e.g. 2025/2026 from 2025-09
const getAcademicYear = (date = new Date()) => {
    const d = new Date(date);
    const year = d.getFullYear();
    const month = d.getMonth(); // 0 = January
    return month >= 7 ? `${year}/${year + 1}` : `${year - 1}/${year}`;
};

// Semester from a date (Sep-Dec -> 1, Jan-May -> 2)
const getSemesterFromDate = (date = new Date()) => {
    const month = new Date(date).getMonth();
    return month >= 7 || month === 0 ? 1 : 2;
};

// Grade letter from a percentage
const getGradeFromPercentage = (percentage) => {
    const p = Number(percentage);
    if (!Number.isFinite(p)) return null;
    if (p >= 80) return 'A';
    if (p >= 70) return 'B';
    if (p >= 60) return 'C';
    if (p >= 50) return 'D';
    return 'F';
};

// GPA from grade records ({ grade_points, credits }) or plain numbers
const calculateGPA = (records = []) => {
    let points = 0;
    let credits = 0;
    for (const r of records) {
        const gp = Number(r.grade_points);
        const cr = Number(r.credits);
        if (Number.isFinite(gp) && Number.isFinite(cr) && cr > 0) {
            points += gp * cr;
            credits += cr;
        }
    }
    return { gpa: credits > 0 ? Number((points / credits).toFixed(2)) : 0, totalCredits: credits };
};

// Initials for avatars, e.g. "Jane Instructor" -> "JI"
const generateInitials = (user) => {
    if (!user) return '?';
    const name = user.name || user.firstName || user.email || '';
    const parts = String(name).trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return '?';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
};

// Percentage complete for a course from its completed/total assignment counts
const calculateCourseProgress = (completed, total) => {
    const done = Number(completed);
    const all = Number(total);
    if (!Number.isFinite(all) || all <= 0) return 0;
    if (!Number.isFinite(done) || done <= 0) return 0;
    return Math.min(100, Math.round((done / all) * 100));
};

module.exports = {
    handleFileUpload,
    deleteFile,
    sendResponse,
    handleError,
    generatePaginationLinks,
    sanitizeSQL,
    hasPermission,
    generateReceiptNumber,
    calculateDueDate,
    formatPhoneNumber,
    formatDate,
    formatDateTime,
    formatCurrency,
    getAcademicYear,
    getSemesterFromDate,
    calculateGPA,
    getGradeFromPercentage,
    generateInitials,
    calculateCourseProgress
};
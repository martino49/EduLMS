// Invoice module — finance billing documents
const { pool: db } = require('../../../config/database');

const invoiceController = {
  // GET /finance/invoices — invoice history
  listInvoices: async (req, res) => {
    try {
      const [invoices] = await db.query(`
        SELECT i.*, u.name as student_name, u.student_id, u.email as student_email,
               fs.name as fee_name
        FROM invoices i
        JOIN users u ON i.student_id = u.id
        LEFT JOIN fee_structures fs ON i.fee_structure_id = fs.id
        ORDER BY i.created_at DESC
        LIMIT 200
      `);

      res.render('finance/invoices/history', {
        title: 'Invoices - EduLMS',
        layout: 'layouts/finance-layout',
        currentUser: req.user,
        currentPage: 'invoices',
        invoices,
        pageTitle: 'Invoices',
        breadcrumbs: [{ title: 'Invoices', url: '/finance/invoices', active: true }]
      });
    } catch (error) {
      console.error('List invoices error:', error);
      req.flash('error_msg', 'Error loading invoices');
      res.redirect('/finance/dashboard');
    }
  },

  // GET /finance/invoices/generate
  showGenerate: async (req, res) => {
    try {
      const [studentRows] = await db.query(`
        SELECT u.id, u.name, u.student_id, u.email, u.department
        FROM users u
        WHERE u.role_id = (SELECT id FROM roles WHERE name = 'student') AND u.is_active = 1
        ORDER BY u.name
      `);
      const [feeRows] = await db.query(
        'SELECT id, name, amount, academic_year, semester FROM fee_structures WHERE is_active = 1 ORDER BY name'
      );

      // Shape rows to the legacy view contract (_id, studentId, user.firstName, program...)
      const students = studentRows.map(s => {
        const parts = String(s.name || '').trim().split(/\s+/);
        return {
          _id: s.id,
          id: s.id,
          studentId: s.student_id || String(s.id),
          user: { firstName: parts[0] || '', lastName: parts.slice(1).join(' ') },
          program: s.department || '—',
          academicYear: '',
          semester: '',
          feeBalance: 0
        };
      });
      const feeStructures = feeRows.map(f => ({
        _id: f.id,
        id: f.id,
        name: f.name,
        amount: f.amount,
        academicYear: f.academic_year || '',
        semester: f.semester || ''
      }));

      res.render('finance/invoices/generate', {
        title: 'Generate Invoice - EduLMS',
        layout: 'layouts/finance-layout',
        currentUser: req.user,
        currentPage: 'invoices',
        students,
        feeStructures,
        pageTitle: 'Generate Invoice',
        breadcrumbs: [
          { title: 'Invoices', url: '/finance/invoices' },
          { title: 'Generate', url: '/finance/invoices/generate', active: true }]
      });
    } catch (error) {
      console.error('Show invoice generate error:', error);
      req.flash('error_msg', 'Error loading invoice form');
      res.redirect('/finance/invoices');
    }
  },

  // POST /finance/invoices/generate
  createInvoice: async (req, res) => {
    try {
      const { studentId, feeStructureId, dueDate, notes, action } = req.body;

      const errors = [];
      if (!studentId) errors.push('Student is required');
      if (!dueDate) errors.push('Due date is required');

      const item = (req.body.items && req.body.items[0]) || {};
      const baseAmount = parseFloat(item.amount);
      if (isNaN(baseAmount) || baseAmount <= 0) errors.push('Item amount must be a positive number');

      let additional = 0;
      const addCharges = [];
      const rawAdd = req.body.additionalCharges;
      const addList = Array.isArray(rawAdd) ? rawAdd : (rawAdd ? Object.values(rawAdd) : []);
      for (const ac of addList) {
        const amt = parseFloat(ac && ac.amount);
        if (!isNaN(amt) && amt > 0) {
          additional += amt;
          addCharges.push({
            description: String((ac && ac.description) || '').trim(),
            amount: amt,
            quantity: parseInt(ac && ac.quantity, 10) || 1
          });
        }
      }

      if (errors.length) {
        req.flash('error_msg', errors.join('. '));
        return res.redirect('/finance/invoices/generate');
      }

      const [stuRows] = await db.query('SELECT id FROM users WHERE id = ? AND is_active = 1', [studentId]);
      if (!stuRows.length) {
        req.flash('error_msg', 'Student not found');
        return res.redirect('/finance/invoices/generate');
      }

      // Invoice number: INV-<year>-<sequence>
      const year = new Date().getFullYear();
      const [cntRows] = await db.query('SELECT COUNT(*) as cnt FROM invoices WHERE YEAR(created_at) = ?', [year]);
      const seq = Number(cntRows[0].cnt) + 1;
      const invoiceNumber = `INV-${year}-${String(seq).padStart(4, '0')}`;

      const total = baseAmount + additional;
      const status = action === 'save_send' ? 'sent' : 'draft';
      const items = [{
        description: String(item.description || '').trim() || 'Invoice item',
        amount: baseAmount,
        quantity: 1
      }];

      const [result] = await db.query(`
        INSERT INTO invoices
          (invoice_number, student_id, fee_structure_id, subtotal, additional_charges,
           total_amount, items, status, issue_date, due_date, notes, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURDATE(), ?, ?, ?)
      `, [
        invoiceNumber, studentId, feeStructureId || null, baseAmount, additional,
        total, JSON.stringify(items), status, dueDate, notes || null, req.user.id
      ]);

      if (status === 'sent') {
        await db.query(
          'INSERT INTO notifications (user_id, title, message, type, related_id, related_type) VALUES (?, ?, ?, ?, ?, ?)',
          [studentId, `Invoice ${invoiceNumber}`, `An invoice of KES ${Number(total).toLocaleString()} is due on ${dueDate}.`, 'info', result.insertId, 'invoice']
        ).catch(() => { });
      }

      req.flash('success_msg', status === 'sent'
        ? `Invoice ${invoiceNumber} created and sent to the student`
        : `Invoice ${invoiceNumber} saved as draft`);
      res.redirect(`/finance/invoices/${result.insertId}`);
    } catch (error) {
      console.error('Create invoice error:', error);
      req.flash('error_msg', 'Error creating invoice: ' + error.message);
      res.redirect('/finance/invoices/generate');
    }
  },

  // GET /finance/invoices/:id
  viewInvoice: async (req, res) => {
    try {
      const [rows] = await db.query(`
        SELECT i.*, u.name as student_name, u.student_id, u.email as student_email, u.phone,
               fs.name as fee_name, fs.fee_type
        FROM invoices i
        JOIN users u ON i.student_id = u.id
        LEFT JOIN fee_structures fs ON i.fee_structure_id = fs.id
        WHERE i.id = ?
      `, [req.params.id]);

      if (!rows.length) {
        req.flash('error_msg', 'Invoice not found');
        return res.redirect('/finance/invoices');
      }

      res.render('finance/invoices/view', {
        title: `Invoice ${rows[0].invoice_number || ''} - EduLMS`,
        layout: 'layouts/finance-layout',
        currentUser: req.user,
        currentPage: 'invoices',
        invoice: rows[0],
        pageTitle: `Invoice ${rows[0].invoice_number || '#' + req.params.id}`,
        breadcrumbs: [
          { title: 'Invoices', url: '/finance/invoices' },
          { title: rows[0].invoice_number || `#${req.params.id}`, url: `/finance/invoices/${req.params.id}`, active: true }]
      });
    } catch (error) {
      console.error('View invoice error:', error);
      req.flash('error_msg', 'Error loading invoice');
      res.redirect('/finance/invoices');
    }
  },

  // POST /finance/invoices/:id/send
  sendInvoice: async (req, res) => {
    try {
      const [rows] = await db.query('SELECT * FROM invoices WHERE id = ?', [req.params.id]);
      if (!rows.length) {
        req.flash('error_msg', 'Invoice not found');
        return res.redirect('/finance/invoices');
      }
      const invoice = rows[0];

      if (invoice.status === 'draft') {
        await db.query("UPDATE invoices SET status = 'sent' WHERE id = ?", [req.params.id]);
        await db.query(
          'INSERT INTO notifications (user_id, title, message, type, related_id, related_type) VALUES (?, ?, ?, ?, ?, ?)',
          [invoice.student_id, `Invoice ${invoice.invoice_number}`, `An invoice of KES ${Number(invoice.total_amount).toLocaleString()} is due on ${invoice.due_date}.`, 'info', invoice.id, 'invoice']
        ).catch(() => { });
        req.flash('success_msg', `Invoice ${invoice.invoice_number} sent to the student`);
      } else {
        req.flash('error_msg', `Invoice is already ${invoice.status}`);
      }
      res.redirect(`/finance/invoices/${req.params.id}`);
    } catch (error) {
      console.error('Send invoice error:', error);
      req.flash('error_msg', 'Error sending invoice');
      res.redirect('/finance/invoices');
    }
  },

  // GET /finance/invoices/bulk — bulk generation form
  showBulkGenerate: async (req, res) => {
    try {
      const [feeRows] = await db.query(
        'SELECT id, name, amount, department FROM fee_structures WHERE is_active = 1 ORDER BY name'
      );
      const [deptRows] = await db.query(
        "SELECT DISTINCT department FROM courses WHERE department IS NOT NULL AND department <> '' ORDER BY department"
      );
      res.render('finance/invoices/bulk', {
        title: 'Bulk Invoice Generation - EduLMS',
        layout: 'layouts/finance-layout',
        currentUser: req.user,
        currentPage: 'invoices',
        feeStructures: feeRows,
        departments: deptRows.map(r => r.department),
        pageTitle: 'Bulk Generate Invoices',
        breadcrumbs: [
          { title: 'Invoices', url: '/finance/invoices' },
          { title: 'Bulk Generate', url: '/finance/invoices/bulk', active: true }
        ]
      });
    } catch (error) {
      console.error('Show bulk invoice form error:', error);
      req.flash('error_msg', 'Error loading bulk invoice form');
      res.redirect('/finance/invoices');
    }
  },

  // POST /finance/invoices/bulk
  bulkGenerate: async (req, res) => {
    try {
      const feeId = parseInt(req.body.fee_structure_id, 10);
      const dueDate = String(req.body.due_date || '').trim();
      const department = String(req.body.department || '').trim() || null;
      const action = req.body.action === 'send' ? 'sent' : 'draft';
      if (!feeId || !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
        req.flash('error_msg', 'A fee structure and a valid due date are required');
        return res.redirect('/finance/invoices/bulk');
      }
      const [feeRows] = await db.query(
        'SELECT * FROM fee_structures WHERE id = ? AND is_active = 1',
        [feeId]
      );
      if (!feeRows.length) {
        req.flash('error_msg', 'Fee structure not found or inactive');
        return res.redirect('/finance/invoices/bulk');
      }
      const fee = feeRows[0];

      let students;
      if (department) {
        const [rows] = await db.query(`
          SELECT DISTINCT u.id
          FROM users u
          JOIN enrollments e ON e.student_id = u.id
          JOIN courses c ON e.course_id = c.id
          WHERE u.role_id = 2 AND u.is_active = 1 AND e.status = 'active' AND c.department = ?
        `, [department]);
        students = rows;
      } else {
        const [rows] = await db.query('SELECT id FROM users WHERE role_id = 2 AND is_active = 1');
        students = rows;
      }

      const year = new Date().getFullYear();
      const [cntRows] = await db.query(
        'SELECT COUNT(*) as cnt FROM invoices WHERE YEAR(issue_date) = ?',
        [year]
      );
      let seq = Number(cntRows[0].cnt) + 1;
      const items = [{ description: fee.name, amount: Number(fee.amount), quantity: 1 }];

      let created = 0;
      let skipped = 0;
      for (const s of students) {
        const [dup] = await db.query(`
          SELECT id FROM invoices
          WHERE student_id = ? AND fee_structure_id = ? AND YEAR(issue_date) = ? AND status IN ('draft', 'sent')
        `, [s.id, feeId, year]);
        if (dup.length) { skipped++; continue; }
        const invoiceNumber = `INV-${year}-${String(seq).padStart(4, '0')}`;
        seq++;
        const [result] = await db.query(`
          INSERT INTO invoices
            (invoice_number, student_id, fee_structure_id, subtotal, additional_charges,
             total_amount, items, status, issue_date, due_date, notes, created_by)
          VALUES (?, ?, ?, ?, 0, ?, ?, ?, CURDATE(), ?, ?, ?)
        `, [invoiceNumber, s.id, feeId, fee.amount, fee.amount, JSON.stringify(items),
            action, dueDate, 'Bulk generated', req.user.id]);
        if (action === 'sent') {
          await db.query(
            'INSERT INTO notifications (user_id, title, message, type, related_id, related_type) VALUES (?, ?, ?, ?, ?, ?)',
            [s.id, `Invoice ${invoiceNumber}`, `An invoice of KES ${Number(fee.amount).toLocaleString()} (${fee.name}) is due on ${dueDate}.`, 'info', result.insertId, 'invoice']
          ).catch(() => { });
        }
        created++;
      }
      req.flash(created > 0 ? 'success_msg' : 'error_msg',
        `Bulk generation: ${created} invoice(s) created${skipped ? `, ${skipped} skipped (already invoiced this year)` : ''}`);
      res.redirect('/finance/invoices');
    } catch (error) {
      console.error('Bulk invoice error:', error);
      req.flash('error_msg', 'Error generating invoices: ' + error.message);
      res.redirect('/finance/invoices/bulk');
    }
  }
};

module.exports = invoiceController;
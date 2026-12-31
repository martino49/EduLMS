const Payment = require('../../models/Payment');
const Student = require('../../models/Student');
const mpesaService = require('../../services/mpesaService');
const { Generators, Validators } = require('../../utils');

// Safaricom's callback body: { Body: { stkCallback: {...} } }
const parseStkCallback = (body) => {
  const stkCallback = body && body.Body && body.Body.stkCallback;
  if (!stkCallback) return null;
  return {
    checkoutRequestID: stkCallback.CheckoutRequestID,
    merchantRequestID: stkCallback.MerchantRequestID,
    resultCode: parseInt(stkCallback.ResultCode, 10),
    resultDesc: stkCallback.ResultDesc || ''
  };
};

const paymentController = {
  // Initiate an M-Pesa STK push for a student
  processMpesaPayment: async (req, res) => {
    try {
      const { studentId, amount, phoneNumber, phoneSource, description } = req.body;

      if (!studentId || !amount) {
        return res.status(400).json({ success: false, message: 'studentId and amount are required' });
      }

      const student = await Student.findByUserId(studentId) || await Student.findByUserId(req.user.id);
      if (!student) {
        return res.status(404).json({ success: false, message: 'Student not found' });
      }

      // Counter service: the payer's handset comes from the explicit number,
      // the student's own phone, or the parent/guardian phone on file
      let payerPhone = String(phoneNumber || '').trim();
      if (!payerPhone && phoneSource === 'student') payerPhone = String(student.phone || '').trim();
      if (!payerPhone && phoneSource === 'parent') payerPhone = String(student.parent_phone || '').trim();
      if (!payerPhone) {
        return res.status(400).json({
          success: false,
          message: phoneSource === 'parent'
            ? 'No parent/guardian phone on file for this student — type a number instead'
            : 'No phone number on file — provide a number or pick a source'
        });
      }
      if (!Validators.isValidPhone(payerPhone)) {
        return res.status(400).json({ success: false, message: 'Invalid phone number: ' + payerPhone });
      }

      // STK prompt display: the handset shows the account reference, so it
      // carries first+last name joined with the admission number (e.g.
      // "JohnStudent STU001"); long names fall back to surname + admission,
      // then to the admission number alone. The surname doubles as the
      // transaction description.
      const admissionNo = String(student.student_id || student.id);
      const fullName = String(student.name || '').trim().replace(/\s+/g, ' ');
      const nameParts = fullName ? fullName.split(' ') : [];
      const firstName = nameParts.length ? nameParts[0] : '';
      const surname = nameParts.length ? nameParts[nameParts.length - 1] : '';
      const joinedName = nameParts.length === 1 ? firstName : [firstName, surname].filter(Boolean).join('');
      let stkAccount = `${joinedName} ${admissionNo}`.trim();
      if (stkAccount.length > 20) stkAccount = `${surname} ${admissionNo}`.trim();
      if (stkAccount.length > 20) stkAccount = admissionNo;
      stkAccount = stkAccount.substring(0, 20);

      const mpesaResponse = await mpesaService.initiateSTKPush(
        payerPhone,
        amount,
        stkAccount,
        surname || description || 'EduLMS fee payment'
      );

      if (!mpesaResponse.success) {
        return res.status(400).json({
          success: false,
          message: 'Failed to initiate payment',
          error: mpesaResponse.error
        });
      }

      const paymentId = await Payment.create({
        student_id: studentId,
        amount,
        payment_method: 'mpesa',
        payer_phone: Validators.formatPhone(payerPhone) || payerPhone,
        checkout_request_id: mpesaResponse.checkoutRequestID,
        merchant_request_id: mpesaResponse.merchantRequestID,
        transaction_reference: mpesaResponse.checkoutRequestID,
        description: `${description || 'Fee payment'} - ${fullName || 'Student'} (${admissionNo})`,
        status: 'pending'
      });

      res.status(200).json({
        success: true,
        message: 'Payment initiated successfully',
        data: { paymentId, checkoutRequestID: mpesaResponse.checkoutRequestID }
      });
    } catch (error) {
      console.error('Payment processing error:', error);
      res.status(500).json({ success: false, message: 'Internal server error', error: error.message });
    }
  },

  // Public M-Pesa callback (no session). ACK fast; the service does the work.
  handleMpesaCallback: async (req, res) => {
    try {
      const callback = parseStkCallback(req.body);
      if (!callback) {
        console.error('Malformed M-Pesa callback:', JSON.stringify(req.body).slice(0, 300));
        return res.status(400).json({ success: false, message: 'Invalid callback payload' });
      }

      const payment = await Payment.findByCheckoutRequestId(callback.checkoutRequestID);

      // Idempotency: only the first callback for a pending payment is processed
      if (payment && payment.status !== 'pending') {
        return res.status(200).json({ success: true, message: 'Callback already processed' });
      }

      const result = await mpesaService.handleCallback(req.body);

      res.status(200).json({ success: true, processed: Boolean(result && result.success) });
    } catch (error) {
      console.error('Callback processing error:', error);
      // M-Pesa must still get a 200 or it keeps retrying
      res.status(200).json({ success: false, error: error.message });
    }
  },

  // Payment history (students see their own by default)
  getPaymentHistory: async (req, res) => {
    try {
      const page = parseInt(req.query.page, 10) || 1;
      const limit = parseInt(req.query.limit, 10) || 10;
      const filters = {};

      const isPrivileged = ['admin', 'finance_officer', 'instructor'].includes(req.user.role_name);
      if (req.query.studentId && isPrivileged) {
        filters.student_id = req.query.studentId;
      } else {
        filters.student_id = req.user.id;
      }
      if (req.query.status) filters.status = req.query.status;

      const { payments, total } = await Payment.findAll(filters, page, limit);

      res.status(200).json({
        success: true,
        data: { payments, totalPages: Math.max(1, Math.ceil(total / limit)), currentPage: page, total }
      });
    } catch (error) {
      console.error('Get payment history error:', error);
      res.status(500).json({ success: false, message: 'Internal server error', error: error.message });
    }
  },

  // Verify a payment against M-Pesa and mark it completed
  verifyPayment: async (req, res) => {
    try {
      const payment = await Payment.findById(req.params.paymentId);
      if (!payment) {
        return res.status(404).json({ success: false, message: 'Payment not found' });
      }

      if (payment.status === 'completed') {
        return res.status(200).json({ success: true, message: 'Payment already completed' });
      }

      const verification = await mpesaService.queryTransactionStatus(payment.checkout_request_id);

      if (!verification.success) {
        return res.status(400).json({ success: false, message: 'Payment verification failed', error: verification.error });
      }

      // The query call itself can succeed (ResponseCode 0) while the customer
      // never paid — ResultCode is what says whether money actually moved
      if (Number(verification.resultCode) !== 0) {
        return res.status(400).json({
          success: false,
          message: 'M-Pesa reports this request as not paid',
          resultCode: verification.resultCode,
          error: verification.resultDesc
        });
      }

      await Payment.updateStatus(payment.id, {
        status: 'completed',
        verified_by: String(req.user.id),
        verified_at: new Date()
      });

      res.status(200).json({ success: true, message: 'Payment verified successfully' });
    } catch (error) {
      console.error('Payment verification error:', error);
      res.status(500).json({ success: false, message: 'Internal server error', error: error.message });
    }
  },

  // Download a payment receipt PDF
  generateReceipt: async (req, res) => {
    try {
      const payment = await Payment.findById(req.params.paymentId);
      if (!payment) {
        return res.status(404).json({ success: false, message: 'Payment not found' });
      }

      const isOwner = payment.student_id === req.user.id;
      const isPrivileged = ['admin', 'finance_officer'].includes(req.user.role_name);
      if (!isOwner && !isPrivileged) {
        return res.status(403).json({ success: false, message: 'Access denied' });
      }

      const receiptBuffer = await Generators.generateReceiptPDF({
        receiptNumber: `RCP-${payment.id}`,
        reference: payment.transaction_reference || payment.mpesa_receipt,
        paidAt: payment.payment_date || payment.verified_at || payment.created_at,
        studentName: payment.student_name,
        studentId: String(payment.student_id),
        amount: payment.amount,
        paymentMethod: payment.payment_method,
        transactionId: payment.mpesa_receipt || payment.transaction_reference
      });

      res.set({
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="receipt-${payment.id}.pdf"`
      });
      res.send(receiptBuffer);
    } catch (error) {
      console.error('Receipt generation error:', error);
      res.status(500).json({ success: false, message: 'Internal server error', error: error.message });
    }
  },

  // Single payment by id
  getPaymentById: async (req, res) => {
    try {
      const payment = await Payment.findById(req.params.id);
      if (!payment) {
        return res.status(404).json({ success: false, message: 'Payment not found' });
      }

      const isOwner = payment.student_id === req.user.id;
      const isPrivileged = ['admin', 'finance_officer'].includes(req.user.role_name);
      if (!isOwner && !isPrivileged) {
        return res.status(403).json({ success: false, message: 'Access denied' });
      }

      res.status(200).json({ success: true, data: payment });
    } catch (error) {
      console.error('Get payment by ID error:', error);
      res.status(500).json({ success: false, message: 'Internal server error', error: error.message });
    }
  },

  // The signed-in student's own payments
  getMyPayments: async (req, res) => {
    try {
      const page = parseInt(req.query.page, 10) || 1;
      const limit = parseInt(req.query.limit, 10) || 10;
      const filters = { student_id: req.user.id };
      if (req.query.status) filters.status = req.query.status;

      const { payments, total } = await Payment.findAll(filters, page, limit);

      res.status(200).json({
        success: true,
        data: { payments, totalPages: Math.max(1, Math.ceil(total / limit)), currentPage: page, total }
      });
    } catch (error) {
      console.error('Get my payments error:', error);
      res.status(500).json({ success: false, message: 'Internal server error', error: error.message });
    }
  },

  // Payment statistics for dashboards
  getPaymentStats: async (req, res) => {
    try {
      const period = req.query.period || 'month';
      const now = new Date();
      let startDate;

      switch (period) {
        case 'day':
          startDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());
          break;
        case 'week':
          startDate = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
          break;
        case 'year':
          startDate = new Date(now.getFullYear(), 0, 1);
          break;
        default:
          startDate = new Date(now.getFullYear(), now.getMonth(), 1);
      }

      const [overview, dailyStats] = await Promise.all([
        Payment.getStats({ start_date: startDate, status: 'completed' }),
        Payment.findAll({ start_date: startDate, status: 'completed' }, 1, 100)
      ]);

      res.status(200).json({
        success: true,
        data: {
          overview: {
            totalAmount: Number(overview.total_amount || 0),
            totalPayments: Number(overview.total_count || 0),
            averagePayment: Number(overview.average_amount || 0)
          },
          dailyStats: dailyStats.payments || []
        }
      });
    } catch (error) {
      console.error('Get payment stats error:', error);
      res.status(500).json({ success: false, message: 'Internal server error', error: error.message });
    }
  }
};

module.exports = paymentController;
const express = require('express');
const router = express.Router();
const paymentController = require('../controllers/finance/paymentController');
const { isAuthenticated, hasAnyRole } = require('../middleware/auth');

// M-Pesa callback MUST stay public: Safaricom's servers POST here with no
// session. Mount it before the auth middleware so the callback is reachable.
router.post('/mpesa-callback', paymentController.handleMpesaCallback);

// Apply authentication middleware to the remaining routes
router.use(isAuthenticated);

// Payment processing routes (STK initiation is staff-only; no UI calls it yet,
// and the handler trusts the studentId in the body)
router.post('/process-mpesa',
  hasAnyRole(['admin', 'finance_officer']),
  paymentController.processMpesaPayment
);

// Payment history and management
router.get('/history', paymentController.getPaymentHistory);

router.get('/stats', 
  hasAnyRole(['admin', 'finance_officer']), 
  paymentController.getPaymentStats
);

router.get('/:paymentId/verify', 
  hasAnyRole(['admin', 'finance_officer']), 
  paymentController.verifyPayment
);

router.get('/:paymentId/receipt', paymentController.generateReceipt);

// Student-specific routes
router.get('/my-payments', 
  hasAnyRole(['student']), 
  paymentController.getMyPayments
);

// Get specific payment
router.get('/:id', paymentController.getPaymentById);



module.exports = router;

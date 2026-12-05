// scripts/smoke-test.js
// Module-contract guard: asserts every module loads and exports what the rest of
// the app calls for. No database needed. Run: node scripts/smoke-test.js
// Exits non-zero listing every failure (so it can fail, unlike a console.log).

const path = require('path');
const fs = require('fs');
const assert = require('assert');

const failures = [];
const checks = { passed: 0 };

function check(name, fn) {
  try {
    fn();
    checks.passed += 1;
  } catch (err) {
    failures.push(`${name}: ${err.message}`);
  }
}

function ok(cond, msg) {
  assert.ok(cond, msg);
}

function isType(value, type, msg) {
  assert.strictEqual(typeof value, type, msg);
}

// --- config/database ---
const db = require('../config/database');
check('config/database', () => {
  ok(db.pool, 'exports pool');
  isType(db.query, 'function', 'db.query must be a function (models call db.query)');
  isType(db.transaction, 'function', 'db.transaction must be a function');
  isType(db.queryWithTimeout, 'function', 'db.queryWithTimeout must be a function');
});

// --- utils barrel ---
const utils = require('../app/utils');
check('app/utils barrel', () => {
  for (const key of ['Generators', 'Validators', 'Helpers', 'Formatters']) {
    ok(utils[key], `utils.${key} missing (spread of a class yields {} -- export the class)`);
    ok(utils[key] && utils[key].constructor, `utils.${key} is not a class`);
  }
  // Names services destructure / call directly
  for (const name of ['generateFileName', 'formatFileSize', 'sanitizeSQL', 'sendResponse', 'handleError']) {
    isType(utils[name], 'function', `utils.${name} must be a function`);
  }
  const { Generators, Validators, Helpers, Formatters } = utils;
  for (const m of ['generateFileName', 'generateNotificationId', 'generateCourseCode', 'generateInvoiceNumber']) {
    isType(Generators[m], 'function', `Generators.${m} must be a function`);
  }
  for (const m of ['isValidPhone', 'isValidAmount', 'formatPhone']) {
    isType(Validators[m], 'function', `Validators.${m} must be a function`);
  }
  for (const m of ['formatFileSize', 'formatDate', 'formatDateTime', 'formatCurrency', 'formatName', 'calculateGPA', 'getAcademicYear', 'getSemesterFromDate', 'getGradeFromPercentage']) {
    isType(Helpers[m], 'function', `Helpers.${m} must be a function`);
  }
  for (const m of ['formatName', 'formatFileSize']) {
    isType(Formatters[m], 'function', `Formatters.${m} must be a function`);
  }
});

// --- models ---
const models = {
  Attendance: ['record', 'recordSession', 'getSession', 'getByCourse', 'getByStudent', 'getCourseSummary', 'getStudentSummary', 'getSessions', 'deleteSession'],
  Assignment: ['create', 'findById', 'findAll'],
  Course: ['findById', 'getMaterials', 'getAssignments', 'isStudentEnrolled', 'getStudents'],
  Enrollment: ['create', 'findById', 'findAll', 'getStatistics'],
  FinanceOfficer: ['getFinancialOverview', 'createFeeStructure', 'getFeeStructures', 'verifyPayment'],
  Instructor: ['getProfile', 'getCourses', 'gradeSubmission', 'updateCourse', 'updateAssignment'],
  Student: ['findByUserId', 'getEnrollments', 'getGrades', 'getFeeBalance'],
  Submission: ['create', 'findById', 'findAll'],
  User: ['create', 'findByEmail', 'findById', 'verifyPassword'],
  Payment: ['create', 'findById', 'findByCheckoutRequestId', 'findAll', 'updateStatus', 'getStats'],
  Grade: ['create', 'findById', 'findByStudentAndCourse', 'findByCourse', 'update'],
  FeeStructure: ['create', 'findById', 'findAll', 'update', 'delete'],
  AuditLog: ['create', 'findById', 'findAll', 'deleteMany'],
  SystemSetting: ['findOne', 'findAll', 'set', 'bulkSet']
};

for (const [name, methods] of Object.entries(models)) {
  check(`models/${name}`, () => {
    const Model = require(`../app/models/${name}`);
    ok(Model, 'module must export something');
    const holder = typeof Model === 'function' ? Model : Model.constructor || Model;
    // models export either a class (statics) or an instance
    for (const m of methods) {
      const found = (typeof Model === 'function' && Model[m]) || Model[m] || (holder && holder[m]);
      isType(found, 'function', `${name}.${m} must exist (controllers call it)`);
    }
  });
}

// --- services ---
const services = {
  emailService: ['sendWelcomeEmail', 'sendPasswordResetEmail', 'sendEmail', 'testConfiguration'],
  fileService: ['uploadFile', 'deleteFile', 'getFileInfo', 'streamFile', 'generateDownloadUrl', 'verifyDownloadToken'],
  idGeneratorService: ['generateRoleBasedID', 'generateUserId', 'generatePaymentId'],
  mpesaService: ['initiateSTKPush', 'handleCallback', 'queryTransactionStatus', 'updatePaymentStatus'],
  notificationService: ['createNotification', 'saveNotification', 'getUserNotifications', 'createGradeNotification', 'createPaymentNotification'],
  pdfService: ['generateTranscript', 'generateInvoice', 'generateFinancialReport', 'generateCertificate'],
  reportService: ['toCsv', 'toExcel'],
  smsService: ['sendSMS', 'sendPaymentReminder']
};
for (const [name, methods] of Object.entries(services)) {
  check(`services/${name}`, () => {
    const svc = require(`../app/services/${name}`);
    ok(svc, 'module must export');
    for (const m of methods) {
      isType(svc[m], 'function', `${name}.${m} must exist`);
    }
  });
}

// reportService: the CSV guard and the finance row builder must exist
check('services/reportService contract', () => {
  const reportService = require('../app/services/reportService');
  isType(reportService.csvCell, 'function', 'csvCell must be exported (CSV injection guard)');
  isType(reportService.ReportService.financialRows, 'function', 'ReportService.financialRows must exist');
  isType(reportService.safeFilename, 'function', 'safeFilename must exist');
});

// --- services are singletons: destructuring them yields undefined ---
check('no destructuring of service singletons', () => {
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true })
    .flatMap((e) => e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]);
  const bad = walk(path.join(__dirname, '..', 'app', 'controllers')).filter((f) => f.endsWith('.js'))
    .filter((f) => /const\s*{\s*\w+\s*}\s*=\s*require\(['"][^'"]*services\//.test(fs.readFileSync(f, 'utf8')));
  ok(bad.length === 0, `services export singletons; destructuring them yields undefined: ${bad.join(', ')}`);
});

// --- app loads (all routes + controllers + middleware) ---
check('app.js require', () => {
  const app = require('../app');
  ok(app, 'app must load without throwing');
});

// --- mounted controllers expose what routes call ---
const mounted = {
  'auth/authController': ['register', 'login', 'logout'],
  'auth/passwordController': ['forgotPassword', 'resetPassword'],
  'users/adminController': ['dashboard', 'listUsers', 'createUser', 'academicReports'],
  'users/financeController': ['dashboard', 'paymentRecords', 'showEditFee', 'processManualPayment'],
  'users/instructorController': ['dashboard', 'updateProfile', 'showGradeSubmission', 'gradeSubmission'],
  'users/studentController': ['dashboard', 'enrollInCourse', 'getGrades'],
  'academic/courseController': ['listCourses', 'enrollInCourse'],
  'academic/assignmentController': ['listAssignments', 'createAssignment'],
  'academic/enrollmentController': ['selfEnroll', 'enrollStudent'],
  'academic/gradeController': ['gradeSubmission', 'getStudentGradebook'],
  'academic/submissionController': ['submitAssignment', 'getAssignmentSubmissions'],
  'finance/paymentController': ['processMpesaPayment', 'handleMpesaCallback'],
  'system/notificationController': ['getNotifications', 'createNotification']
};
for (const [rel, methods] of Object.entries(mounted)) {
  check(`controllers/${rel}`, () => {
    const ctrl = require(`../app/controllers/${rel}`);
    for (const m of methods) {
      isType(ctrl[m], 'function', `${rel}.${m} must exist`);
    }
  });
}

// --- controllers no longer use req.user.role (must be role_name) ---
const controllerDir = path.join(__dirname, '..', 'app', 'controllers');
check('no req.user.role (should be role_name)', () => {
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true })
    .flatMap((e) => e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]);
  const bad = walk(controllerDir).filter((f) => f.endsWith('.js'))
    .filter((f) => /req\.user\.role\b/.test(fs.readFileSync(f, 'utf8')));
  ok(bad.length === 0, `uses req.user.role (always undefined): ${bad.join(', ')}`);
});

// --- summary ---
console.log(`smoke-test: ${checks.passed} passed, ${failures.length} failed`);
if (failures.length) {
  console.log('\nFAILURES:');
  failures.forEach((f) => console.log(` - ${f}`));
  process.exit(1);
}
console.log('ALL MODULE CONTRACTS OK');
process.exit(0);
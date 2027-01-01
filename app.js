require('dotenv').config();
const express = require('express');
const expressLayouts = require('express-ejs-layouts');
const session = require('express-session');
const flash = require('connect-flash');
const passport = require('passport');
const path = require('path');
const helmet = require('helmet');
const compression = require('compression');
const rateLimit = require('express-rate-limit');
const morgan = require('morgan');
const fs = require('fs');
const MySQLStore = require('express-mysql-session')(session);

const app = express();

// Set trust proxy for Vercel/proxies (required for express-rate-limit)
app.set('trust proxy', 1);

const isProduction = process.env.NODE_ENV === 'production';
const isDevelopment = process.env.NODE_ENV === 'development';

// Log environment status safely
console.log(`Application Mode: ${process.env.NODE_ENV || 'undefined'}`);
if (isProduction) {
  const essentialEnvs = ['DB_HOST', 'DB_NAME', 'DB_USER', 'DB_PASSWORD', 'SESSION_SECRET'];
  const missing = essentialEnvs.filter(env => !process.env[env] && !process.env.DATABASE_URL);
  if (missing.length > 0) {
    console.warn(` Missing essential production environment variables: ${missing.join(', ')}`);
  } else {
    console.log('All essential environment variables are present');
  }
}

// Import database configuration
const { pool, checkDatabaseHealth, gracefulShutdown } = require('./config/database');

// Session store configuration
const sessionStore = new MySQLStore({
  expiration: 86400000,
  createDatabaseTable: true,
  schema: {
    tableName: 'sessions',
    columnNames: {
      session_id: 'session_id',
      expires: 'expires',
      data: 'data'
    }
  }
}, pool);

// Security middleware
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'", "https://cdn.jsdelivr.net", "https://cdnjs.cloudflare.com", "https://fonts.googleapis.com", "https://cdn.datatables.net"],
      scriptSrc: ["'self'", "'unsafe-inline'", "https://cdn.jsdelivr.net", "https://cdnjs.cloudflare.com", "https://checkout.chapa.co", "https://code.jquery.com", "https://cdn.datatables.net"],
      scriptSrcAttr: ["'unsafe-inline'"],
      fontSrc: ["'self'", "https://cdnjs.cloudflare.com", "https://fonts.gstatic.com"],
      imgSrc: ["'self'", "data:", "https:", "blob:"],
      connectSrc: ["'self'", "https://api.chapa.co", "https://checkout.chapa.co", "https://cdn.jsdelivr.net", "https://cdnjs.cloudflare.com"],
      frameSrc: ["'self'", "https://checkout.chapa.co"]
    }
  },
  crossOriginEmbedderPolicy: false
}));


app.use(compression());

// Rate limiting
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 1000, // limit each IP to 1000 requests per windowMs
  message: 'Too many requests from this IP, please try again later.'
});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 10, // limit each IP to 10 auth SUBMISSIONS per windowMs
  // Browsing auth pages (GET) must not consume the brute-force quota —
  // only actual login/register/reset submissions are counted.
  skip: (req) => req.method === 'GET',
  handler: (req, res) => {
    // Friendly, branded cooldown page instead of a raw 429 text response
    res.status(429).send(
      '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">' +
      '<meta name="viewport" content="width=device-width, initial-scale=1.0">' +
      '<title>Just a moment — EduLMS</title></head>' +
      '<body style="margin:0;font-family:Inter,Segoe UI,Arial,sans-serif;background:#f6f9fc;color:#0f172a;' +
      'display:flex;align-items:center;justify-content:center;min-height:100vh;padding:24px;">' +
      '<div style="background:#fff;border:1px solid #e4ebf3;border-radius:16px;' +
      'box-shadow:0 20px 45px rgba(15,23,42,.10);max-width:460px;width:100%;padding:42px 38px;text-align:center;">' +
      '<img src="/img/logo.png" alt="EduLMS" style="height:44px;margin-bottom:24px;">' +
      '<svg width="52" height="52" viewBox="0 0 24 24" fill="none" stroke="#004289" stroke-width="1.6" ' +
      'stroke-linecap="round" stroke-linejoin="round" style="margin-bottom:16px;">' +
      '<circle cx="12" cy="12" r="9"></circle><path d="M12 7v5l3 2"></path></svg>' +
      '<h1 style="font-size:1.35rem;font-weight:800;color:#004289;margin:0 0 10px;">Whoa there — too many attempts</h1>' +
      '<p style="color:#475569;font-size:0.92rem;line-height:1.6;margin:0 0 26px;">' +
      'For your security, signing in is on a short cooldown after several attempts from this device. ' +
      'Please wait about <strong>15 minutes</strong>, then try again. Your account is fine.</p>' +
      '<a href="/auth/login" style="display:inline-block;background:#004289;color:#fff;text-decoration:none;' +
      'font-weight:600;font-size:0.9rem;padding:11px 22px;border-radius:10px;margin-right:8px;">Back to Sign In</a>' +
      '<a href="/help" style="display:inline-block;background:#fff;color:#004289;border:1.5px solid rgba(0,66,137,.3);' +
      'text-decoration:none;font-weight:600;font-size:0.9rem;padding:11px 22px;border-radius:10px;">Help Center</a>' +
      '</div></body></html>'
    );
  }
});

app.use(limiter);
app.use('/auth', authLimiter);

// Ensure logging directory exists (Disabled on Vercel)
const isVercel = process.env.VERCEL === '1' || !!process.env.VERCEL;
let accessLogStream, errorLogStream;

if (!isVercel) {
  try {
    const logDir = path.join(__dirname, 'storage/logs');
    if (!fs.existsSync(logDir)) {
      fs.mkdirSync(logDir, { recursive: true });
    }

    accessLogStream = fs.createWriteStream(
      path.join(__dirname, 'storage/logs/access.log'),
      { flags: 'a' }
    );

    errorLogStream = fs.createWriteStream(
      path.join(__dirname, 'storage/logs/error.log'),
      { flags: 'a' }
    );
  } catch (error) {
    console.warn('Logging setup failed (likely read-only filesystem):', error.message);
  }
}

// Logging setup
if (accessLogStream) {
  app.use(morgan('combined', { stream: accessLogStream }));
}

if (errorLogStream) {
  app.use(morgan('dev', {
    skip: (req, res) => res.statusCode < 400,
    stream: errorLogStream
  }));
}

if (process.env.NODE_ENV === 'development') {
  app.use(morgan('dev'));
}

// View engine setup
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use(expressLayouts);
app.set('layout', 'layouts/layout');

// Static files
app.use(express.static(path.join(__dirname, 'public'), {
  maxAge: process.env.NODE_ENV === 'production' ? '1d' : '0'
}));

// Uploads directory static serving
app.use('/uploads', express.static(path.join(__dirname, 'public/uploads')));

// Body parsing middleware
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// Single reverse-proxy hop (nginx) — makes req.ip the real client IP
app.set('trust proxy', 1);

// Maintenance-mode banner (portal layouts render res.locals.siteBanner; admin is exempt)
app.use(async (req, res, next) => {
  try {
    const { pool } = require('./config/database');
    const [rows] = await pool.execute(
      "SELECT setting_key, setting_value FROM system_settings WHERE setting_key IN ('maintenance_mode', 'maintenance_banner')"
    );
    const map = {};
    rows.forEach(r => { map[r.setting_key] = r.setting_value; });
    if (map.maintenance_mode === '1') {
      res.locals.siteBanner = map.maintenance_banner || 'The system is under maintenance — some features may be temporarily unavailable.';
    }
  } catch { /* non-fatal */ }
  next();
});

// Session configuration
const SESSION_FALLBACK_SECRET = 'edu-lms-session-secret-key-2024';
if (process.env.NODE_ENV === 'production' && !process.env.SESSION_SECRET) {
  if (process.env.VERCEL) {
    // Serverless: exiting here kills every invocation (FUNCTION_INVOCATION_FAILED).
    // Warn loudly and fall back — set SESSION_SECRET in the Vercel project env.
    console.warn('WARNING: SESSION_SECRET is not set — using the repo fallback. Set it in Vercel project environment variables!');
  } else {
    console.error('SESSION_SECRET must be set in production (cookies are signed with it).');
    process.exit(1);
  }
}

app.use(session({
  key: 'session_cookie_name',
  secret: process.env.SESSION_SECRET || SESSION_FALLBACK_SECRET,
  store: sessionStore,
  resave: false,
  saveUninitialized: false,
  cookie: {
    secure: process.env.NODE_ENV === 'production',
    maxAge: 24 * 60 * 60 * 1000, // 24 hours
    httpOnly: true,
    sameSite: 'lax'
  }
}));

// Passport configuration
require('./config/passport')(passport);
app.use(passport.initialize());
app.use(passport.session());

// Flash messages
app.use(flash());

// Global variables and layout selection middleware
const localsMiddleware = require('./app/middleware/locals');
app.use(localsMiddleware);

// Central audit logger (state-changing requests → module + IP + user agent)
app.use(require('./app/middleware/audit'));

// Database health check endpoint (optional)
app.get('/health', async (req, res) => {
  try {
    const health = await checkDatabaseHealth();
    res.json({
      status: 'OK',
      database: health.healthy ? 'Connected' : 'Disconnected',
      timestamp: new Date().toISOString(),
      environment: process.env.NODE_ENV || 'development'
    });
  } catch (error) {
    res.status(503).json({
      status: 'Service Unavailable',
      database: 'Disconnected',
      error: error.message,
      timestamp: new Date().toISOString()
    });
  }
});

// Database connection test
const testDatabaseConnection = async () => {
  try {
    const connection = await pool.getConnection();
    console.log(' Connected to database as id ' + connection.threadId);
    connection.release();

    // Perform initial health check
    const health = await checkDatabaseHealth();
    console.log('Database health:', health.healthy ? 'Healthy' : 'Unhealthy');

  } catch (err) {
    console.error('Database connection failed: ' + err.message);
    if (!isProduction) {
      process.exit(1);
    } else {
      console.error('Continuing in production mode despite DB failure. Requests will fail until DB is available.');
    }
  }
};

// Import middleware with strict imports.
// These modules must export the named hooks below; if they ever stop doing so,
// the app must fail at boot instead of silently letting every request through
// (the previous permissive fallbacks effectively disabled the app-level guards).
const { isAuthenticated: ensureAuthenticated } = require('./app/middleware/auth');
const { requireRole } = require('./app/middleware/roleCheck');
const { errorHandler, notFoundHandler } = require('./app/middleware/errorHandler');

// Safe route loader function
const safeRequireRoute = (routePath, routeName) => {
  try {
    const route = require(routePath);
    if (typeof route !== 'function' && typeof route !== 'object') {
      throw new Error(`Route ${routeName} did not export a valid router`);
    }
    // console.log(`${routeName} routes loaded`);
    return route;
  } catch (error) {
    console.error(`${routeName} routes failed:`, error.message);

    // Create a fallback router for missing routes
    const fallbackRouter = express.Router();
    fallbackRouter.get('*', (req, res) => {
      res.status(501).render('error/501', {
        title: 'Route Not Implemented',
        message: `The ${routeName} routes are not yet implemented.`
      });
    });
    fallbackRouter.post('*', (req, res) => {
      res.status(501).json({
        error: 'Route not implemented',
        message: `The ${routeName} API routes are not yet implemented.`
      });
    });

    return fallbackRouter;
  }
};

// Public routes
app.use('/', require('./app/routes/index'));
app.use('/auth', require('./app/routes/auth'));

// Protected routes with role-based access
app.use('/admin', ensureAuthenticated, requireRole(['admin']), require('./app/routes/admin'));
app.use('/student', ensureAuthenticated, requireRole(['student']), require('./app/routes/student'));
app.use('/instructor', ensureAuthenticated, requireRole(['instructor']), require('./app/routes/instructor'));
app.use('/finance', ensureAuthenticated, requireRole(['admin', 'finance_officer']), require('./app/routes/finance'));

// Academic routes
app.use('/courses', require('./app/routes/courses'));
app.use('/assignments', ensureAuthenticated, require('./app/routes/assignments'));
app.use('/submissions', ensureAuthenticated, require('./app/routes/submissions'));
app.use('/grades', ensureAuthenticated, require('./app/routes/grades'));
app.use('/enrollments', ensureAuthenticated, require('./app/routes/enrollments'));

// Finance routes
app.use('/payments', require('./app/routes/payments'));

// System routes
app.use('/notifications', ensureAuthenticated, require('./app/routes/notifications'));
app.use('/system', ensureAuthenticated, requireRole(['admin']), require('./app/routes/system'));

// 404 handler for unmatched routes
app.use(notFoundHandler);

// Error handling middleware (must be registered last)
app.use(errorHandler);

// Graceful shutdown + crash handlers — LOCAL SERVER ONLY.
// On serverless (Vercel) the platform manages the lifecycle: a SIGTERM or
// stray rejection here would process.exit() and kill live invocations
// (500 FUNCTION_INVOCATION_FAILED), so nothing is registered when the
// module is loaded as a function (require.main !== module).
if (require.main === module) {
  process.on('SIGINT', () => {
    console.log('\nReceived SIGINT. Shutting down gracefully...');
    gracefulShutdown();
  });

  process.on('SIGTERM', () => {
    console.log('\nReceived SIGTERM. Shutting down gracefully...');
    gracefulShutdown();
  });

  // Unhandled promise rejection handler
  process.on('unhandledRejection', (err) => {
    console.log('Unhandled Promise Rejection:', err);
    gracefulShutdown();
  });

  // Uncaught exception handler
  process.on('uncaughtException', (err) => {
    console.log('Uncaught Exception:', err);
    gracefulShutdown();
  });
}

const PORT = process.env.PORT || 3000;

const startServer = async (port) => {
  try {
    // Test database connection before starting server
    await testDatabaseConnection();

    const server = app.listen(port, () => {
      //       console.log(`
      //EduLMS Server Started Successfully!
      // ----------------------------------------
      //Environment: ${process.env.NODE_ENV || 'development'}
      //Application: ${process.env.SITE_NAME || 'EduLMS'}
      //URL: http://localhost:${port}
      //Version: ${process.env.APP_VERSION || '1.0.0'}
      // ⏰ Started: ${new Date().toLocaleString()}
      //Database: Connected
      // ----------------------------------------
      //       `);
      console.log(` Application: ${process.env.SITE_NAME || 'EduLMS'}
 URL: http://localhost:${port}`)
    });

    server.on('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        console.log(` Port ${port} is busy, trying port ${port + 1}...`);
        startServer(port + 1);
      } else {
        console.error('Server error:', err);
        gracefulShutdown();
      }
    });

    return server;
  } catch (error) {
    console.error('Failed to start server:', error);
    process.exit(1);
  }
};

// Launch-day guard: warn loudly (never crash) when the schema is missing or
// the database is unreachable, so a fresh/misconfigured deployment shows a
// clear diagnostic in the logs instead of mysterious 500s.
(async () => {
  try {
    const { pool } = require('./config/database');
    const [rows] = await pool.query("SHOW TABLES LIKE 'users'");
    if (!rows.length) {
      console.warn('WARNING: database schema missing — run "npm run migrate" against this database.');
    }
  } catch (e) {
    console.warn('WARNING: database not reachable at startup:', e.message);
  }
})();

// Start the server only if run directly (local development)
if (require.main === module) {
  startServer(PORT);
}

module.exports = app; 
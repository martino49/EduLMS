#!/usr/bin/env node
// Production readiness preflight — validates every env var the app needs and
// the database schema state, so launch day is paste-and-deploy, not a
// debugger session.
//
// Usage:
//   node scripts/check-env.js               (loads .env, then process.env)
//   node scripts/check-env.js --production  (loads .env.production instead)
//
// On Vercel there is no .env: run it locally against the same values you
// paste into Project → Settings → Environment Variables, or check the
// function logs after deploying.
// Exit code: 1 if any REQUIRED item fails, else 0 (warnings allowed).

const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const useProduction = args.includes('--production');
const envFile = path.join(__dirname, '..', useProduction ? '.env.production' : '.env');
if (fs.existsSync(envFile)) {
  require('dotenv').config({ path: envFile });
  console.log(`Loaded ${path.basename(envFile)}`);
} else {
  console.log('No .env file found — checking process.env only (Vercel-style)');
}

const isProd = (process.env.NODE_ENV || 'development') === 'production';
const results = { pass: [], warn: [], fail: [] };
const ok = (m) => results.pass.push(m);
const warn = (m) => results.warn.push(m);
const bad = (m) => results.fail.push(m);
const env = (k) => (process.env[k] || '').trim();

// Template placeholders like <your-domain> are NOT configured values
const isPlaceholder = (v) => {
  const s = String(v || '').trim();
  return /^<.*>$/.test(s) || /your-domain|your_app|your_mpesa|your_shortcode|your_passkey|your_session|your_file_download|your_email|your_smtp|<live-|<db-|<gmail-|<support-|your-email/i.test(s);
};
const check = (label, value, { required = false, placeholderLevel = 'fail' } = {}) => {
  if (!value) {
    if (required) bad(`${label} is missing`); else warn(`${label} not set`);
    return false;
  }
  if (isPlaceholder(value)) {
    const msg = `${label} is still a placeholder (${value})`;
    if (placeholderLevel === 'fail') bad(msg); else warn(msg);
    return false;
  }
  return true;
};

// ---------- Core ----------
console.log('\n--- Core ---');
if (isProd) ok(`NODE_ENV=${process.env.NODE_ENV}`);
else warn(`NODE_ENV=${process.env.NODE_ENV || 'development'} — set NODE_ENV=production for launch`);

const appUrl = env('APP_URL');
if (check('APP_URL', appUrl, { required: true }) && appUrl) {
  if (isProd && !appUrl.startsWith('https://')) warn(`APP_URL=${appUrl} — production should use https://`);
  else ok(`APP_URL=${appUrl}`);
}

const secret = env('SESSION_SECRET');
const FALLBACK = 'edu-lms-session-secret-key-2024';
if (!secret) {
  if (isProd) bad('SESSION_SECRET is missing — sessions would be signed with the repo fallback (generate: node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'hex\'))")');
  else warn('SESSION_SECRET not set (dev fallback in use)');
} else if (isPlaceholder(secret)) bad('SESSION_SECRET is still a placeholder');
else if (secret === FALLBACK) bad('SESSION_SECRET equals the repo fallback — generate a real one');
else if (secret.length < 32) warn('SESSION_SECRET shorter than 32 chars — generate a longer one');
else ok('SESSION_SECRET set (' + secret.length + ' chars)');

if (check('SITE_NAME', env('SITE_NAME'), { placeholderLevel: 'warn' })) ok(`SITE_NAME=${env('SITE_NAME')}`);

// ---------- Database ----------
console.log('\n--- Database ---');
const dbHost = env('DB_HOST') || 'localhost';
const dbPort = env('DB_PORT') || '3306';
const dbName = env('DB_NAME');
const dbUser = env('DB_USER');
const hasDbUrl = !!env('DATABASE_URL');
const dbUrlPlaceholder = hasDbUrl && isPlaceholder(env('DATABASE_URL'));
if (!hasDbUrl && !dbName) bad('DB_NAME (or DATABASE_URL) is required');
if (hasDbUrl && !dbUrlPlaceholder) ok('DATABASE_URL set');
if (dbName && isPlaceholder(dbName)) bad(`DB_NAME is still a placeholder (${dbName})`);
if (dbUser && isPlaceholder(dbUser)) bad(`DB_USER is still a placeholder (${dbUser})`);
if (!hasDbUrl && !dbUser) warn('DB_USER not set (defaults to root — use a dedicated user in production)');
if (dbHost !== 'localhost' && isPlaceholder(dbHost)) bad(`DB_HOST is still a placeholder (${dbHost})`);

(async () => {
  if (hasDbUrl || (dbName && dbUser)) {
    try {
      const mysql = require('mysql2/promise');
      const conn = await mysql.createConnection(hasDbUrl
        ? env('DATABASE_URL')
        : { host: dbHost, port: parseInt(dbPort, 10), user: dbUser, password: env('DB_PASSWORD'), database: dbName, connectTimeout: 8000 });
      ok(`DB reachable: ${hasDbUrl ? 'DATABASE_URL' : `${dbUser}@${dbHost}:${dbPort}/${dbName}`}`);
      const [rows] = await conn.query("SHOW TABLES LIKE 'users'");
      if (!rows.length) {
        bad(`Schema missing on ${dbName || 'target database'} — run: npm run migrate`);
      } else {
        const [counts] = await conn.query(
          "SELECT (SELECT COUNT(*) FROM users) AS u, (SELECT COUNT(*) FROM payments) AS p, (SELECT COUNT(*) FROM audit_logs) AS a"
        );
        ok(`Schema present (users=${counts[0].u}, payments=${counts[0].p}, audit_logs=${counts[0].a})`);
        if (Number(counts[0].u) === 0) warn('users table empty — run npm run seed for demo data, or create real accounts');
      }
      if (!isProd && dbName === 'edulms' && dbHost === 'localhost') {
        warn('Pointing at the LOCAL dev database — production needs a hosted MySQL');
      }
      await conn.end();
    } catch (e) {
      bad(`DB connection failed: ${e.message}`);
    }
  } else {
    bad('No database configuration found (DB_NAME/DB_USER or DATABASE_URL)');
  }

  // ---------- Email ----------
  console.log('\n--- Email (resets, verification, welcomes) ---');
  const emailUser = env('EMAIL_USER');
  const emailPass = env('EMAIL_PASSWORD');
  const emailPlaceholder = isPlaceholder(emailUser) || isPlaceholder(emailPass) || /your_email_password/i.test(emailPass);
  if (emailUser && emailPass && !emailPlaceholder) {
    ok(`EMAIL_USER=${emailUser} (service: ${env('EMAIL_SERVICE') || (env('EMAIL_HOST') ? env('EMAIL_HOST') + ':' + (env('EMAIL_PORT') || 587) : 'gmail default')})`);
  } else if (emailUser && emailPass && emailPlaceholder) {
    bad('Email credentials are still placeholders — set the real sending account');
  } else if (env('EMAIL_HOST')) {
    warn('EMAIL_HOST set but EMAIL_USER/EMAIL_PASSWORD missing — transporter stays disabled');
  } else {
    warn('Email NOT configured — password reset / verification / welcome links will only be logged to the server console');
  }

  // ---------- M-Pesa ----------
  console.log('\n--- M-Pesa Daraja ---');
  const mpesaKeys = ['MPESA_CONSUMER_KEY', 'MPESA_CONSUMER_SECRET', 'MPESA_BUSINESS_SHORTCODE', 'MPESA_PASSKEY', 'MPESA_CALLBACK_URL'];
  const missingMpesa = mpesaKeys.filter((k) => !env(k));
  const placeholderMpesa = mpesaKeys.filter((k) => env(k) && isPlaceholder(env(k)));
  if (missingMpesa.length) {
    warn(`M-Pesa not configured (${missingMpesa.join(', ')}) — STK payments will not work`);
  } else if (placeholderMpesa.length) {
    const msg = `M-Pesa credentials are still placeholders (${placeholderMpesa.join(', ')}) — STK payments will not work`;
    if (isProd) bad(msg); else warn(msg);
  } else {
    ok('M-Pesa credentials present');
    const mEnv = env('MPESA_ENVIRONMENT');
    if (isProd && mEnv !== 'production') bad(`MPESA_ENVIRONMENT=${mEnv || 'unset'} — production needs 'production' + LIVE Daraja creds`);
    else if (mEnv !== 'production') warn(`MPESA_ENVIRONMENT=${mEnv || 'sandbox'} — fine for testing, not for charging real money`);
    const cb = env('MPESA_CALLBACK_URL');
    if (isProd && /trycloudflare|serveousercontent|localhost|example\.org/i.test(cb)) bad(`MPESA_CALLBACK_URL=${cb} looks temporary/local — Daraja needs your permanent public URL`);
    else if (!cb.startsWith('https://')) warn('MPESA_CALLBACK_URL should be https://');
    else ok(`MPESA_CALLBACK_URL=${cb}`);
  }

  // ---------- File security ----------
  console.log('\n--- Misc ---');
  if (check('FILE_DOWNLOAD_SECRET', env('FILE_DOWNLOAD_SECRET'), { placeholderLevel: 'warn' })) ok('FILE_DOWNLOAD_SECRET set');
  if (check('SUPPORT_EMAIL', env('SUPPORT_EMAIL'), { placeholderLevel: 'warn' })) ok(`SUPPORT_EMAIL=${env('SUPPORT_EMAIL')}`);

  // ---------- Summary ----------
  console.log('\n================ SUMMARY ================');
  results.pass.forEach((m) => console.log('  PASS  ' + m));
  results.warn.forEach((m) => console.log('  WARN  ' + m));
  results.fail.forEach((m) => console.log('  FAIL  ' + m));
  console.log(`\n${results.pass.length} pass, ${results.warn.length} warn, ${results.fail.length} fail`);
  if (results.fail.length) {
    console.log('NOT READY — fix the FAIL items before launch.');
    process.exit(1);
  }
  console.log(isProd ? 'READY FOR PRODUCTION (warnings reviewed?)' : 'READY FOR DEV/TEST (production items above still warn)');
  process.exit(0);
})();
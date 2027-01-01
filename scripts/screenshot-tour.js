// Screenshot tour for the README.
//
// Boots the app locally (development DB with the seeded demo data), signs in
// as the seeded admin, and captures the public pages + key admin portal
// screens into docs/screenshots/. Uses playwright-core with the system
// Microsoft Edge (channel: 'msedge') so no browser download is needed.
//
// Usage:  npm run screenshots
// Env:    SCREENSHOT_BASE  — shoot an already-running instance instead of
//                            booting a local one (e.g. a staging URL)
//         ADMIN_EMAIL / ADMIN_PASSWORD — override the seeded admin account
const fs = require('fs');
const path = require('path');

process.env.NODE_ENV = process.env.NODE_ENV || 'development';

const OUT_DIR = path.join(__dirname, '..', 'docs', 'screenshots');
const EMAIL = process.env.ADMIN_EMAIL || 'admin@edulms.com';
const PASSWORD = process.env.ADMIN_PASSWORD || 'password123';
const VIEWPORT = { width: 1440, height: 900 };

const PAGES = [
    { file: '01-landing.png', url: '/', auth: false },
    { file: '02-login.png', url: '/auth/login', auth: false },
    { file: '03-admin-dashboard.png', url: '/admin/dashboard', auth: true },
    { file: '04-admin-users.png', url: '/admin/users', auth: true },
    { file: '05-admin-courses.png', url: '/admin/courses', auth: true },
    { file: '06-admin-enrollments.png', url: '/admin/enrollments', auth: true },
    { file: '07-admin-finance.png', url: '/admin/finance/overview', auth: true },
    { file: '08-admin-grades.png', url: '/admin/academic/grades-overview', auth: true },
    { file: '09-admin-health.png', url: '/admin/system/system-health', auth: true }
];

(async () => {
    const { chromium } = require('playwright-core');

    // Boot our own server unless an external base URL was provided
    let server;
    let base = process.env.SCREENSHOT_BASE || '';
    if (!base) {
        const app = require('../app.js');
        server = app.listen(0);
        await new Promise(r => server.once('listening', r));
        base = 'http://127.0.0.1:' + server.address().port;
    }
    console.log('Shooting against:', base);

    if (!fs.existsSync(OUT_DIR)) fs.mkdirSync(OUT_DIR, { recursive: true });

    let browser;
    try {
        browser = await chromium.launch({ channel: 'msedge', headless: true });
    } catch (e) {
        console.error('Could not launch Microsoft Edge via playwright-core:', e.message);
        console.error('Install Edge or Chromium, or set SCREENSHOT_BASE to an existing server.');
        process.exit(1);
    }

    const context = await browser.newContext({ viewport: VIEWPORT });
    const page = await context.newPage();

    // Public pages first (no session yet)
    for (const p of PAGES.filter(x => !x.auth)) {
        await page.goto(base + p.url, { waitUntil: 'networkidle', timeout: 30000 })
            .catch(() => page.goto(base + p.url, { waitUntil: 'load', timeout: 30000 }));
        await page.waitForTimeout(800);
        await page.screenshot({ path: path.join(OUT_DIR, p.file) });
        console.log('captured', p.file);
    }

    // Sign in as admin (the session cookie then covers all admin pages)
    await page.goto(base + '/auth/login', { waitUntil: 'networkidle' });
    await page.fill('#email', EMAIL);
    await page.fill('#password', PASSWORD);
    await Promise.all([
        page.waitForURL(u => /dashboard/.test(u.toString()), { timeout: 20000 }),
        page.click('button[type="submit"]')
    ]);
    console.log('signed in as', EMAIL);

    for (const p of PAGES.filter(x => x.auth)) {
        try {
            await page.goto(base + p.url, { waitUntil: 'networkidle', timeout: 30000 });
        } catch {
            await page.goto(base + p.url, { waitUntil: 'load', timeout: 30000 }).catch(() => { });
        }
        await page.waitForTimeout(1000); // let charts/animations settle
        await page.screenshot({ path: path.join(OUT_DIR, p.file) });
        console.log('captured', p.file);
    }

    await browser.close();
    if (server) server.close();

    // Report sizes so oversized files can be optimized before committing
    let total = 0;
    for (const f of fs.readdirSync(OUT_DIR)) {
        const size = fs.statSync(path.join(OUT_DIR, f)).size;
        total += size;
        console.log(`  ${f}: ${(size / 1024).toFixed(0)} KB`);
    }
    console.log(`Total: ${(total / 1024 / 1024).toFixed(2)} MB`);
    process.exit(0);
})().catch(e => { console.error('SCREENSHOT TOUR FAILED:', e); process.exit(1); });
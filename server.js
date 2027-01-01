// Vercel serverless entry with boot diagnostics.
// If the app module fails to load, report the exact error on the site
// instead of an opaque FUNCTION_INVOCATION_FAILED, so deployment crashes
// are visible without dashboard log access.
try {
    const app = require('./app');

    // Serverless runs without app.js's crash handlers (they are guarded by
    // require.main). Keep the process alive on stray async errors instead of
    // letting Node 15+ default behavior kill mid-request invocations.
    process.on('unhandledRejection', (err) => {
        console.error('Unhandled rejection:', err);
    });
    process.on('uncaughtException', (err) => {
        console.error('Uncaught exception:', err);
    });

    module.exports = app;
} catch (err) {
    console.error('BOOT FAILURE:', err);
    // Plain Node response APIs only: on Vercel a raw exported handler receives
    // a standard ServerResponse, which has no Express helpers (res.status etc.).
    module.exports = (req, res) => {
        try {
            const body = JSON.stringify({
                bootError: err.message,
                code: err.code || null,
                stack: String(err.stack || '').split('\n').slice(0, 10)
            });
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(body);
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'text/plain' });
            res.end('Boot failure: ' + err.message);
        }
    };
}
// Renders EduLMS email templates to HTML files for preview (no email is sent).
// Usage: node scripts/preview-emails.js
const path = require('path');
require('dotenv').config();

const emailService = require('../app/services/emailService');

const outDir = path.join(__dirname, '..', '.email-previews');
const fs = require('fs');
if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

const samples = [
    {
        file: 'welcome.html',
        template: 'welcome',
        subject: `Welcome to ${process.env.SITE_NAME || 'EduLMS'}`,
        data: { name: 'Jane Mwangi', email: 'jane.mwangi@example.com', code: '482913' }
    },
    {
        file: 'password-reset.html',
        template: 'password-reset',
        subject: 'Password Reset Code',
        data: { name: 'Jane Mwangi', code: '730456' }
    }
];

// CID logo reference doesn't render in a browser; swap it for the real file
const logoFile = path.join(__dirname, '..', 'public', 'img', 'logo-email.png');
const logoDataUri = fs.existsSync(logoFile)
    ? `data:image/png;base64,${fs.readFileSync(logoFile).toString('base64')}`
    : '';

for (const s of samples) {
    const html = emailService.renderTemplate(s.template, s.data)
        .replaceAll('cid:edulms-logo', logoDataUri);
    const file = path.join(outDir, s.file);
    fs.writeFileSync(file, html);
    console.log(`Wrote ${file}  (subject: "${s.subject}")`);
}

console.log('\nOpen the files in a browser to preview:');
console.log(path.join(outDir, 'welcome.html'));
console.log(path.join(outDir, 'password-reset.html'));
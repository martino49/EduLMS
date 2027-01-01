const nodemailer = require('nodemailer');
const fs = require('fs');
const path = require('path');

// HTML-escape interpolated email data (names, links, messages)
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Small email-optimized logo, embedded as a CID attachment so it displays
// even where clients block remote images (and without needing APP_URL
// reachability — localhost URLs are meaningless to recipients)
const LOGO_PATH = path.join(__dirname, '../../public/img/logo-email.png');

class EmailService {
    constructor() {
        this.transporter = null;
        this.logoEmbedded = fs.existsSync(LOGO_PATH);
        this.initializeTransporter();
    }

    /**
     * Initialize email transporter
     */
    initializeTransporter() {
        try {
            if (!process.env.EMAIL_USER || !process.env.EMAIL_PASSWORD) {
                console.warn('Email credentials missing. Email service will be disabled.');
                return;
            }

            const transportConfig = process.env.EMAIL_HOST
                ? {
                    host: process.env.EMAIL_HOST,
                    port: parseInt(process.env.EMAIL_PORT, 10) || 587,
                    secure: process.env.EMAIL_SECURE === 'true'
                }
                : { service: process.env.EMAIL_SERVICE || 'gmail' };
            this.transporter = nodemailer.createTransport({
                ...transportConfig,
                auth: {
                    user: process.env.EMAIL_USER,
                    pass: process.env.EMAIL_PASSWORD
                }
            });

            // Verify connection
            this.transporter.verify((error, success) => {
                if (error) {
                    console.error('Email transporter verification failed:', error);
                } else {
                    console.log('Email transporter is ready');
                }
            });
        } catch (error) {
            console.error('Email service initialization failed:', error.message);
        }
    }

    /**
     * Professional email templates — table-based layout with inline styles
     * (email-client safe), EduLMS brand palette (navy #004289, green #35A321),
     * logo + text header, hidden preheader, dynamic footer. All interpolated
     * data is HTML-escaped.
     */
    renderTemplate(templateName, data) {
        const siteName = process.env.SITE_NAME || 'EduLMS';
        const appUrl = process.env.APP_URL || 'http://localhost:3000';
        const supportEmail = process.env.SUPPORT_EMAIL || '';
        const year = new Date().getFullYear();
        const FONT = 'Arial, Helvetica, sans-serif';
        // Header branding: the embedded white wordmark (logo-email.png, rasterized
        // from logo-dark.svg) reads on the navy band — the navy logo.png would
        // vanish on it. Plain white text is the fallback if the image is missing.
        const logoImg = this.logoEmbedded
            ? `<img src="cid:edulms-logo" alt="${esc(siteName)}" height="30" style="height:30px;border:0;display:block;">`
            : `<span style="color:#ffffff;font-size:20px;font-weight:bold;font-family:${FONT};">${esc(siteName)}</span>`;
        const name = esc(String(data.name || '').trim()) || 'there';

        const templates = {
            welcome: {
                title: `Welcome to ${siteName}`,
                preheader: `Your ${siteName} account is ready — your 6-digit verification code is inside.`,
                heading: `Welcome to ${siteName}!`,
                body: `<p style="margin:0 0 16px;font-size:15px;line-height:24px;mso-line-height-rule:exactly;color:#334155;">Hi <strong style="color:#0f172a;">${name}</strong>,</p>
<p style="margin:0 0 20px;font-size:15px;line-height:24px;mso-line-height-rule:exactly;color:#334155;">Your ${esc(siteName)} account has been created. You can sign in right away — verifying your email address is optional.</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;">
<tr><td style="padding:16px 20px;font-family:${FONT};font-size:14px;line-height:24px;mso-line-height-rule:exactly;color:#334155;">
<strong style="color:#0f172a;">Email:</strong> ${esc(data.email)}
</td></tr>
</table>`,
                code: data.code ? String(data.code) : null,
                codeLabel: 'YOUR VERIFICATION CODE',
                note: data.code
                    ? 'This code expires in 24 hours. Enter it on the "Verify Your Email" page in the app.'
                    : 'You can log in now and start exploring the platform.'
            },
            'password-reset': {
                title: 'Password Reset Code',
                preheader: `Your ${siteName} code expires in 15 minutes.`,
                heading: 'Your Password Reset Code',
                body: `<p style="margin:0 0 16px;font-size:15px;line-height:24px;mso-line-height-rule:exactly;color:#334155;">Hi <strong style="color:#0f172a;">${name}</strong>,</p>
<p style="margin:0 0 20px;font-size:15px;line-height:24px;mso-line-height-rule:exactly;color:#334155;">Use the code below to set a new password for your ${esc(siteName)} account:</p>`,
                code: data.code ? String(data.code) : null,
                codeLabel: 'YOUR RESET CODE',
                note: "Enter this code together with your email address on the reset page. It expires in 15 minutes — if you didn't request this, you can safely ignore this email."
            }
        };

        const t = templates[templateName] || {
            title: `Notification from ${siteName}`,
            preheader: `A notification from your ${siteName} account.`,
            heading: 'Notification',
            body: `<p style="margin:0;font-size:15px;line-height:24px;mso-line-height-rule:exactly;color:#334155;">${esc(data.message || `This is a notification from your ${siteName} account.`)}</p>`,
            code: null,
            note: ''
        };

        // Prominent 6-digit code box (replaces the old link buttons — codes
        // survive link-mangling clients; monospace, no letter-spacing for
        // Outlook compatibility)
        const codeHtml = t.code ? `
<p style="margin:4px 0 8px;font-size:12px;font-weight:bold;color:#64748b;text-align:center;font-family:${FONT};">${esc(t.codeLabel || 'Your code')}</p>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="margin:0 0 22px;">
<tr><td align="center" style="background-color:#f1f5f9;border:1px solid #e2e8f0;border-radius:8px;padding:14px 30px;">
<span style="font-family:'Courier New',Courier,monospace;font-size:30px;font-weight:bold;color:#004289;">${esc(t.code)}</span>
</td></tr>
</table>` : '';
        const noteHtml = t.note ? `<p style="margin:0;font-size:13px;line-height:20px;mso-line-height-rule:exactly;color:#64748b;">${esc(t.note)}</p>` : '';
        const supportHtml = supportEmail ? ` &middot; <a href="mailto:${esc(supportEmail)}" style="color:#004289;text-decoration:none;">${esc(supportEmail)}</a>` : '';

        return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="X-UA-Compatible" content="IE=edge">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${esc(t.title)}</title>
</head>
<body style="margin:0;padding:0;background-color:#eef2f7;color-scheme:light;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;">
<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;">${esc(t.preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#eef2f7;padding:28px 12px;">
<tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" align="center" style="width:100%;max-width:600px;background-color:#ffffff;border:1px solid #e2e8f0;border-radius:12px;">
<tr>
<td style="background-color:#004289;padding:24px 32px;border-radius:12px 12px 0 0;">
${logoImg}
</td>
</tr>
<tr><td style="height:4px;line-height:4px;font-size:0;background-color:#35A321;">&nbsp;</td></tr>
<tr>
<td style="padding:32px;">
<h1 style="margin:0 0 18px;font-family:${FONT};font-size:22px;line-height:28px;mso-line-height-rule:exactly;color:#0f172a;">${esc(t.heading)}</h1>
${t.body}
${codeHtml}
${noteHtml}
</td>
</tr>
<tr>
<td style="padding:20px 32px;background-color:#f8fafc;border-top:1px solid #e2e8f0;border-radius:0 0 12px 12px;">
<p style="margin:0;font-family:${FONT};font-size:12px;line-height:18px;mso-line-height-rule:exactly;color:#64748b;">
&copy; ${year} ${esc(siteName)}${supportHtml}<br>
Automated message &mdash; please do not reply. &middot; <a href="${esc(appUrl)}" style="color:#004289;text-decoration:none;">${esc(appUrl.replace(/^https?:\/\//, ''))}</a>
</p>
</td>
</tr>
</table>
</td></tr>
</table>
</body>
</html>`;
    }

    /**
     * Plain-text alternative (spam-filter friendly, accessible fallback)
     */
    renderTextTemplate(templateName, data) {
        const siteName = process.env.SITE_NAME || 'EduLMS';
        const year = new Date().getFullYear();
        const name = (data.name || '').trim() || 'there';
        const footer = `\n\n--\n(c) ${year} ${siteName} - automated message, please do not reply.`;

        if (templateName === 'welcome') {
            let text = `Welcome to ${siteName}!\n\nHi ${name},\n\nYour account has been created.\nEmail: ${data.email || ''}\nYou can sign in right away - verifying your email address is optional.\n`;
            if (data.code) {
                text += `\nYOUR VERIFICATION CODE (expires in 24 hours):\n\n    ${data.code}\n\nEnter it on the "Verify Your Email" page in the app.`;
            } else {
                text += '\nYou can log in now and start exploring the platform.';
            }
            return text + footer;
        }
        if (templateName === 'password-reset') {
            let text = `Password reset code\n\nHi ${name},\n\nUse the code below to set a new password for your ${siteName} account:\n`;
            if (data.code) {
                text += `\nYOUR RESET CODE\n\n    ${data.code}\n\nEnter it together with your email address on the reset page.\nIt expires in 15 minutes.\n\nIf you didn't request this, you can safely ignore this email.`;
            }
            return text + footer;
        }
        return (data.message || `This is a notification from your ${siteName} account.`) + footer;
    }

    /**
     * Send welcome email to new user
     */
    async sendWelcomeEmail(user, verificationCode = null) {
        const subject = `Welcome to ${process.env.SITE_NAME || 'EduLMS'}`;

        const templateData = {
            name: user.name || `${user.firstName || ''} ${user.lastName || ''}`.trim(),
            email: user.email,
            code: verificationCode
        };

        return this.sendEmail(
            user.email,
            subject,
            'welcome',
            templateData
        );
    }

    /**
     * Send password reset email
     */
    async sendPasswordResetEmail(user, code) {
        const subject = 'Password Reset Code';

        const templateData = {
            name: user.name || `${user.firstName || ''} ${user.lastName || ''}`.trim(),
            code: code
        };

        return this.sendEmail(
            user.email,
            subject,
            'password-reset',
            templateData
        );
    }

    /**
     * Generic email sending method
     */
    async sendEmail(to, subject, templateName, data, attachments = []) {
        try {
            if (!this.transporter) {
                console.log('Email transporter not ready, skipping email send');
                return { success: false, error: 'Email transporter not initialized' };
            }

            const html = this.renderTemplate(templateName, data);
            const text = this.renderTextTemplate(templateName, data);
            const siteName = process.env.SITE_NAME || 'EduLMS';

            const mailOptions = {
                from: `"${siteName}" <${process.env.EMAIL_USER}>`,
                to: to,
                subject: subject,
                html: html,
                text: text,
                attachments: this.logoEmbedded
                    ? [...attachments, { filename: 'logo.png', path: LOGO_PATH, cid: 'edulms-logo' }]
                    : attachments
            };

            const result = await this.transporter.sendMail(mailOptions);
            console.log(`Email sent to ${to}: ${result.messageId}`);

            return {
                success: true,
                messageId: result.messageId
            };
        } catch (error) {
            console.error(`Failed to send email to ${to}:`, error.message);

            return {
                success: false,
                error: error.message
            };
        }
    }

    /**
     * Test email configuration
     */
    async testConfiguration() {
        try {
            if (!this.transporter) {
                return { success: false, error: 'Transporter not initialized' };
            }

            await this.transporter.verify();

            return {
                success: true,
                message: 'Email configuration is working correctly'
            };
        } catch (error) {
            return {
                success: false,
                error: error.message
            };
        }
    }
}

module.exports = new EmailService();
// Storage abstraction for user uploads (course materials, submissions, etc.).
//
// Two modes, chosen automatically:
//  - blob mode (BLOB_READ_WRITE_TOKEN set, i.e. a Vercel Blob store is linked):
//    multer stages files in the writable /tmp, then persistUpload() pushes them
//    to the blob store and returns the public URL. The URL is what gets stored
//    in the DB (course_materials.file_path / submissions.file_path).
//  - local mode (no token, i.e. development): files stay on disk under
//    public/uploads exactly as before; persistUpload() returns the path
//    relative to the uploads root.
const path = require('path');
const fsp = require('fs').promises;
const os = require('os');
const { Generators } = require('../utils');
const compressionService = require('./compressionService');

const UPLOAD_ROOT = path.join(process.cwd(), 'public', 'uploads');

const isBlobEnabled = () => !!process.env.BLOB_READ_WRITE_TOKEN;

// Where multer should stage uploads: /tmp subfolders on serverless (the project
// directory is read-only there), the uploads root locally.
const stagingRoot = () => (isBlobEnabled() || process.env.VERCEL ? os.tmpdir() : UPLOAD_ROOT);

// Unique, readable blob key: <folder>/<stamp>-<rand>-<sanitized-name><ext>
const buildBlobKey = (folder, originalName) => {
    const orig = String(originalName || 'file');
    const ext = path.extname(orig).toLowerCase();
    const safeExt = /^\.[a-z0-9]{1,10}$/.test(ext) ? ext : '';
    const base = path.basename(orig, ext)
        .replace(/[^a-zA-Z0-9._-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 60) || 'file';
    const uniqueStem = Generators.generateFileName(orig).replace(/\.[^.]+$/, '');
    return `${folder}/${uniqueStem}-${base}${safeExt}`;
};

const isRemoteRef = (ref) => typeof ref === 'string' && /^https?:\/\//i.test(ref);

/**
 * Persist a multer-uploaded file into permanent storage.
 * @param {object} file  multer file object (disk-staged)
 * @param {string} folder  logical folder: 'materials' | 'submissions' | ...
 * @returns {Promise<{ref: string, storage: 'blob'|'local', key?: string}|null>}
 *   ref is the value to store in the DB: a public blob URL (blob mode) or a
 *   path relative to the uploads root, e.g. 'submissions/abc.pdf' (local mode).
 */
async function persistUpload(file, folder) {
    if (!file) return null;

    if (!isBlobEnabled() && process.env.VERCEL) {
        throw new Error('File storage is not configured on this deployment: link a Vercel Blob store to the project (adds BLOB_READ_WRITE_TOKEN), then redeploy.');
    }

    // Read the multer-staged file once and run it through the optimizer, so
    // both storage modes benefit from compression.
    const original = await fsp.readFile(file.path);
    const opt = await compressionService.optimizeBuffer(original, {
        mimetype: file.mimetype,
        originalname: file.originalname
    });
    if (opt.optimized) {
        const savedPct = Math.round((1 - opt.optimizedSize / opt.originalSize) * 100);
        console.log(`Compressed ${file.originalname || 'upload'}: ${opt.originalSize} -> ${opt.optimizedSize} bytes (-${savedPct}%)${opt.resized ? ` [resized to max ${compressionService.MAX_DIMENSION}px]` : ''}`);
    }

    if (!isBlobEnabled()) {
        if (opt.optimized) {
            await fsp.writeFile(file.path, opt.buffer);
        }
        const rel = path.relative(UPLOAD_ROOT, file.path).split(path.sep).join('/');
        return { ref: rel, storage: 'local', size: opt.buffer.length, optimized: opt.optimized };
    }

    // blob mode: push the (optimized) bytes to the blob store
    const { put } = require('@vercel/blob');
    const key = buildBlobKey(folder, file.originalname || file.filename);
    const result = await put(key, opt.buffer, {
        access: 'public',
        addRandomSuffix: false,
        contentType: file.mimetype || 'application/octet-stream'
    });
    await fsp.unlink(file.path).catch(() => { });
    return { ref: result.url, storage: 'blob', key: result.pathname, size: opt.buffer.length, optimized: opt.optimized };
}

/**
 * Remove a stored file. Accepts blob URLs, uploads-root-relative paths, and
 * the 'uploads/'-prefixed web paths used by course_materials.file_path.
 */
async function deleteStored(ref) {
    if (!ref) return;
    if (isRemoteRef(ref)) {
        try {
            const { del } = require('@vercel/blob');
            await del(ref);
        } catch (err) {
            console.error('Blob delete failed:', err.message);
        }
        return;
    }
    const rel = String(ref).replace(/^\/+/, '').replace(/^uploads\//, '');
    const root = path.resolve(UPLOAD_ROOT);
    const abs = path.resolve(root, rel);
    if (!abs.startsWith(root)) return; // traversal guard
    try {
        await fsp.unlink(abs);
    } catch { /* already gone */ }
}

// Header-safe filename: strip newline injection, quotes, and path separators
const safeFilename = (name) => String(name || '')
    .replace(/[\r\n"\\/:*?"<>|]/g, '')
    .trim() || 'download';

/**
 * Stream a stored reference to an Express response.
 * Blob refs are proxied through the function (the client never needs to
 * reach the blob CDN directly); local refs stream from disk.
 * @param {string} disposition 'attachment' (download) or 'inline' (view in browser)
 */
async function streamToResponse(res, ref, downloadName, disposition = 'attachment') {
    if (isRemoteRef(ref)) {
        const upstream = await fetch(ref);
        if (!upstream.ok) {
            const err = new Error(`Upstream storage returned ${upstream.status}`);
            err.statusCode = 502;
            throw err;
        }
        const { Readable } = require('stream');
        res.setHeader('Content-Type', upstream.headers.get('content-type') || 'application/octet-stream');
        if (downloadName) {
            res.setHeader('Content-Disposition', `${disposition}; filename="${safeFilename(downloadName)}"`);
        }
        const len = upstream.headers.get('content-length');
        if (len) res.setHeader('Content-Length', len);
        Readable.fromWeb(upstream.body).pipe(res);
        return;
    }

    const rel = String(ref).replace(/^\/+/, '').replace(/^uploads\//, '');
    const root = path.resolve(UPLOAD_ROOT);
    const abs = path.resolve(root, rel);
    if (!abs.startsWith(root)) {
        const err = new Error('Invalid file path');
        err.statusCode = 400;
        throw err;
    }
    if (disposition === 'inline') {
        if (downloadName) {
            res.setHeader('Content-Disposition', `inline; filename="${safeFilename(downloadName)}"`);
        }
        res.sendFile(abs);
        return;
    }
    res.download(abs, downloadName || path.basename(abs));
}

module.exports = {
    UPLOAD_ROOT,
    isBlobEnabled,
    stagingRoot,
    persistUpload,
    deleteStored,
    isRemoteRef,
    streamToResponse
};
// Automatic upload optimizer ("super compressor").
//
// Runs on every uploaded file before it is stored, and shrinks images as hard
// as is safe: dimensions are capped, formats are re-encoded efficiently, and
// the smaller of original/optimized is always kept.
//
// Scope (honest limits of a serverless runtime with no external binaries):
//  - JPEG / PNG / WebP: optimized (resize + re-encode)
//  - Animated GIF/WebP, SVG, PDF, DOC/DOCX, TXT, CSV, ZIP: passed through —
//    these are either not image rasters or already-compressed formats whose
//    real recompression needs tools (ghostscript, ffmpeg) Vercel forbids.
//
// The optimizer never throws: any error falls back to the original bytes, so
// a corrupt or exotic file can never break an upload.
const MAX_DIMENSION = 1920;              // cap the longest edge (px)
const MIN_BYTES_TO_PROCESS = 20 * 1024;  // below this, not worth the churn
const JPEG_QUALITY = 80;
const WEBP_QUALITY = 80;
const PNG_EFFORT = 9;                    // 0-10 zlib effort (lossless; 9 balances speed/size on serverless)
const SUPPORTED_FORMATS = new Set(['jpeg', 'jpg', 'png', 'webp']);

let sharpModule;
const loadSharp = () => {
    if (!sharpModule) sharpModule = require('sharp');
    return sharpModule;
};

const extOf = (name) => {
    const m = String(name || '').toLowerCase().match(/\.[a-z0-9]+$/);
    return m ? m[0] : '';
};

/**
 * Optimize an uploaded file's bytes.
 * @param {Buffer} buffer        original file bytes
 * @param {object} info          { mimetype, originalname } from multer
 * @returns {Promise<{buffer: Buffer, optimized: boolean, originalSize: number,
 *                    optimizedSize: number, reason: string, resized?: boolean, format?: string}>}
 */
async function optimizeBuffer(buffer, { mimetype = '', originalname = '' } = {}) {
    const originalSize = buffer.length;
    const passthrough = (reason) => ({ buffer, optimized: false, originalSize, optimizedSize: originalSize, reason });

    try {
        const mime = String(mimetype || '').toLowerCase();
        const looksImage = mime.startsWith('image/') || SUPPORTED_FORMATS.has(extOf(originalname).slice(1));
        if (!looksImage) return passthrough('not-an-image');
        if (originalSize < MIN_BYTES_TO_PROCESS) return passthrough('too-small');

        const sharp = loadSharp();
        const meta = await sharp(buffer).metadata();
        if (!meta.width || !meta.height) return passthrough('no-dimensions');
        if (meta.pages > 1) return passthrough('animated');

        const fmt = String(meta.format || '').toLowerCase();
        if (!SUPPORTED_FORMATS.has(fmt)) return passthrough('unsupported-format:' + (fmt || 'unknown'));

        // Apply EXIF orientation, then cap dimensions without enlarging.
        let pipeline = sharp(buffer).rotate();
        const needsResize = meta.width > MAX_DIMENSION || meta.height > MAX_DIMENSION;
        if (needsResize) {
            pipeline = pipeline.resize({
                width: MAX_DIMENSION,
                height: MAX_DIMENSION,
                fit: 'inside',
                withoutEnlargement: true
            });
        }

        let outBuf;
        if (fmt === 'jpeg' || fmt === 'jpg') {
            outBuf = await pipeline.jpeg({ quality: JPEG_QUALITY, mozjpeg: true }).toBuffer();
        } else if (fmt === 'png') {
            outBuf = await pipeline.png({ effort: PNG_EFFORT, compressionLevel: 9 }).toBuffer();
        } else {
            outBuf = await pipeline.webp({ quality: WEBP_QUALITY }).toBuffer();
        }

        // Never make a file bigger — keep the original if optimization didn't pay off.
        if (!outBuf || outBuf.length >= originalSize) return passthrough('no-gain');

        return {
            buffer: outBuf,
            optimized: true,
            originalSize,
            optimizedSize: outBuf.length,
            reason: 'optimized',
            resized: needsResize,
            format: fmt
        };
    } catch (err) {
        console.warn('Compression skipped for', originalname || 'file', '-', err.message);
        return passthrough('optimizer-error');
    }
}

module.exports = { optimizeBuffer, MAX_DIMENSION };
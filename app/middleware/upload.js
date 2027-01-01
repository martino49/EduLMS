// Multer upload middleware: disk storage under public/uploads, size and type
// limits, unique filenames. Field name and limits come per-route.
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { Generators } = require('../utils');
const storageService = require('../services/storageService');

// Local mode: files land in public/uploads as before. Serverless/blob mode:
// multer stages them in writable /tmp subfolders and storageService.persistUpload
// moves them into the blob store (the project directory is read-only on Vercel).
const UPLOAD_ROOT = storageService.UPLOAD_ROOT;
const STORAGE_ROOT = storageService.stagingRoot();

const FOLDERS = {
  submissions: path.join(STORAGE_ROOT, 'submissions'),
  assignments: path.join(STORAGE_ROOT, 'assignments'),
  materials: path.join(STORAGE_ROOT, 'course-materials'),
  courses: path.join(STORAGE_ROOT, 'courses'),
  profiles: path.join(STORAGE_ROOT, 'profiles'),
  documents: path.join(STORAGE_ROOT, 'documents')
};

const ensureDirs = () => {
  // Never fail boot over directory setup: on serverless the project directory
  // is read-only (that used to crash the cold start with ENOENT), while /tmp
  // staging folders are writable and must exist for multer.
  try {
    for (const dir of Object.values(FOLDERS)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  } catch (err) {
    console.warn('Upload directory setup skipped:', err.message);
  }
};
ensureDirs();

// Accepted extensions -> mimetypes. The extension of the stored file is what
// counts; mimetype is checked too so a renamed .exe doesn't slip through.
const ALLOWED = {
  '.pdf': ['application/pdf'],
  '.doc': ['application/msword'],
  '.docx': ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  '.txt': ['text/plain'],
  '.png': ['image/png'],
  '.jpg': ['image/jpeg'],
  '.jpeg': ['image/jpeg'],
  '.zip': ['application/zip', 'application/x-zip-compressed', 'application/octet-stream'],
  '.csv': ['text/csv', 'text/plain', 'application/vnd.ms-excel', 'application/csv', 'application/octet-stream']
};

const defaultFileFilter = (req, file, cb) => {
  const ext = path.extname(file.originalname).toLowerCase();
  const allowedMimes = ALLOWED[ext];
  if (!allowedMimes) {
    return cb(new Error(`File type ${ext || 'unknown'} is not allowed`));
  }
  if (!allowedMimes.includes(file.mimetype)) {
    return cb(new Error(`Mime type ${file.mimetype} does not match ${ext}`));
  }
  cb(null, true);
};

// uploadDisk({ folder, field, maxSize, extensions, maxFiles }) -> multer instance
const uploadDisk = ({ folder = 'documents', field = 'file', maxSize = 10 * 1024 * 1024, extensions = null, maxFiles = 1 }) => {
  const storage = multer.diskStorage({
    destination: (req, file, cb) => cb(null, FOLDERS[folder] || FOLDERS.documents),
    filename: (req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase();
      cb(null, Generators.generateFileName(file.originalname || `upload${ext}`));
    }
  });

  const fileFilter = extensions
    ? (req, file, cb) => {
        defaultFileFilter(req, file, (err) => {
          if (err) return cb(err);
          const ext = path.extname(file.originalname).toLowerCase();
          if (!extensions.includes(ext)) {
            return cb(new Error(`Only ${extensions.join(', ')} files are allowed`));
          }
          cb(null, true);
        });
      }
    : defaultFileFilter;

  return multer({
    storage,
    fileFilter,
    limits: { fileSize: maxSize, files: maxFiles }
  });
};

// Single-file upload on `field` into `folder`, using the placeholder max size
const uploadSingle = (folder = 'documents', field = 'file', maxSize) =>
  uploadDisk({ folder, field, maxSize }).single(field);

// Multiple-file upload on `field` into `folder` (bulk material uploads etc.)
const uploadMultiple = (folder = 'documents', field = 'files', maxSize = 10 * 1024 * 1024, count = 10) =>
  uploadDisk({ folder, field, maxSize, maxFiles: count }).array(field, count);

// Submission upload size comes from the assignment's max_file_size (bytes)
const uploadSubmission = (maxSizeBytes = 10 * 1024 * 1024) =>
  uploadDisk({
    folder: 'submissions',
    field: 'file',
    maxSize: Number(maxSizeBytes) || 10 * 1024 * 1024,
    extensions: ['.pdf', '.doc', '.docx', '.txt', '.png', '.jpg', '.jpeg', '.zip']
  }).single('file');

// Wrap a multer instance so its errors become a flash + redirect instead of a
// 500 page (the HTML forms post directly)
const handleUploadErrors = (uploadMiddleware) => (req, res, next) => {
  uploadMiddleware(req, res, (err) => {
    if (err) {
      req.flash('error_msg', err.message || 'File upload failed');
      return res.redirect('back');
    }
    next();
  });
};

module.exports = {
  UPLOAD_ROOT,
  FOLDERS,
  uploadDisk,
  uploadSingle,
  uploadMultiple,
  uploadSubmission,
  handleUploadErrors,
  ALLOWED
};
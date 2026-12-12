'use strict';

const path = require('path');

/**
 * The name a person gave the file they uploaded, as they wrote it.
 *
 * Multer reads the multipart filename as latin1, so a UTF-8 name comes through
 * mangled: "Engineer – Real-Time.pdf" arrives as "Engineer â\u0080\u0093
 * Real-Time.pdf" and is shown as "â€". When every character fits in one byte
 * and those bytes are valid UTF-8, decode them; otherwise the name was fine.
 */
function originalName(file, fallback = 'file') {
  const raw = String(file?.originalname || '').trim();
  if (!raw) return fallback;
  // eslint-disable-next-line no-control-regex
  if (!/[\u0080-\u00ff]/.test(raw) || /[^\u0000-\u00ff]/.test(raw)) return raw;
  const decoded = Buffer.from(raw, 'latin1').toString('utf8');
  return decoded.includes('\ufffd') ? raw : decoded;
}

/**
 * What to tell Cloudinary to call a raw (document) upload: its own name and
 * extension. Without it a buffer is stored as "file_<random>" with no
 * extension, served as application/octet-stream, and downloads as a file the
 * computer cannot open — the PDF is intact, it just is not called .pdf.
 */
function rawFilenameOverride(file) {
  const name = originalName(file, 'document');
  const ext = path.extname(name).toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 10);
  const base = path.basename(name, path.extname(name))
    .normalize('NFKD').replace(/[^\w\- ]+/g, '_').replace(/_+/g, '_').trim().slice(0, 100) || 'document';
  return `${base}${ext}`;
}

module.exports = { originalName, rawFilenameOverride };

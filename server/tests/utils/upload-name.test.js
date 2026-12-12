'use strict';

/**
 * A document keeps the name it was uploaded with.
 *
 * Submissions were stored on Cloudinary as "file_<random>" with no extension,
 * so a reviewer downloading a mentee's PDF got a file their computer would not
 * open; and a name with a "–" was stored mangled ("â€"), because multer reads
 * the multipart filename as latin1.
 */
const { originalName, rawFilenameOverride } = require('../../src/utils/uploadName');

const asMulterSeesIt = (name) => Buffer.from(name, 'utf8').toString('latin1');

describe('upload names', () => {
  it('decodes a UTF-8 name multer read as latin1', () => {
    const name = 'Full-Stack & Mobile Software Engineer – Real-Time Ride-Sharing (18).pdf';
    expect(originalName({ originalname: asMulterSeesIt(name) })).toBe(name);
  });

  it('leaves plain, genuinely accented and non-Latin names alone', () => {
    expect(originalName({ originalname: 'report.docx' })).toBe('report.docx');
    expect(originalName({ originalname: 'café.pdf' })).toBe('café.pdf');
    expect(originalName({ originalname: 'تقرير.pdf' })).toBe('تقرير.pdf');
    expect(originalName({})).toBe('file');
  });

  it('gives Cloudinary a safe name that keeps the extension', () => {
    const out = rawFilenameOverride({ originalname: asMulterSeesIt('Engineer – Ride (18).PDF') });
    expect(out).toMatch(/\.pdf$/);
    expect(out).not.toMatch(/[^\w\- .]/);
    expect(rawFilenameOverride({ originalname: '' })).toBe('document');
  });
});

describe('document submissions are stored with their name', () => {
  it('passes filename_override for raw uploads', () => {
    const src = require('fs').readFileSync(require('path').resolve(__dirname, '../../src/services/submissionService.js'), 'utf8');
    expect(src).toMatch(/resourceType === 'raw' \? \{ filename_override: rawFilenameOverride\(file\) \}/);
    expect(src).toMatch(/fileName: originalName\(file\)/);
  });
});

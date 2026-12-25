const pdfParse = require('pdf-parse');
const config   = require('../ragConfig');
const logger   = require('../../../utils/logger');

const MAX_PDF_BYTES = 15 * 1024 * 1024;
const MAX_PDF_PAGES = 200;

async function extractTextFromBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length > MAX_PDF_BYTES) {
    throw new Error('PDF exceeds maximum allowed size');
  }
  try {
    const data = await pdfParse(buffer, { max: MAX_PDF_PAGES });
    return data.text.trim();
  } catch (err) {
    logger.error('Failed to parse PDF buffer', { error: err.message });
    throw new Error('PDF processing failed');
  }
}

function chunkText(text) {
  const { chunkSize, overlap } = config.chunking;
  const chunks = [];
  let start = 0;

  // Extremely simple sliding window logic that avoids over-engineering
  while (start < text.length) {
    const end = start + chunkSize;
    chunks.push(text.slice(start, end));
    start += (chunkSize - overlap);
  }

  // Filter out microscopic tail chunks
  return chunks.filter(c => c.trim().length > 10);
}

module.exports = { extractTextFromBuffer, chunkText };
